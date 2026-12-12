<script setup lang="ts">
// The viewer is a bare page: no console bar over protected content.
definePageMeta({ layout: false });
import { attestDevice, extensionPresent, hostInfo, inProtectedViewer, openProtectedViewer } from "~/utils/drm-extension";
import { sideText, watermarkStyle } from "~/utils/text-watermark";
// Viewer for both tiers (plan.md §4/§5). Tier E (threat model T-19, T-20)
// runs only inside rudrm-agent's protected viewer: the agent's own window,
// excluded from screen capture, hosting this page in WebView2. There the
// agent's attestation token goes with the license and with every lease. In
// Chrome or Edge this page is the Tier D viewer; for an item that allows E,
// the RUDRM extension offers to open the protected viewer instead.
// Runs against the mTLS entry (server.mjs / nuxt-mtls) only - the plain
// `nuxt` dev service has no client cert, so this page can't authenticate
// there. See CLAUDE.md "Tier D viewer".
//
// Browser handles mTLS cert presentation itself (that's what requestCert
// on the TLS layer triggers) - no JS auth code here, every same-origin
// fetch() just works once the user has a cert the server recognizes.

interface SegmentMeta {
  id: string;
  segmentIndex: number;
  kind: "text_paragraph" | "image_tile" | "rich_text";
  sizeBytes: number;
  blockIndex: number | null;
  tileLeft: number | null;
  tileTop: number | null;
  tileWidth: number | null;
  tileHeight: number | null;
}

interface ContentMeta {
  yourAllowedTiers?: string[];
  id: string;
  title: string;
  contentType: "text" | "image" | "document";
  imageWidth: number | null;
  imageHeight: number | null;
  policies: { tier: string; canView: boolean; canClipWord: boolean; canClipPpt: boolean }[];
  segments: SegmentMeta[];
}

const route = useRoute();
const contentId = route.params.id as string;

const status = ref<"loading" | "error" | "ready" | "managed-only" | "elsewhere" | "ended">("loading");
// Why the view ended (revoked, expired, ...), shown in place of the content.
const endedReason = ref("");
const errorMessage = ref("");
const contentMeta = ref<ContentMeta | null>(null);
const watermarkLabel = ref("");
const hidden = ref(false);
// "E" inside the protected viewer once rudrm-agent attests, else "D".
const viewTier = ref<"E" | "D">("D");
// Why Tier E isn't available here (shown on the managed-only page).
const tierEReason = ref("");
// Capture exclusion for this window (protected viewer): "protected", or why not.
const captureState = ref("");
// In a browser, for an item allowing E: the extension can open the protected viewer.
const canOpenProtected = ref(false);
const protectedMessage = ref("");
let userEmail: string | undefined;
// The viewer's 7-digit user number, for the text watermark (utils/text-watermark.ts).
let userNumber = "";

async function openProtected() {
  protectedMessage.value = "Opening the protected viewer…";
  const r = await openProtectedViewer(contentId, userEmail);
  protectedMessage.value = r.ok
    ? "Opened in the RUDRM protected viewer. Look for its window."
    : `The protected viewer didn't open: ${r.error}`;
}
const clipMessage = ref("");
const clipBusy = ref(false);
const viewPolicy = computed(() => contentMeta.value?.policies.find((p) => p.tier === viewTier.value));
const canClip = computed(() => ({
  word: !!contentMeta.value && contentMeta.value.contentType !== "image" && !!viewPolicy.value?.canClipWord,
  ppt: !!contentMeta.value && contentMeta.value.contentType !== "image" && !!viewPolicy.value?.canClipPpt,
}));

const textHost = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);

let shadow: ShadowRoot | null = null;
let worker: Worker | null = null;
let leaseId = "";
let licenseId = "";
let leaseExpiresAt = 0;
let renewTimer: ReturnType<typeof setTimeout> | undefined;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let events: EventSource | null = null;
let charMap: Record<string, number> = {};
const segmentById = new Map<string, SegmentMeta>();

function waitForMessage(w: Worker, type: string): Promise<any> {
  return new Promise((resolve) => {
    const handler = (e: MessageEvent) => {
      if (e.data?.type === type) {
        w.removeEventListener("message", handler);
        resolve(e.data);
      }
    };
    w.addEventListener("message", handler);
  });
}

function askWorkerDecrypt(
  segmentId: string,
  kind: string,
  ciphertext: ArrayBuffer,
): Promise<ArrayBuffer> {
  return new Promise((resolve) => {
    const handler = (e: MessageEvent) => {
      if (e.data?.type === "segment-plaintext" && e.data.segmentId === segmentId) {
        worker!.removeEventListener("message", handler);
        resolve(e.data.plaintext);
      }
    };
    worker!.addEventListener("message", handler);
    worker!.postMessage({ type: "decrypt-segment", segmentId, kind, ciphertext }, [ciphertext]);
  });
}

function askWorkerCached(segmentId: string): Promise<{ kind: string; plaintext: ArrayBuffer } | null> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 500);
    const handler = (e: MessageEvent) => {
      if (e.data?.type === "segment-plaintext" && e.data.segmentId === segmentId) {
        clearTimeout(timeout);
        worker!.removeEventListener("message", handler);
        resolve({ kind: e.data.kind, plaintext: e.data.plaintext });
      }
    };
    worker!.addEventListener("message", handler);
    worker!.postMessage({ type: "get-cached", segmentId });
  });
}

function scrambleText(text: string): string {
  return Array.from(text)
    .map((ch) => {
      const cp = charMap[ch];
      return cp !== undefined ? String.fromCodePoint(cp) : ch;
    })
    .join("");
}

async function renderSegment(seg: SegmentMeta, plaintext: ArrayBuffer) {
  if (seg.kind === "text_paragraph") {
    if (!textBody) return;
    const p = document.createElement("p");
    p.dataset.segmentIndex = String(seg.segmentIndex);
    p.textContent = scrambleText(new TextDecoder().decode(plaintext));
    p.style.fontFamily = "RUDRMSession, sans-serif";
    p.style.userSelect = "text";
    textBody.appendChild(p);
  } else {
    const ctx = canvas.value?.getContext("2d");
    if (!ctx) return;
    const blob = new Blob([plaintext], { type: "image/png" });
    const bitmap = await createImageBitmap(blob);
    ctx.drawImage(bitmap, seg.tileLeft ?? 0, seg.tileTop ?? 0);
  }
}

// ------------------------------------------------------------ documents
// A document (milestone 8) is blocks in reading order: text blocks (one
// rich_text segment each, plaintext JSON {b, t, m}) and images (tiles that
// share a blockIndex, positioned relative to their image). Everything is
// drawn inside the same closed shadow root as plain text, images on their
// own canvas between the paragraphs.
const DOC_STYLE = `
.doc { font-family: RUDRMSession, sans-serif; line-height: 1.6; max-width: 46rem; }
.doc > * { white-space: pre-wrap; margin: 0 0 0.8em; }
.doc h1 { font-size: 1.8em; line-height: 1.25; } .doc h2 { font-size: 1.4em; } .doc h3 { font-size: 1.15em; }
.doc .li { padding-left: 1.6em; position: relative; margin-bottom: 0.3em; }
.doc .bullet::before { content: "•"; position: absolute; left: 0.5em; }
.doc .ordered { counter-increment: pqol; }
.doc :not(.ordered) + .ordered, .doc .ordered:first-child { counter-reset: pqol; }
.doc .ordered::before { content: counter(pqol) "."; position: absolute; left: 0; }
.doc blockquote { border-left: 3px solid #bbb; padding-left: 1em; color: #444; }
.doc pre { background: #f3f3f3; padding: 0.6em 0.8em; }
.doc .m-b { font-weight: 700; } .doc .m-i { font-style: italic; } .doc .m-u { text-decoration: underline; }
.doc .m-s { text-decoration: line-through; } .doc .m-u.m-s { text-decoration: underline line-through; }
.doc .m-c { background: #f0f0f0; }
.doc canvas { display: block; max-width: 100%; height: auto; }
`;

type DocBlock = { index: number; segs: SegmentMeta[]; el?: HTMLElement; ctx?: CanvasRenderingContext2D | null };
let docBlocks: DocBlock[] = [];

function layoutDocument() {
  if (!shadow || !textBody || !contentMeta.value) return;
  const byBlock = new Map<number, SegmentMeta[]>();
  for (const seg of contentMeta.value.segments) {
    const k = seg.blockIndex ?? seg.segmentIndex;
    byBlock.set(k, [...(byBlock.get(k) ?? []), seg]);
  }
  const style = document.createElement("style");
  style.textContent = DOC_STYLE;
  const root = document.createElement("div");
  root.className = "doc";
  docBlocks = [...byBlock.entries()].sort((a, b) => a[0] - b[0]).map(([index, segs]) => ({ index, segs }));
  for (const b of docBlocks) {
    if (b.segs[0].kind === "image_tile") {
      const c = document.createElement("canvas");
      c.width = Math.max(...b.segs.map((t) => (t.tileLeft ?? 0) + (t.tileWidth ?? 0)));
      c.height = Math.max(...b.segs.map((t) => (t.tileTop ?? 0) + (t.tileHeight ?? 0)));
      b.el = c;
      b.ctx = c.getContext("2d");
    } else {
      b.el = document.createElement("p"); // replaced by the real block element once decrypted
      b.el.dataset.segmentIndex = String(b.segs[0].segmentIndex);
    }
    root.appendChild(b.el);
  }
  shadow.append(style);
  textBody.append(root);
}

// Text and documents sit in a frame: the user number down both sides, and
// in Morse under every line (utils/text-watermark.ts). Rebuilt on every
// render, since a clear empties the shadow root.
let textBody: HTMLElement | null = null;

function buildTextFrame() {
  textBody = null;
  if (!shadow) return;
  const frame = document.createElement("div");
  frame.className = "wm";
  if (userNumber) {
    const style = document.createElement("style");
    style.textContent = watermarkStyle(userNumber);
    shadow.append(style);
    for (const side of ["wm-left", "wm-right"]) {
      const d = document.createElement("div");
      d.className = `wm-side ${side}`;
      d.setAttribute("aria-hidden", "true");
      d.textContent = sideText(userNumber);
      frame.append(d);
    }
  }
  const body = document.createElement("div");
  body.className = "wm-body";
  frame.append(body);
  shadow.append(frame);
  textBody = body;
}

function renderRichText(b: DocBlock, plaintext: ArrayBuffer) {
  const rt = JSON.parse(new TextDecoder().decode(plaintext)) as { b: string; t: string; m: [number, number, string][] };
  const tag = { h1: "h1", h2: "h2", h3: "h3", quote: "blockquote", code: "pre" }[rt.b] ?? (rt.b === "bullet" || rt.b === "ordered" ? "div" : "p");
  const el = document.createElement(tag);
  if (rt.b === "bullet" || rt.b === "ordered") el.className = `li ${rt.b}`;
  el.dataset.segmentIndex = String(b.segs[0].segmentIndex);
  el.style.userSelect = "text";
  // Split the text at every mark boundary; each piece gets the marks covering it.
  const cuts = [...new Set([0, rt.t.length, ...rt.m.flatMap(([s, e]) => [s, e])])].sort((x, y) => x - y);
  for (let i = 0; i < cuts.length - 1; i++) {
    const [s, e] = [cuts[i], cuts[i + 1]];
    if (e <= s) continue;
    const span = document.createElement("span");
    span.textContent = scrambleText(rt.t.slice(s, e));
    const on = rt.m.filter(([ms, me]) => ms <= s && me >= e).map(([, , f]) => `m-${f}`);
    if (on.length) span.className = on.join(" ");
    el.appendChild(span);
  }
  b.el!.replaceWith(el);
  b.el = el;
}

async function renderDocSegment(seg: SegmentMeta, plaintext: ArrayBuffer) {
  const b = docBlocks.find((x) => x.segs.includes(seg));
  if (!b) return;
  if (seg.kind === "rich_text") return renderRichText(b, plaintext);
  const bitmap = await createImageBitmap(new Blob([plaintext], { type: "image/png" }));
  b.ctx?.drawImage(bitmap, seg.tileLeft ?? 0, seg.tileTop ?? 0);
}

// Each render or clear bumps this; a render that sees it change stops, so
// a quick blur/focus/blur can't leave half a page drawn after a clear.
let renderGen = 0;

async function renderAll(fromCache: boolean) {
  if (!contentMeta.value) return;
  const gen = ++renderGen;
  if (shadow) shadow.innerHTML = "";
  const ctx = canvas.value?.getContext("2d");
  ctx?.clearRect(0, 0, canvas.value!.width, canvas.value!.height);
  const isDoc = contentMeta.value.contentType === "document";
  if (contentMeta.value.contentType !== "image") buildTextFrame();
  if (isDoc) layoutDocument();
  const render = isDoc ? renderDocSegment : renderSegment;

  const ordered = [...contentMeta.value.segments].sort((a, b) => a.segmentIndex - b.segmentIndex);
  for (const seg of ordered) {
    // From the Worker's cache when it has the segment; otherwise fetch and
    // decrypt it again under the current lease.
    const cached = fromCache ? await askWorkerCached(seg.id) : null;
    let plaintext = cached?.plaintext;
    if (!plaintext) {
      const res = await fetch(`/api/segment/${seg.id}?leaseId=${leaseId}`);
      if (!res.ok) throw new Error(`segment fetch failed: ${res.status}`);
      const ciphertext = await res.arrayBuffer();
      if (gen !== renderGen) return;
      plaintext = await askWorkerDecrypt(seg.id, seg.kind, ciphertext);
    }
    if (gen !== renderGen) return;
    await render(seg, plaintext);
  }
}

function clearRendering() {
  renderGen++;
  if (shadow) shadow.innerHTML = "";
  const ctx = canvas.value?.getContext("2d");
  ctx?.clearRect(0, 0, canvas.value!.width, canvas.value!.height);
}

// Blur (another window) and a hidden tab both blank the page; focus or the
// tab showing again brings it back, from the Worker's cache.
function pause() {
  if (hidden.value) return;
  hidden.value = true;
  clearRendering();
}

function resume() {
  if (!hidden.value || document.hidden || status.value !== "ready") return;
  hidden.value = false;
  // Background tabs throttle timers: check the lease before showing anything.
  if (Date.now() >= leaseExpiresAt) {
    endView("Your access to this item has expired.");
    return;
  }
  renderAll(true).catch((err) => console.error("re-render failed", err));
}

function onVisibilityChange() {
  if (document.hidden) pause();
  else if (document.hasFocus()) resume();
}

function blockEvent(e: Event) {
  e.preventDefault();
}

function blockCopyShortcuts(e: KeyboardEvent) {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && ["c", "s", "p", "x"].includes(e.key.toLowerCase())) {
    e.preventDefault();
  }
}

// Paragraph indexes covered by the user's selection inside the closed
// shadow root, or null for "nothing selected" (= clip the whole item).
// ShadowRoot.getSelection() is Chromium-only, which matches the supported
// browsers (Chrome/Edge); elsewhere this falls back to the whole item.
function selectedSegmentRange(): { startIndex: number; endIndex: number; startOffset: number; endOffset: number } | null {
  const sel = (shadow as any)?.getSelection?.() as Selection | null | undefined;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  // Where a selection end sits: which segment (the element carrying its
  // index - text items render <p>, documents headings, list items, quotes
  // and code blocks too; image canvases carry none) and how far into its
  // text. The scrambled font maps one character to one PUA character, so a
  // DOM offset is the same offset in the plaintext (UTF-16 code units).
  const point = (node: Node | null, offset: number): { index: number; offset: number } | null => {
    const el = node instanceof Element ? node : node?.parentElement;
    const seg = el?.closest?.("[data-segment-index]") as HTMLElement | null | undefined;
    if (!seg || !node) return null;
    const r = document.createRange();
    r.setStart(seg, 0);
    r.setEnd(node, offset);
    return { index: Number(seg.dataset.segmentIndex), offset: r.toString().length };
  };
  const a = point(sel.anchorNode, sel.anchorOffset);
  const b = point(sel.focusNode, sel.focusOffset);
  if (!a || !b) return null;
  const [first, last] = a.index < b.index || (a.index === b.index && a.offset <= b.offset) ? [a, b] : [b, a];
  if (first.index === last.index && first.offset === last.offset) return null;
  return { startIndex: first.index, endIndex: last.index, startOffset: first.offset, endOffset: last.offset };
}

// plan.md §6 "Clip to Word / PowerPoint" step 1: ask for a signed clip
// grant. Nothing leaves the page - the grant shows up in the Office
// add-in's "Authorized clips" pane, which redeems it through rudrm-agent.
async function copyTo(targetApp: "word" | "ppt") {
  const range = selectedSegmentRange();
  clipBusy.value = true;
  clipMessage.value = "";
  try {
    const res = await fetch("/api/clip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contentId,
        tier: viewTier.value,
        targetApp,
        range: range ? { kind: "range", ...range } : { kind: "whole" },
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.statusMessage ?? `HTTP ${res.status}`);
    const app = targetApp === "word" ? "Word" : "PowerPoint";
    const what = range ? "the selected text" : "the whole item";
    clipMessage.value = `Ready to insert ${what} in ${app}: open RUDRM > Authorized clips within 10 minutes.`;
  } catch (err) {
    clipMessage.value = `Copy failed: ${(err as Error).message}`;
  } finally {
    clipBusy.value = false;
  }
}

// ---------------------------------------------------------------- lease life
// Threat model T-07 (plan.md §3 "renewal, expiry wipe, SSE revoke"): the
// view lives only as long as a lease. Renew at 80% of its life; when the
// server says no (revoked, window closed, access removed), when a revoke is
// pushed over /api/events, or when the lease simply runs out, wipe it.

/** A lease for every segment, keys handed to the Worker under a fresh ML-KEM key. */
async function requestLease(previousLeaseId?: string) {
  const pubkeyPromise = waitForMessage(worker!, "pubkey");
  worker!.postMessage({ type: "init" });
  const { jwk } = await pubkeyPromise;
  const segmentIds = [...segmentById.keys()];
  const res = await fetch("/api/lease", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      licenseId,
      clientKemPub: jwk,
      segmentIds,
      previousLeaseId,
      // Every Tier E lease needs a fresh token from the licensed device.
      ...(viewTier.value === "E" ? { attestation: await attestDevice() } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.statusMessage ?? `lease request failed: ${res.status}`), { status: res.status });
  }
  const lease = await res.json();
  const ackPromise = waitForMessage(worker!, "lease-ready-ack");
  worker!.postMessage({
    type: "lease-ready",
    leaseId: lease.leaseId,
    kemCiphertextB64: lease.kemCiphertext,
    segments: lease.segments.map((s: any) => ({ segmentId: s.segmentId, wrappedKeyB64: s.wrappedKey })),
  });
  await ackPromise;
  leaseId = lease.leaseId;
  leaseExpiresAt = new Date(lease.expiresAt).getTime();
  scheduleLeaseTimers();
  return lease;
}

function scheduleLeaseTimers() {
  clearTimeout(renewTimer);
  clearTimeout(expiryTimer);
  const left = leaseExpiresAt - Date.now();
  renewTimer = setTimeout(renewLease, Math.max(1000, left * 0.8));
  expiryTimer = setTimeout(() => endView("Your access to this item has expired."), Math.max(0, left));
}

async function renewLease() {
  if (status.value !== "ready") return;
  try {
    await requestLease(leaseId);
  } catch (err) {
    const e = err as Error & { status?: number };
    // The server refused: this access is over. A network error isn't a
    // refusal, so keep trying until the lease itself runs out.
    if (e.status && e.status >= 400 && e.status < 500) {
      endView(`Your access to this item has ended: ${e.message}.`);
    } else {
      renewTimer = setTimeout(renewLease, 5000);
    }
  }
}

function subscribeToRevocations() {
  events = new EventSource("/api/events");
  events.addEventListener("revoke", (e) => {
    const data = JSON.parse((e as MessageEvent).data);
    if (data.licenseId === licenseId) endView("The sender revoked your access to this item.");
  });
}

/** Blank the page, drop every key and plaintext, and stop. Final. */
function endView(reason: string) {
  if (status.value === "ended") return;
  status.value = "ended";
  endedReason.value = reason;
  clearRendering();
  clearTimeout(renewTimer);
  clearTimeout(expiryTimer);
  events?.close();
  events = null;
  removeListeners();
  const w = worker;
  worker = null;
  if (w) {
    w.postMessage({ type: "wipe" });
    // Terminate after the ack, or regardless after a moment.
    const done = () => w.terminate();
    waitForMessage(w, "wipe-ack").then(done);
    setTimeout(done, 500);
  }
}

function removeListeners() {
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("blur", pause);
  window.removeEventListener("focus", resume);
  document.removeEventListener("copy", blockEvent);
  document.removeEventListener("cut", blockEvent);
  document.removeEventListener("dragstart", blockEvent);
  document.removeEventListener("contextmenu", blockEvent);
  document.removeEventListener("keydown", blockCopyShortcuts);
}

onMounted(async () => {
  try {
    if (textHost.value) shadow = textHost.value.attachShadow({ mode: "closed" });
    const me = await fetch("/api/session").then((r) => r.json()).catch(() => ({}));
    userEmail = me?.email;
    userNumber = /^[1-9][0-9]{6}$/.test(me?.userNumber ?? "") ? me.userNumber : "";

    const metaRes = await fetch(`/api/content/${contentId}`);
    if (!metaRes.ok) throw new Error(`content fetch failed: ${metaRes.status}`);
    const meta: ContentMeta = await metaRes.json();
    contentMeta.value = meta;
    // Tier E only inside the protected viewer, once rudrm-agent attests. In a
    // browser, an item allowing E can be opened there through the extension;
    // an E-only item isn't shown in the browser at all. plan.md §6: without a
    // managed device it gets a "requires managed device" page, not a bare 403.
    const tiers = meta.yourAllowedTiers ?? ["D"];
    let attestation: string | undefined;
    if (inProtectedViewer()) {
      captureState.value = (await hostInfo()).capture;
      if (tiers.includes("E")) {
        try {
          attestation = await attestDevice();
          viewTier.value = "E";
        } catch (err) {
          tierEReason.value = `${(err as Error).message[0].toUpperCase()}${(err as Error).message.slice(1)}.`;
        }
      }
    } else if (tiers.includes("E")) {
      if (await extensionPresent()) {
        canOpenProtected.value = true;
        if (!tiers.includes("D")) {
          status.value = "elsewhere";
          await openProtected();
          return;
        }
      } else {
        tierEReason.value = "The RUDRM extension isn't installed in this browser.";
      }
    }
    if (viewTier.value === "D" && !tiers.includes("D")) {
      status.value = "managed-only";
      return;
    }
    for (const seg of meta.segments) segmentById.set(seg.id, seg);

    if (meta.contentType === "image" && canvas.value) {
      canvas.value.width = meta.imageWidth ?? 0;
      canvas.value.height = meta.imageHeight ?? 0;
    }

    const licenseRes = await fetch("/api/license", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentId, tier: viewTier.value, attestation }),
    });
    if (!licenseRes.ok) {
      const body = await licenseRes.json().catch(() => ({}));
      throw new Error(`license request failed: ${licenseRes.status} ${body.statusMessage ?? ""}`.trim());
    }
    const license = await licenseRes.json();
    licenseId = license.licenseId;

    // Subscribed before the lease, so a revoke can't slip in between.
    subscribeToRevocations();

    worker = new Worker(new URL("../../workers/decrypt-worker.ts", import.meta.url), {
      type: "module",
    });
    await requestLease();

    const fontRes = await fetch(`/api/lease/${leaseId}/font`);
    if (fontRes.ok) {
      const fontData = await fontRes.json();
      charMap = fontData.charMap;
      const fontFace = new FontFace(
        "RUDRMSession",
        `url(data:font/woff2;base64,${fontData.fontWoff2Base64})`,
      );
      await fontFace.load();
      document.fonts.add(fontFace);
    }

    watermarkLabel.value = `Tier ${viewTier.value} · ${userNumber ? `user no. ${userNumber} · ` : ""}viewed via lease ${leaseId.slice(0, 8)}`;

    await renderAll(false);
    if (status.value === "ended") return; // revoked while loading
    status.value = "ready";

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", pause);
    window.addEventListener("focus", resume);
    document.addEventListener("copy", blockEvent);
    document.addEventListener("cut", blockEvent);
    document.addEventListener("dragstart", blockEvent);
    document.addEventListener("contextmenu", blockEvent);
    document.addEventListener("keydown", blockCopyShortcuts);
  } catch (err) {
    status.value = "error";
    errorMessage.value = (err as Error).message;
  }
});

onUnmounted(() => {
  worker?.terminate();
  events?.close();
  clearTimeout(renewTimer);
  clearTimeout(expiryTimer);
  removeListeners();
});
</script>

<template>
  <div class="viewer-root" :data-tier="viewTier" :data-capture="captureState">
    <p v-if="status === 'loading'">Loading…</p>
    <p v-else-if="status === 'error'">Error: {{ errorMessage }}</p>
    <div v-else-if="status === 'ended'" class="managed-only" role="alert">
      <h1>This item is closed</h1>
      <p>{{ endedReason }}</p>
      <p>Nothing from it is left on this page. Ask the sender if you need it again.</p>
    </div>
    <div v-else-if="status === 'elsewhere'" class="managed-only" role="status">
      <h1>This item opens in the protected viewer</h1>
      <p>
        It's allowed only on a managed device, in the RUDRM protected viewer, where screenshots
        and recording are blocked. It isn't shown in the browser.
      </p>
      <p>{{ protectedMessage }}</p>
      <button @click="openProtected">Open protected viewer</button>
    </div>
    <div v-else-if="status === 'managed-only'" class="managed-only" role="alert">
      <h1>This item needs a managed device</h1>
      <p>
        The person who sent it allows it only on a managed Windows device with the RUDRM agent,
        where screenshots and recording are blocked. It can't be opened in an ordinary browser.
      </p>
      <p v-if="tierEReason">{{ tierEReason }}</p>
    </div>
    <!-- v-show, not v-else: the shadow root is attached to textHost in
         onMounted, while status is still "loading" - with v-else the ref
         was null then and text never rendered. -->
    <div v-show="status === 'ready'" class="viewer-toolbar">
      <button :disabled="!canClip.word || clipBusy" @click="copyTo('word')"
              :title="canClip.word ? 'Clip the selection (or the whole item) into Word' : 'Not allowed by this item’s policy'">
        Copy to Word…
      </button>
      <button :disabled="!canClip.ppt || clipBusy" @click="copyTo('ppt')"
              :title="canClip.ppt ? 'Clip the selection (or the whole item) into PowerPoint' : 'Not allowed by this item’s policy'">
        Copy to PowerPoint…
      </button>
      <span class="clip-message">{{ clipMessage }}</span>
      <button v-if="canOpenProtected" @click="openProtected" title="Tier E: the agent's own window, hidden from screen capture">
        Open in protected viewer
      </button>
      <span v-if="protectedMessage && status === 'ready'" class="clip-message">{{ protectedMessage }}</span>
      <span v-if="viewTier === 'E'" class="tier-badge" :title="captureState">
        Protected viewer{{ captureState === "protected" ? ", capture blocked" : `, ${captureState}` }}
      </span>
    </div>
    <div v-show="status === 'ready'" class="viewer-surface">
      <div ref="textHost"></div>
      <canvas ref="canvas"></canvas>
      <div v-if="hidden" class="hidden-notice">Paused while this window isn't in front. Click it to show the content again.</div>
      <div class="watermark-overlay">{{ watermarkLabel }}</div>
    </div>
  </div>
</template>

<style scoped>
.managed-only {
  max-width: 36rem;
  margin: 4rem auto;
  font-family: system-ui, sans-serif;
}
.viewer-root {
  padding: 1rem 1.5rem 3rem;
  background: #fff;
  min-height: 100vh;
  box-sizing: border-box;
}
.viewer-surface {
  position: relative;
  user-select: text;
}
.watermark-overlay {
  position: fixed;
  inset: 0;
  pointer-events: none;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(0, 0, 0, 0.15);
  font-size: 1.2rem;
  transform: rotate(-20deg);
}
.viewer-toolbar {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin-bottom: 1rem;
}
.tier-badge {
  margin-left: auto;
  font-size: 0.85rem;
  color: #333;
}
.clip-message {
  font-size: 0.9rem;
  color: #444;
}
.hidden-notice {
  padding: 1rem;
  background: #222;
  color: #fff;
}
@media print {
  .viewer-root {
    display: none;
  }
}
</style>
