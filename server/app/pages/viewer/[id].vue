<script setup lang="ts">
/**
 * @module pages/viewer/[id]
 * The viewer (`/viewer/:id`) — renders one protected item in Tier D (browser)
 * or Tier E (managed device), plan.md §4/§5. Decryption happens in a Web
 * Worker (Tier D) or inside rudrm-agent (Tier E). Keys never reach this
 * page's own memory; plaintext does, to be drawn, and the page blanks on
 * blur/hide/revoke/expiry (see `pause`/`endView`).
 *
 * Access: signed-in users (mTLS) whom `GET /api/content/:id` reports as
 * creator, addressed recipient, or share holder, with the tier in
 * `yourAllowedTiers`. Tier E additionally requires proof: inside the
 * protected viewer, rudrm-agent attests the device and its attestation token
 * goes with the license request (each lease request is instead signed by the
 * agent) — a browser tab alone can never be Tier E. An E-only item in a
 * plain browser shows the "opens in the protected viewer" / "needs a managed
 * device" pages below instead of content.
 *
 * Data flow (all browser-only — SSR has no client cert, so everything runs in
 * `onMounted`): `GET /api/session` (email + 7-digit user number for the
 * watermark), `GET /api/content/:id` (metadata + segments), Tier E attestation
 * via the host bridge (`window.chrome.webview`, inside the protected viewer
 * only), `POST /api/license`, then a lease
 * per viewing window (`requestLease` → `POST /api/lease` with an ML-KEM public
 * key from the key holder; the server re-validates everything and wraps the
 * segment DEKs to that key). Segment ciphertext comes from
 * `GET /api/segment/:id?leaseId=` (watermarked for images; `&clean=1` only
 * during an approved clean print), the per-lease scrambled font from
 * `GET /api/lease/:id/font`. Actions: `POST /api/clip` (Office grant),
 * `POST /api/share`, `POST /api/print-requests` (+ `/:id/use` to spend an
 * approval), and a long-lived `/api/events` SSE subscription for
 * revoke/print-decided pushes. The person's own annotations come from
 * `GET /api/annotations` and are saved by utils/annotations/store.ts.
 *
 * Rendering/security notes:
 * - Text is drawn inside a *closed* shadow root through a per-lease scrambled
 *   font: the DOM holds only Private-Use-Area glyphs, so copied/scraped text
 *   is gibberish; the font makes it look like the real characters.
 * - The viewer leases *all* visible segments up front (share ranges were
 *   already narrowed server-side into `contentMeta.segments`).
 * - Lease renewal at 80% of TTL; a pushed revoke, a refused renewal
 *   (4xx), or expiry ends the view and wipes keys (`endView`).
 * - Printing is gated twice: `@media print` hides everything unless
 *   `data-printing` is set, and clean-print tiles are served only to the
 *   holder of a just-spent approved clean request.
 * - Lifecycle: workers/host bridge are torn down in `onUnmounted` /
 *   `endView`; a render generation counter aborts stale async renders after
 *   clears so a quick blur/focus can't resurrect a half-drawn page.
 */
// The viewer shares the console layout; inside the protected viewer that
// layout hides the console links and the toolbar below is teleported into
// its top bar. Left commented for reference: the bare-layout version.
// definePageMeta({ layout: false });

import { onDrmEvent } from "~/composables/useDrmEvents";
import {
  attestDevice,
  deviceStatusViaExtension,
  extensionPresent,
  hostInfo,
  inProtectedViewer,
  launchProtectedViewerLink,
  openInBrowserViaBridge,
  openProtectedViewer,
  protectedViewerLink,
} from "~/utils/drm-extension";
import { sideText, watermarkStyle } from "~/utils/text-watermark";
import {
  COLUMN_STYLE,
  PAGE_STYLE,
  STYLE_VARIANTS,
  paginate,
} from "~/utils/paginate";
import { footnoteList, FOOTNOTE_STYLE } from "~/utils/footnotes";
import { scriptTools } from "~/utils/script-tools";
import type { Sung } from "../../../shared/sung";
import {
  pageGeometry,
  type PageSetup,
  type PageText,
} from "../../../shared/page";
import type { Block } from "~/utils/annotations/anchors";
import { createAnnotator, type Annotator } from "~/utils/annotations/annotator";
import { buildSheet, type Sheet } from "~/utils/annotations/sheet";
import {
  agentKeyHolder,
  workerKeyHolder,
  type KeyHolder,
} from "~/utils/key-holder";
// Viewer for both tiers (plan.md §4/§5). Tier E (threat model T-19, T-20)
// runs only inside rudrm-agent's protected viewer: the agent's own window,
// excluded from screen capture, hosting this page in WebView2. There the
// agent's attestation token goes with the license, and it signs every lease. In
// Chrome or Edge this page is the Tier D viewer; for an item that allows E,
// the RUDRM extension offers to open the protected viewer instead.
// Runs against the mTLS entry (server.mjs / nuxt-mtls) only - the plain
// `nuxt` dev service has no client cert, so this page can't authenticate
// there. See CLAUDE.md "Tier D viewer".
//
// Browser handles mTLS cert presentation itself (that's what requestCert
// on the TLS layer triggers) - no JS auth code here, every same-origin
// fetch() just works once the user has a cert the server recognizes.

/** One encrypted piece of the item: a paragraph, a block of a document, or a tile of an image. */
interface SegmentMeta {
  id: string;
  segmentIndex: number;
  kind: "text_paragraph" | "image_tile" | "rich_text" | "page_text";
  sizeBytes: number;
  blockIndex: number | null;
  /** A document block in a column layout: [layout number, column, how many columns]. */
  place: [number, number, number] | null;
  tileLeft: number | null;
  tileTop: number | null;
  tileWidth: number | null;
  tileHeight: number | null;
}

/**
 * The parts of `GET /api/content/:id` this page uses. `segments` holds only those the caller may
 * see.
 */
interface ContentMeta {
  /** Null for a document without pages, and for text and pictures. */
  pageSetup?: PageSetup | null;
  yourAllowedTiers?: string[];
  isCreator?: boolean;
  /** The server collects what is on screen, for the creator's "who has read it". */
  readTracking?: boolean;
  id: string;
  title: string;
  contentType: "text" | "image" | "document";
  imageWidth: number | null;
  imageHeight: number | null;
  metadata?: { tag: string; value: string }[];
  policies: {
    tier: string;
    canView: boolean;
    canClipWord: boolean;
    canClipPpt: boolean;
    canClipOutlook: boolean;
    canShare: boolean;
    canShareWhole: boolean;
    canRequestPrint: boolean;
    canAnnotate: boolean;
  }[];
  yourShareRange?:
    | { kind: "whole" }
    | { kind: "range"; startIndex: number; endIndex: number };
  segments: SegmentMeta[];
}

const route = useRoute();
const toast = useToast();
const contentId = route.params.id as string;

// managed-only: this PC can't show it; elsewhere: it opens in the protected
// viewer instead; ended: revoked or expired. Only "ready" shows content.
const status = ref<
  "loading" | "error" | "ready" | "managed-only" | "elsewhere" | "ended"
>("loading");
// Why the view ended (revoked, expired, ...), shown in place of the content.
const endedReason = ref("");
// True when the lease itself ran out (not a refusal): the person can reopen the item for a new one.
const endedExpired = ref(false);
const errorMessage = ref("");
// The loading steps, shown until the item is up and left on screen if one fails.
const progress = ref<string[]>([]);
// How much of the first part is here, 0 to 1. Undefined until that is known: a moving bar.
const loaded = ref<number>();
/** Starts a step: "Requesting the license…". Called by: onMounted and renderAll, while loading. */
function begin(line: string) {
  if (status.value === "loading") progress.value.push(line);
}
/** Replaces the current step's line: its result, or how far it has got. Called by: the same. */
function finish(line: string) {
  if (status.value === "loading")
    progress.value[progress.value.length - 1] = line;
}
const contentMeta = ref<ContentMeta | null>(null);
// A script's contents list and "My part" (utils/script-tools.ts), in a shadow root of their own.
const toolsHost = ref<HTMLElement | null>(null);
let tools: ShadowRoot | null = null;
let myPart: string[] = [];
// What is still loading once the start of a long item is on screen.
const loadingRest = ref("");
// The segment at the top of the window: saved as the reader scrolls, and gone back to.
let place: number | null = null;
let savedPlace: number | null = null;
let placeTimer: ReturnType<typeof setTimeout> | undefined;
// Segments decrypted during this view, so a re-render asks the key holder only for those.
const decrypted = new Set<string>();
const watermarkLabel = ref("");
const hidden = ref(false);
const readingNotice = ref(false);
// "E" inside the protected viewer once rudrm-agent attests, else "D".
const viewTier = ref<"E" | "D">("D");
// True inside rudrm-agent's protected viewer (set on mount so server and
// client render the same markup first).
const protectedViewer = ref(false);
// Why Tier E isn't available here (shown on the managed-only page).
const tierEReason = ref("");
// Capture exclusion for this window (protected viewer): "protected", or why not.
const captureState = ref("");
// In a browser, for an item allowing E: the extension can open the protected viewer.
const canOpenProtected = ref(false);
// No extension: a rudrm:// link the agent handles (set when the item allows Tier E).
const protectedLink = ref("");
// Tier D shown for an item that also allows Tier E, because the extension didn't answer.
const noExtensionNotice = ref(false);
// Tier D shown because this PC's device isn't enrolled for Tier E (pending/rejected/no TPM):
// the agent's own status text, so the person sees the actual reason.
const deviceNotice = ref("");
const protectedMessage = ref("");
let userEmail: string | undefined;
// The viewer's 7-digit user number, for the text watermark (utils/text-watermark.ts).
let userNumber = "";
// The code of this opening of the item, from the license; marks the text with the number.
let viewCode = "";

// Why the protected viewer didn't open, shown in a dialog (set only by a click, not by the automatic try on load).
const protectedError = ref("");

/**
 * Ask the browser extension (or, when none answered, the `rudrm://` protocol
 * link) to open this item in rudrm-agent's protected viewer. The extension
 * never relays attestation tokens to the page — it only asks the agent to
 * launch its own window (T-20); without the extension the `rudrm://` link is
 * the fallback and the browser asks before launching anything.
 * Called by: Vue, on click of Open protected viewer; onMounted, by itself.
 * @param fromClick true for a user click (failures get a dialog); false for
 *   the automatic try on page load (failures stay a polite status message
 *   so an E-or-D item can still fall back to Tier D in the browser)
 * @returns whether the protected viewer opened
 */
async function openProtected(fromClick = true): Promise<boolean> {
  protectedMessage.value = "Opening the protected viewer…";
  console.info(
    "[rudrm] opening the protected viewer",
    protectedLink.value ? "(rudrm:// link)" : "(extension)",
  );
  const r = protectedLink.value
    ? await launchProtectedViewerLink(protectedLink.value)
    : await openProtectedViewer(contentId);
  console.info(
    "[rudrm] protected viewer:",
    r.ok ? "opened" : `failed: ${r.error}`,
  );
  protectedMessage.value = r.ok
    ? "Opened in the RUDRM protected viewer. Look for its window."
    : `The protected viewer didn't open: ${r.error}`;
  if (!r.ok && fromClick)
    protectedError.value = `The protected viewer didn't open: ${r.error}.`;
  return r.ok;
}

/**
 * Hand this item to the default browser as Tier D (from inside the protected viewer,
 * when this device turns out not to be Tier-E-capable after all).
 * Called by: Vue, on click of Open in browser (Tier D).
 */
async function openInBrowser() {
  try {
    await openInBrowserViaBridge(contentId);
    protectedMessage.value =
      "Opened in your browser as Tier D. Close this window.";
  } catch (err) {
    protectedMessage.value = `Couldn't open the browser: ${(err as Error).message}`;
  }
}
const clipMessage = ref("");
const clipBusy = ref(false);
const viewPolicy = computed(() =>
  contentMeta.value?.policies.find((p) => p.tier === viewTier.value),
);
const canClip = computed(() => ({
  word: !!contentMeta.value && !!viewPolicy.value?.canClipWord,
  ppt: !!contentMeta.value && !!viewPolicy.value?.canClipPpt,
  outlook: !!contentMeta.value && !!viewPolicy.value?.canClipOutlook,
}));
// Sharing (plan.md §8) offered only where the viewing tier's rules allow it.
// A selection needs text to select; someone who was themselves shared only a
// snippet can't pass on the whole item (the server enforces both).
const canShare = computed(() => ({
  part:
    !!contentMeta.value &&
    contentMeta.value.contentType !== "image" &&
    !!viewPolicy.value?.canShare,
  whole:
    !!viewPolicy.value?.canShareWhole &&
    contentMeta.value?.yourShareRange?.kind !== "range",
}));
/** One person in `GET /api/users/directory`. */
type DirUser = { email: string; displayName: string };
const shareOpen = ref(false);
const shareBusy = ref(false);
const shareError = ref("");
const shareMessage = ref("");
const sharePeople = ref<DirUser[]>([]);
const shareTo = ref<DirUser[]>([]);
const shareNote = ref("");
// What the open dialog will send: the paragraphs the selection touched, or everything.
const shareRange = ref<
  { kind: "whole" } | { kind: "range"; startIndex: number; endIndex: number }
>({ kind: "whole" });
const shareWhat = computed(() => {
  const r = shareRange.value;
  if (r.kind === "whole") return "the whole item";
  const what =
    contentMeta.value?.contentType === "text" ? "paragraph" : "block";
  return r.startIndex === r.endIndex
    ? `${what} ${r.startIndex + 1}, which contains your selection`
    : `${what}s ${r.startIndex + 1} to ${r.endIndex + 1}, which contain your selection`;
});

/**
 * Open the share dialog. For a selection share, the paragraph range comes
 * from `selectedSegmentRange()` (ShadowRoot selection → segment indexes);
 * whole-item shares send `{ kind: "whole" }`. Loads the people directory
 * lazily on first open. The server caps the share at the caller's own
 * effective access (range/tier/window), so the UI options are advisory.
 * Called by: Vue, from the Share with menu.
 * @param whole true = entire item; false = current text selection
 */
async function openShare(whole: boolean) {
  shareMessage.value = "";
  shareError.value = "";
  if (whole) {
    shareRange.value = { kind: "whole" };
  } else {
    const sel = selectedSegmentRange();
    if (!sel) {
      shareMessage.value = "Select the text to share first.";
      return;
    }
    shareRange.value = {
      kind: "range",
      startIndex: sel.startIndex,
      endIndex: sel.endIndex,
    };
  }
  try {
    if (!sharePeople.value.length) {
      const res = await fetch("/api/users/directory");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      sharePeople.value = await res.json();
    }
    shareTo.value = [];
    shareNote.value = "";
    shareOpen.value = true;
  } catch (err) {
    shareMessage.value = `Couldn't load people: ${(err as Error).message}`;
  }
}

/**
 * Send one `POST /api/share` per chosen person, at the *viewing* tier.
 * Partial failures keep the failed people selected and report each error;
 * full success closes the dialog. Failures are matched back by display-name
 * prefix, which is why the list is rebuilt from the error strings.
 * Called by: Vue, on click of Share in the dialog.
 */
async function sendShare() {
  shareBusy.value = true;
  shareError.value = "";
  const failed: string[] = [];
  let sent = 0;
  for (const person of shareTo.value) {
    const res = await fetch("/api/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contentId,
        sharedToEmail: person.email,
        tier: viewTier.value,
        contextNote: shareNote.value.trim() || undefined,
        range: shareRange.value,
      }),
    });
    if (res.ok) sent++;
    else
      failed.push(
        `${person.displayName}: ${(await res.json().catch(() => ({}))).statusMessage ?? `HTTP ${res.status}`}`,
      );
  }
  shareBusy.value = false;
  if (failed.length) {
    shareTo.value = shareTo.value.filter((p) =>
      failed.some((f) => f.startsWith(`${p.displayName}:`)),
    );
    shareError.value = `Not shared with ${failed.join("; ")}`;
    if (sent)
      shareMessage.value = `Shared with ${sent} ${sent === 1 ? "person" : "people"}.`;
    return;
  }
  shareOpen.value = false;
  shareMessage.value = `Shared ${shareRange.value.kind === "whole" ? "the whole item" : "your selection"} with ${sent} ${sent === 1 ? "person" : "people"}.`;
}

// Printing (2026-12-16): off unless the creator's rules for this tier say people may
// ask. Each print is one approval by the creator, with a justification; "without
// watermark" is a separate ask. Pressing Print spends the approval.
/** One of the caller's own print requests for this item. */
type PrintReq = {
  id: string;
  clean: boolean;
  status: "pending" | "approved" | "declined" | "used";
};
const canAskPrint = computed(() => !!viewPolicy.value?.canRequestPrint);
const printReqs = ref<PrintReq[]>([]);
const printAskOpen = ref(false);
const printAskClean = ref(false);
const printJustification = ref("");
const printBusy = ref(false);
const printError = ref("");
const printMessage = ref("");
/**
 * The newest open (pending or approved) request of a kind.
 * Called by: printItem().
 * @param clean whether to look for the kind without visible watermark
 */
const openPrint = (clean: boolean) =>
  printReqs.value.find(
    (r) =>
      r.clean === clean && (r.status === "pending" || r.status === "approved"),
  );
// While set, the page shows un-watermarked content (clean print only).
const cleanPrint = ref(false);
const printing = ref(false);

/**
 * Reload this item's outgoing print requests (`GET /api/print-requests`).
 * No-op when the viewing tier doesn't allow print requests. Failures are
 * swallowed: the buttons simply stay as they were (maybe stale until the
 * next reload trigger).
 * Called by: onMounted, sendPrintAsk(), printNow(), and the print-decided event.
 */
async function loadPrintReqs() {
  if (!canAskPrint.value) return;
  try {
    const res = await fetch(`/api/print-requests?contentId=${contentId}`);
    if (res.ok) printReqs.value = (await res.json()).outgoing;
  } catch {
    // Offline or signed out: the buttons just stay as they were.
  }
}

/**
 * Open the print-request dialog for one kind (justification is required server-side).
 * Called by: Vue, from the Print menu.
 * @param clean whether to ask for a print without visible watermark
 */
function openPrintAsk(clean: boolean) {
  printAskClean.value = clean;
  printJustification.value = "";
  printError.value = "";
  printAskOpen.value = true;
}

/**
 * Send the print request (`POST /api/print-requests`); the owner answers on the Requests page.
 * Called by: Vue, on click of Send request.
 */
async function sendPrintAsk() {
  printBusy.value = true;
  printError.value = "";
  const res = await fetch("/api/print-requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contentId,
      justification: printJustification.value,
      clean: printAskClean.value,
    }),
  });
  printBusy.value = false;
  if (!res.ok) {
    printError.value =
      (await res.json().catch(() => ({}))).statusMessage ??
      `HTTP ${res.status}`;
    return;
  }
  printAskOpen.value = false;
  printMessage.value =
    "Print request sent. You'll be told when the owner answers.";
  await loadPrintReqs();
}

/**
 * Spend an approved print request and print once. The `/use` POST is atomic
 * (approved → used) on the server, so this can't print twice. For a clean
 * print, segments are re-fetched with `?clean=1` — the server serves
 * un-watermarked tiles only to the holder of this just-spent approval, for
 * 2 minutes — and the watermark frame/overlay are dropped for the print
 * render. `window.print()` runs under `@media print`, which hides everything
 * unless `data-printing` is set; the normal watermarked view is restored
 * afterwards. The approval is spent before printing, so a failed print
 * dialog can't be retried with the same approval.
 * Called by: startPrint() and printAfterChoice().
 * @param clean true = the watermarkless kind requested (`clean: true`)
 * @param withAnnotations print the person's own annotations, inserted space and margins too
 */
async function printNow(clean: boolean, withAnnotations = false) {
  const req = printReqs.value.find(
    (r) => r.clean === clean && r.status === "approved",
  );
  if (!req || printing.value) return;
  printing.value = true;
  printMessage.value = "";
  try {
    const res = await fetch(`/api/print-requests/${req.id}/use`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok)
      throw new Error(
        (await res.json().catch(() => ({}))).statusMessage ??
          `HTTP ${res.status}`,
      );
    cleanPrint.value = clean;
    printAnnotations = withAnnotations;
    await renderAll(false);
    await nextTick();
    window.print();
  } catch (err) {
    printMessage.value = `Couldn't print: ${(err as Error).message}`;
  } finally {
    cleanPrint.value = false;
    printing.value = false;
    if (status.value === "ready")
      renderAll(false).catch((e) => console.error("re-render failed", e));
    await loadPrintReqs();
  }
}

// With annotations on the page, printing asks first whether to include them.
const printChoiceOpen = ref(false);
const printChoiceClean = ref(false);
const printChoiceWith = ref(true);
let printChosen = false;
let printAnnotations = false;

/**
 * Print with an approval, asking first about the annotations if there are any.
 * Called by: Vue, from the Print menu.
 * @param clean which kind of approval to spend
 */
function startPrint(clean: boolean) {
  if (!annotator.value?.state.count) return printNow(clean);
  printChoiceClean.value = clean;
  printChoiceWith.value = true;
  printChosen = false;
  printChoiceOpen.value = true;
}
/**
 * Once the dialog is gone from the page, so it isn't printed.
 * Called by: Vue, once the Print dialog has closed. `printChosen` says whether it was by Print or
 * by Cancel.
 */
function printAfterChoice() {
  if (printChosen) printNow(printChoiceClean.value, printChoiceWith.value);
}

// The toolbar stays at the top of the window once scrolling would take it off (CSS sticky; in
// the protected viewer it is in the layout's top bar, which is what sticks). Its height is kept
// in --pinned-top, so that the annotation tools stick below it and jumps don't land under it.
const toolbar = ref<HTMLElement | null>(null);
const pinnedTop = ref(0);
let toolbarSize: ResizeObserver | null = null;
/** Called by: onMounted. */
function watchPinnedHeight() {
  const el = protectedViewer.value
    ? toolbar.value?.closest<HTMLElement>("header")
    : toolbar.value;
  if (!el) return;
  toolbarSize = new ResizeObserver(() => (pinnedTop.value = el.offsetHeight));
  toolbarSize.observe(el);
}

// Toolbar menus: Copy to…, Share with…, Print… (one popup each; the actions are the functions above).
const copyMenu = ref();
const shareMenu = ref();
const printMenu = ref();
const copyItems = computed(() => [
  {
    label: "Word",
    disabled: !canClip.value.word,
    command: () => copyTo("word"),
  },
  {
    label: "PowerPoint",
    disabled: !canClip.value.ppt,
    command: () => copyTo("ppt"),
  },
  {
    label: "Outlook email",
    disabled: !canClip.value.outlook,
    command: () => copyTo("outlook"),
  },
]);
const shareItems = computed(() => [
  {
    label: "Selected text",
    visible: canShare.value.part,
    command: () => openShare(false),
  },
  {
    label: "Entire document",
    visible: canShare.value.whole,
    command: () => openShare(true),
  },
]);
/**
 * Build one print-menu entry for a kind, reflecting its request state:
 * approved → "print now"; pending → disabled "(request sent)"; otherwise →
 * open the ask dialog. One entry per kind (watermarked / clean).
 * Called by: the `printItems` computed.
 * @param clean whether this entry is the watermarkless kind
 * @param label base menu label
 */
function printItem(clean: boolean, label: string) {
  const status = openPrint(clean)?.status;
  if (status === "approved")
    return {
      label: `${label}: print now`,
      disabled: printing.value,
      command: () => startPrint(clean),
    };
  if (status === "pending")
    return { label: `${label} (request sent)`, disabled: true };
  return { label: `${label}…`, command: () => openPrintAsk(clean) };
}
const printItems = computed(() => [
  printItem(false, "Protected document"),
  printItem(true, "Without visible watermark"),
]);

// ----------------------------------------------------------- annotations
// The person's own layer over the item (utils/annotations/annotator.ts), under
// a key that came with the lease. Attached to the page after each render.
const annotator = shallowRef<Annotator | null>(null);
const annotationList = ref<HTMLDivElement | null>(null);
const annotationMessage = ref("");
const deleteAllOpen = ref(false);
const deleteAllBusy = ref(false);
const deleteAllError = ref("");
// Shown on the closing page: what became of the annotations.
const endedAnnotations = ref("");
// The layer whose key the current lease carries.
let layerId: string | undefined;

/**
 * Fetch and decrypt the layer. The item is shown either way; without its layer, annotating is off.
 * Called by: onMounted, after the first lease.
 */
async function loadAnnotations() {
  const a = createAnnotator({
    leaseId: () => leaseId,
    selection: () => selectedSegmentRange(false),
    clearSelection: () => {
      setPicked(null);
      (shadow as any)?.getSelection?.()?.removeAllRanges();
    },
    list: () => annotationList.value,
    readOnly: !viewPolicy.value?.canAnnotate,
    beforeMeasure: repage,
  });
  try {
    /** The encrypted layer as the server has it now; nulls when there is none. */
    const get = async () => {
      const res = await fetch(`/api/annotations?leaseId=${leaseId}`);
      if (!res.ok)
        throw new Error(
          (await res.json().catch(() => ({}))).statusMessage ??
            `HTTP ${res.status}`,
        );
      return (await res.json()) as {
        layerId: string | null;
        blob: string | null;
      };
    };
    let layer = await get();
    // Made in another window since this lease was granted: a new lease has its key.
    if (layer.layerId && layer.layerId !== layerId) {
      await requestLease(leaseId);
      layer = await get();
    }
    if (layer.layerId && layer.blob && keys) {
      const blob = Uint8Array.from(atob(layer.blob), (c) => c.charCodeAt(0));
      a.load(
        JSON.parse(
          new TextDecoder().decode(await keys.decrypt(layer.layerId, blob)),
        ),
      );
    }
    annotator.value = a;
  } catch (err) {
    annotationMessage.value = `Your annotations couldn't be loaded: ${(err as Error).message}. Reload the page to try again.`;
  }
}

/**
 * The rendered blocks, in reading order, as annotations see them.
 * Called by: attachAnnotations().
 */
function annotationBlocks(): Block[] {
  if (!textBody || !contentMeta.value) return [];
  /** One block from its segments and its element. */
  const block = (segs: SegmentMeta[], el: HTMLElement): Block => {
    const sorted = [...segs].sort((a, b) => a.segmentIndex - b.segmentIndex);
    return {
      ids: sorted.map((s) => s.id),
      el,
      picture: segs[0]!.kind === "image_tile",
      index: sorted[0]!.segmentIndex,
    };
  };
  if (contentMeta.value.contentType === "document")
    return docBlocks.map((b) => block(b.segs, b.el!));
  if (contentMeta.value.contentType === "image")
    return [
      block(
        contentMeta.value.segments,
        textBody.querySelector<HTMLElement>(".pic")!,
      ),
    ];
  return [
    ...textBody.querySelectorAll<HTMLElement>("[data-segment-index]"),
  ].map((el) =>
    block(
      [
        contentMeta.value!.segments.find(
          (s) => s.segmentIndex === Number(el.dataset.segmentIndex),
        )!,
      ],
      el,
    ),
  );
}

/**
 * Delete the person's whole layer.
 * Called by: Vue, on click of Delete all in the dialog.
 */
async function deleteAllAnnotations() {
  deleteAllBusy.value = true;
  deleteAllError.value = "";
  try {
    await annotator.value?.deleteAll(contentId);
    deleteAllOpen.value = false;
  } catch (err) {
    deleteAllError.value = `Not deleted: ${(err as Error).message}`;
  } finally {
    deleteAllBusy.value = false;
  }
}

const textHost = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);

let shadow: ShadowRoot | null = null;
// Who holds the lease keys: a Worker here (Tier D) or rudrm-agent (Tier E).
let keys: KeyHolder | null = null;
const keyHolderKind = ref<"" | KeyHolder["kind"]>("");
let leaseId = "";
let licenseId = "";
let leaseExpiresAt = 0;
let renewTimer: ReturnType<typeof setTimeout> | undefined;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
/** Stops this view listening on the tab's event stream. */
let unlisten: (() => void)[] = [];
let charMap: Record<string, number> = {};
const segmentById = new Map<string, SegmentMeta>();

/**
 * Map plaintext characters to Private-Use-Area code points via the per-lease
 * session font's char map, so the DOM contains only PUA glyphs (copy/scrape
 * yields gibberish) while the loaded font renders the real shapes. Unmapped
 * characters (e.g. space, kept printable so paragraphs still wrap) pass
 * through unchanged.
 * Called by: renderSegment() and renderRichText().
 * @param text plaintext segment text (already UTF-16-decoded by the caller)
 */
function scrambleText(text: string): string {
  return Array.from(text)
    .map((ch) => {
      const cp = charMap[ch];
      return cp !== undefined ? String.fromCodePoint(cp) : ch;
    })
    .join("");
}

/**
 * Render one decrypted segment of a plain text/image item: text becomes a
 * scrambled `<p>` appended to the shadow-root body; image tiles are drawn at
 * their stored `tileLeft`/`tileTop` on the page canvas. Documents use
 * `renderDocSegment` instead.
 * Called by: renderAll(), for text and image items.
 * @param seg segment metadata (kind + position)
 * @param plaintext decrypted segment bytes handed over by the key holder
 */
async function renderSegment(seg: SegmentMeta, plaintext: Uint8Array) {
  if (seg.kind === "text_paragraph") {
    if (!textBody) return;
    const p = document.createElement("p");
    p.dataset.segmentIndex = String(seg.segmentIndex);
    p.textContent = scrambleText(new TextDecoder().decode(plaintext));
    p.style.fontFamily = "RUDRMSession, sans-serif";
    p.style.userSelect = "text";
    p.style.scrollMarginTop = "var(--pinned-top, 0)";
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
/**
 * Styles of a document's blocks, for a <style> in the shadow root. The m- classes are text marks:
 * bold, italic, underline, strikethrough, code.
 */
const DOC_STYLE = `
${COLUMN_STYLE}
${STYLE_VARIANTS}
.doc .pg-col > :not(.li) { margin: 0 0 0.8em; }
.doc { font-family: RUDRMSession, sans-serif; line-height: 1.6; }
.doc [data-segment-index], .doc .pic { scroll-margin-top: var(--pinned-top, 0); }
.doc > * { white-space: pre-wrap; margin: 0 0 0.8em; }
.doc h1 { font-size: 1.8em; line-height: 1.25; } .doc h2 { font-size: 1.4em; } .doc h3 { font-size: 1.15em; }
.doc .li { padding-left: 1.6em; position: relative; margin-bottom: 0.3em; }
.doc .bullet::before { content: "•"; position: absolute; left: 0.5em; }
.doc .ordered { counter-increment: pqol; }
.doc :not(.ordered) + .ordered, .doc .ordered:first-child { counter-reset: pqol; }
.doc .ordered::before { content: counter(pqol) "."; position: absolute; left: 0; }
.doc blockquote { border-left: 3px solid var(--pq-line); padding-left: 1em; color: var(--pq-steel); }
/* See-through, so a highlight under the text shows. */
.doc pre { background: rgba(var(--pq-ink-rgb), 0.06); padding: 0.6em 0.8em; }
.doc .m-b { font-weight: 700; } .doc .m-i { font-style: italic; } .doc .m-u { text-decoration: underline; }
.doc .m-s { text-decoration: line-through; } .doc .m-u.m-s { text-decoration: underline line-through; }
.doc .m-c { background: rgba(var(--pq-ink-rgb), 0.06); }
.doc .m-sub, .doc .m-sup { font-size: 0.72em; line-height: 0; }
.doc .m-sub { vertical-align: sub; } .doc .m-sup { vertical-align: super; }
/* A link is shown, never followed: its address isn't kept. */
.doc .m-a { color: light-dark(#1d5fbf, #8ab4f8); text-decoration: underline; }
.doc .mine { background-color: var(--part-bg, rgba(255, 212, 0, 0.35)); }
/* Where a picked part sings in a picture of music (utils/script-tools.ts). */
.doc .pic { position: relative; }
.doc .pic-body { display: block; }
.doc .sung { position: absolute; bottom: 0; background-color: var(--part-bg); mix-blend-mode: multiply; pointer-events: none; }
/* A music picture in a picked part's singing: the wash sits behind the canvas, so outline it instead. */
.doc .pic.mine { outline: 3px solid var(--part-solid, rgb(196, 154, 0)); outline-offset: -3px; }
/* A cue is someone else's line: a grey bar, not a paler shade that reads as part of yours. */
.doc .cue { box-shadow: -4px 0 0 var(--pq-steel); }
.doc .task::before { content: "\\2610"; position: absolute; left: 0.2em; }
.doc .done::before { content: "\\2611"; position: absolute; left: 0.2em; }
.doc .table { display: grid; margin: 0 0 0.8em; white-space: normal; overflow-x: auto; }
.doc.pg-flow .table { display: grid; }
.doc .td { border: 1px solid var(--pq-line); margin: 0 -1px -1px 0; padding: 0.3em 0.5em; min-width: 0; }
.doc .td.th { background: rgba(var(--pq-ink-rgb), 0.05); font-weight: 700; }
.doc .td > * { white-space: pre-wrap; margin: 0; }
.doc canvas { display: block; max-width: 100%; height: auto; }
`;

/** A block of a document: its segments, and what they are drawn into. */
type DocBlock = {
  index: number;
  segs: SegmentMeta[];
  el?: HTMLElement;
  ctx?: CanvasRenderingContext2D | null;
  cell?: TableCell;
  /** A text block's words, once decrypted, for the contents list and "My part". */
  text?: string;
};
/** [table, row, column, column span, row span, header, width] - server/utils/document.ts BlockAttrs. */
type TableCell = [number, number, number, number, number, number, number];
/** A text block's decrypted JSON (server/utils/document.ts RichText). */
type RichText = {
  b: string;
  t: string;
  m: [number, number, string][];
  n?: [number, string][];
  a?: { al?: string; lh?: number; in?: number; brk?: 1; cell?: TableCell };
};
let docBlocks: DocBlock[] = [];

/**
 * Build the document skeleton inside the shadow root: group segments by
 * `blockIndex` (reading order), create one placeholder `<p>` per text block
 * and one canvas per image, and append the document stylesheet. Real block
 * elements replace the placeholders as segments decrypt (`renderRichText`).
 * Called by: renderAll(), for documents.
 */
function layoutDocument() {
  if (!shadow || !textBody || !contentMeta.value) return;
  const byBlock = new Map<number, SegmentMeta[]>();
  for (const seg of contentMeta.value.segments) {
    if (seg.kind === "page_text") continue; // the header and footer (repage)
    const k = seg.blockIndex ?? seg.segmentIndex;
    byBlock.set(k, [...(byBlock.get(k) ?? []), seg]);
  }
  const style = document.createElement("style");
  style.textContent = DOC_STYLE;
  const root = document.createElement("div");
  root.className = "doc";
  docBlocks = [...byBlock.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, segs]) => ({ index, segs }));
  for (const b of docBlocks) {
    if (b.segs[0].kind === "image_tile") {
      const c = document.createElement("canvas");
      c.width = Math.max(
        ...b.segs.map((t) => (t.tileLeft ?? 0) + (t.tileWidth ?? 0)),
      );
      c.height = Math.max(
        ...b.segs.map((t) => (t.tileTop ?? 0) + (t.tileHeight ?? 0)),
      );
      c.className = "pic-body";
      b.ctx = c.getContext("2d");
      b.el = document.createElement("div");
      b.el.className = "pic";
      const tiles = b.segs.map((t) => t.segmentIndex);
      b.el.dataset.picture = `${Math.min(...tiles)}-${Math.max(...tiles)}`; // selectedSegmentRange()
      b.el.append(c);
    } else {
      b.el = document.createElement("p"); // replaced by the real block element once decrypted
      b.el.dataset.segmentIndex = String(b.segs[0].segmentIndex);
    }
    b.el.hidden = true; // until its first piece arrives
    root.appendChild(b.el);
  }
  style.textContent +=
    ".doc [hidden] { display: none !important; } .pic.picked .pic-body { outline: 3px solid Highlight; outline-offset: -3px; }";
  shadow.append(style);
  const g = geometry.value;
  if (!g) {
    style.textContent += FOOTNOTE_STYLE;
    textBody.append(root);
    return;
  }
  // A paged document: the blocks are the flow's own children, after the element paginate() fills.
  textBody.classList.add("paged");
  textBody.style.width = `${g.width}px`;
  style.textContent += PAGE_STYLE;
  root.classList.add("pg-flow");
  pages = document.createElement("div");
  root.prepend(pages);
  flow = root;
  textBody.append(root);
}

const geometry = computed(() =>
  contentMeta.value?.pageSetup
    ? pageGeometry(contentMeta.value.pageSetup)
    : null,
);
let flow: HTMLElement | null = null;
let pages: HTMLElement | null = null;
let pageText: PageText & { sung?: Record<number, Sung[]> } = {
  header: "",
  footer: "",
};
/** Breaks a paged document into pages again. Called by: renderAll() and the annotator's layout. */
function repage() {
  const g = geometry.value;
  if (!g || !flow?.isConnected || !pages) return;
  const shown = {
    header: scrambleText(pageText.header),
    footer: scrambleText(pageText.footer),
  };
  // Between pages the number runs across again, so each page sits in its own ring.
  paginate(
    flow,
    pages,
    g,
    shown,
    userNumber && !cleanPrint.value
      ? scrambleText(sideText({ userNumber, viewCode }).slice(0, 600))
      : "",
  );
}

// Everything sits on a sheet of fixed width (utils/annotations/sheet.ts). Around
// text and documents: the user number down both sides, and in Morse under every
// line (utils/text-watermark.ts). Rebuilt on every render, since a clear empties
// the shadow root.
let textBody: HTMLElement | null = null;
let sheet: Sheet | null = null;

/**
 * (Re)build the sheet and, for text, the watermark frame around it: the
 * viewer's 7-digit user number and the view code down both sides and in Morse under the lines
 * (`utils/text-watermark.ts`), skipped for a clean print. A picture item's
 * canvas stays in the page and shows through a slot. Must be rebuilt on every
 * render because `clearRendering` empties the shadow root.
 * Called by: renderAll().
 */
function buildFrame() {
  textBody = null;
  sheet?.destroy();
  sheet = null;
  if (!shadow || !textHost.value) return;
  const image = contentMeta.value?.contentType === "image";
  const frame = document.createElement("div");
  frame.className = "wm";
  const body = document.createElement("div");
  body.className = image ? "wm-body" : "wm-body text";
  sheet = buildSheet(textHost.value, shadow, frame, body, { shrink: !image });
  if (!image && userNumber && !cleanPrint.value) {
    const style = document.createElement("style");
    style.textContent = watermarkStyle({ userNumber, viewCode });
    shadow.append(style);
    for (const side of ["wm-top", "wm-right", "wm-bottom", "wm-left"]) {
      const d = document.createElement("div");
      d.className = `wm-side ${side}`;
      d.setAttribute("aria-hidden", "true");
      if (side === "wm-top" || side === "wm-bottom")
        d.textContent = sideText({ userNumber, viewCode });
      frame.append(d);
    }
  }
  if (image) {
    const pic = document.createElement("div");
    pic.className = "pic";
    const slot = document.createElement("slot");
    slot.className = "pic-body";
    pic.append(slot);
    body.append(pic);
  }
  frame.append(body);
  sheet.fit();
  textBody = body;
}

/**
 * Render one `rich_text` block: plaintext JSON `{b, t, m}` (block type, text,
 * marks) becomes a semantic element (h1/h2/h3/blockquote/pre/list div), with
 * the text split at every mark boundary so each span carries exactly the
 * marks covering it. Text is scrambled through the session font.
 * Called by: renderDocSegment().
 * @param b document block being filled (its placeholder element is replaced)
 * @param plaintext decrypted block JSON bytes
 */
const PARAGRAPH_STYLES = [
  "title",
  "subtitle",
  "intense",
  "character",
  "dialogue",
  "direction",
  "lyric",
  "scene",
  "song",
];
async function renderRichText(b: DocBlock, plaintext: Uint8Array) {
  const rt = JSON.parse(new TextDecoder().decode(plaintext)) as RichText;
  await Promise.all(
    [
      ...new Set(
        rt.m.flatMap(([, , f]) => (f.startsWith("f:") ? [f.slice(2)] : [])),
      ),
    ].map(loadFamily),
  );
  // Title and subtitle are divs so that, like headings, they carry no Morse strip.
  const tag =
    {
      title: "div",
      subtitle: "div",
      scene: "div",
      song: "div",
      h1: "h1",
      h2: "h2",
      h3: "h3",
      h4: "h4",
      h5: "h5",
      h6: "h6",
      quote: "blockquote",
      intense: "blockquote",
      code: "pre",
    }[rt.b] ??
    (["bullet", "ordered", "task", "done"].includes(rt.b) ? "div" : "p");
  const el = document.createElement(tag);
  if (["bullet", "ordered", "task", "done"].includes(rt.b))
    el.className = `li ${rt.b}`;
  if (PARAGRAPH_STYLES.includes(rt.b)) el.dataset.style = rt.b;
  b.text = rt.t;
  el.dataset.segmentIndex = String(b.segs[0].segmentIndex);
  el.style.userSelect = "text";
  // Split the text at every mark boundary; each piece gets the marks covering it.
  const cuts = [
    ...new Set([
      0,
      rt.t.length,
      ...rt.m.flatMap(([s, e]) => [s, e]),
      ...(rt.n ?? []).map(([at]) => at),
    ]),
  ].sort((x, y) => x - y);
  /** The footnote marks at one place; they hold no text of their own. */
  const marksAt = (at: number) => {
    for (const [, note] of (rt.n ?? []).filter(([where]) => where === at)) {
      const sup = document.createElement("sup");
      sup.dataset.footnote = scrambleText(note);
      el.appendChild(sup);
    }
  };
  marksAt(0);
  for (let i = 0; i < cuts.length - 1; i++) {
    const [s, e] = [cuts[i], cuts[i + 1]];
    if (e <= s) continue;
    const span = document.createElement("span");
    span.textContent = scrambleText(rt.t.slice(s, e));
    for (const [ms, me, f] of rt.m) if (ms <= s && me >= e) applyMark(span, f);
    el.appendChild(span);
    marksAt(e);
  }
  const a = rt.a ?? {};
  if (a.al) el.style.textAlign = a.al;
  if (a.lh) {
    el.style.lineHeight = String(a.lh);
    // the Morse tile is two line boxes tall (utils/text-watermark.ts)
    el.style.setProperty("--wm-line", String(a.lh));
  }
  if (a.in) el.style.marginLeft = `${a.in * 2}em`;
  if (a.cell) b.cell = a.cell;
  b.el!.replaceWith(el);
  b.el = el;
  if (a.brk) {
    const brk = document.createElement("div");
    brk.dataset.pageBreak = ""; // paginate() gives it the height that reaches the next page
    el.before(brk);
  }
}

/** Puts an unpaged document's footnotes after its last block. Called by: renderAll(). */
function listFootnotes() {
  const root = shadow?.querySelector(".doc");
  const marks = [
    ...(root?.querySelectorAll<HTMLElement>("[data-footnote]") ?? []),
  ];
  root?.querySelector(":scope > .pg-notes")?.remove();
  if (marks.length)
    root!.append(
      footnoteList(
        marks.map((m) => m.dataset.footnote!),
        1,
      ),
    );
  root?.classList.toggle("has-footnotes", !!marks.length);
}

/** One mark's look on a span of a document block. Called by: renderRichText(). */
function applyMark(span: HTMLSpanElement, flag: string) {
  const [name, value] = flag.split(":");
  if (value === undefined) span.classList.add(`m-${name}`);
  // Colors are the author's; in the dark theme they are lightened to stay readable.
  else if (name === "k")
    span.style.color = `light-dark(${value}, color-mix(in srgb, ${value} 60%, white))`;
  else if (name === "h")
    span.style.backgroundColor = `color-mix(in srgb, ${value} 55%, transparent)`;
  else if (name === "z") span.style.fontSize = `${Number(value)}px`;
  else if (name === "f")
    span.style.fontFamily =
      value === "mono" ? "RUDRMMono, monospace" : "RUDRMSerif, serif";
}

/** The families loaded for this lease, besides the sans every page has. */
const families = new Map<string, Promise<void>>();
/**
 * Loads a document's serif or mono session font once per lease. A failure leaves that text in a
 * fallback font, where its scrambled characters show as boxes.
 * Called by: renderRichText().
 */
function loadFamily(family: string): Promise<void> {
  const key = `${leaseId}/${family}`;
  let loading = families.get(key);
  if (!loading) {
    families.set(
      key,
      (loading = (async () => {
        const res = await fetch(
          `/api/lease/${leaseId}/font?family=${encodeURIComponent(family)}`,
        );
        if (!res.ok) throw new Error(`font fetch failed: ${res.status}`);
        const face = new FontFace(
          family === "mono" ? "RUDRMMono" : "RUDRMSerif",
          `url(data:font/woff2;base64,${(await res.json()).fontWoff2Base64})`,
        );
        document.fonts.add(await face.load());
      })().catch((e) => {
        families.delete(key);
        console.warn("[rudrm]", e);
      })),
    );
  }
  return loading;
}

/**
 * Puts the cells of each table into a grid. A snippet-share holder has only some of them: the
 * others' places stay empty.
 * Called by: renderAll(), after a document's segments are drawn.
 */
function buildTables(blocks: DocBlock[]) {
  let table: HTMLElement | null = null;
  let number = 0;
  const cells = new Map<string, HTMLElement>();
  const widths: number[] = [];
  for (const b of blocks) {
    if (!b.cell) {
      table = null;
      continue;
    }
    const [n, row, col, cs, rs, head, width] = b.cell;
    if (!table || n !== number) {
      table = document.createElement("div");
      table.className = "table";
      number = n;
      cells.clear();
      widths.length = 0;
      b.el!.before(table);
    }
    let cell = cells.get(`${row},${col}`);
    if (!cell) {
      cell = document.createElement("div");
      cell.className = head ? "td th" : "td";
      cell.style.gridArea = `${row + 1} / ${col + 1} / span ${rs} / span ${cs}`;
      cells.set(`${row},${col}`, cell);
      table.append(cell);
      for (let i = 0; i < cs; i++) widths[col + i] ||= width / cs;
      table.style.gridTemplateColumns = Array.from(widths, (w) =>
        w ? `minmax(0, ${w}fr)` : "minmax(0, 120fr)",
      ).join(" ");
    }
    cell.append(b.el!);
  }
}

/** Puts the blocks of each column layout side by side, as the editor had them. Called by: renderAll(). */
function buildColumns(blocks: DocBlock[]) {
  let group = 0;
  let columns: HTMLElement[] = [];
  for (const b of blocks) {
    const place = b.segs[0].place;
    if (!place) continue;
    const [n, column, count] = place;
    if (n !== group) {
      group = n;
      const layout = document.createElement("div");
      layout.className = "pg-cols";
      // count is 2 or 3 (server/utils/document.ts); a snippet may leave a column empty
      columns = Array.from({ length: count }, () =>
        layout.appendChild(
          Object.assign(document.createElement("div"), { className: "pg-col" }),
        ),
      );
      b.el!.before(layout);
    }
    columns[column]?.append(b.el!);
  }
}

/**
 * Render one decrypted document segment into its block: rich-text blocks via
 * `renderRichText`; image tiles are drawn at `tileLeft`/`tileTop` on the
 * block's own canvas.
 * Called by: renderAll(), for documents.
 * @param seg segment metadata
 * @param plaintext decrypted segment bytes
 */
async function renderDocSegment(seg: SegmentMeta, plaintext: Uint8Array) {
  const b = docBlocks.find((x) => x.segs.includes(seg));
  if (!b) return;
  if (seg.kind === "rich_text") return renderRichText(b, plaintext);
  const bitmap = await createImageBitmap(
    new Blob([plaintext], { type: "image/png" }),
  );
  b.ctx?.drawImage(bitmap, seg.tileLeft ?? 0, seg.tileTop ?? 0);
  b.el!.hidden = false;
}

// Each render or clear bumps this; a render that sees it change stops, so
// a quick blur/focus/blur can't leave half a page drawn after a clear.
let renderGen = 0;

// What a long item shows first: up to the reader's place, and this many blocks after it.
const FIRST_BLOCKS = 40;
const SEGMENTS_AT_ONCE = 6;

/**
 * One segment's plaintext, from the key holder's cache or the server. A 429 is waited out, as a
 * long item is more requests than the burst allows (server/middleware/rate-limit.ts).
 * Called by: renderAll().
 * @returns the plaintext, or null if a newer render or a clear has overtaken this one
 */
async function segmentPlaintext(
  seg: SegmentMeta,
  fromCache: boolean,
  gen: number,
): Promise<Uint8Array | null> {
  const holder = keys!;
  const kept =
    fromCache && decrypted.has(seg.id) ? await holder.cached(seg.id) : null;
  if (kept) return kept;
  for (;;) {
    if (gen !== renderGen) return null;
    const res = await fetch(
      `/api/segment/${seg.id}?leaseId=${leaseId}${cleanPrint.value ? "&clean=1" : ""}`,
    );
    if (res.status === 429) {
      await new Promise((done) =>
        setTimeout(done, (Number(res.headers.get("retry-after")) || 1) * 1000),
      );
      continue;
    }
    if (!res.ok) throw new Error(`segment fetch failed: ${res.status}`);
    const ciphertext = await res.arrayBuffer();
    if (gen !== renderGen) return null;
    const plaintext = await holder.decrypt(seg.id, new Uint8Array(ciphertext));
    decrypted.add(seg.id);
    return plaintext;
  }
}

/** How many of a document's blocks to show first, never splitting a table or a set of columns. */
function firstBlocks(): number {
  const at = docBlocks.findIndex((b) =>
    b.segs.some((s) => s.segmentIndex === place),
  );
  let cut = Math.min(Math.max(at, 0) + FIRST_BLOCKS, docBlocks.length);
  const together = (a: DocBlock, b: DocBlock) =>
    (!!a.cell && a.cell[0] === b.cell?.[0]) ||
    (!!a.segs[0].place && a.segs[0].place[0] === b.segs[0].place?.[0]);
  while (
    cut < docBlocks.length &&
    together(docBlocks[cut - 1]!, docBlocks[cut]!)
  )
    cut++;
  return cut;
}

/** Tables, columns and pages for blocks that are all drawn. Called by: renderAll(), for documents. */
async function arrange(blocks: DocBlock[], gen: number) {
  buildTables(blocks);
  buildColumns(blocks);
  // without pages, the footnotes come at the end; with them, paginate() places them
  if (!geometry.value) listFootnotes();
  await document.fonts.ready; // the session fonts decide where lines wrap
  if (gen === renderGen) repage();
}

/**
 * Draw every segment: clears the shadow root and canvas, rebuilds the
 * document layout, then renders segments in order, fetching a few at once. A
 * long item is shown (`onShown`, then the reader's place) as soon as it has
 * been drawn that far, and the rest follows. `fromCache` reuses plaintext
 * cached by the key holder (blur-refocus path — no re-fetch). The generation
 * counter aborts the loop if a clear/re-render superseded this pass mid-flight.
 * Called by: onMounted, resume(), and printNow() before and after printing.
 * @param fromCache true = reuse cached plaintext; false = fetch + decrypt
 * @param onShown makes the page visible, on first load
 */
async function renderAll(fromCache: boolean, onShown?: () => Promise<void>) {
  if (!contentMeta.value) return;
  const gen = ++renderGen;
  loadingRest.value = "";
  annotator.value?.detach();
  if (tools) tools.innerHTML = "";
  if (shadow) shadow.innerHTML = "";
  const ctx = canvas.value?.getContext("2d");
  ctx?.clearRect(0, 0, canvas.value!.width, canvas.value!.height);
  const isDoc = contentMeta.value.contentType === "document";
  buildFrame();
  if (isDoc) layoutDocument();
  const render = isDoc ? renderDocSegment : renderSegment;

  // the running header and footer first: the pages of the first part need them
  const ordered = [...contentMeta.value.segments].sort(
    (a, b) =>
      Number(b.kind === "page_text") - Number(a.kind === "page_text") ||
      a.segmentIndex - b.segmentIndex,
  );
  // How much to draw before showing the item: all of it, unless it is long.
  const cut = isDoc ? firstBlocks() : 0;
  let first = ordered.length;
  if (isDoc && cut < docBlocks.length)
    first = ordered.findIndex(
      (s) =>
        s.kind !== "page_text" &&
        (s.blockIndex ?? 0) >= docBlocks[cut]!.segs[0].blockIndex!,
    );
  else if (contentMeta.value.contentType === "text")
    first = Math.min(
      ordered.findIndex((s) => s.segmentIndex === place) + 1 + FIRST_BLOCKS,
      ordered.length,
    );

  // A picture is stored as tiles, one block each (a picture item has no blocks: one picture).
  const tiles = ordered.filter((s) => s.kind === "image_tile");
  const pictures = [...new Set(tiles.map((s) => s.blockIndex))];
  const megabytes =
    tiles.reduce((sum, s) => sum + s.sizeBytes, 0) / (1024 * 1024);
  // The server watermarks tiles one at a time, so many or big ones are worth explaining.
  if (status.value === "loading" && (tiles.length > 20 || megabytes > 5)) {
    const what =
      pictures.length === 1 ? "a large picture" : `${pictures.length} pictures`;
    const each = pictures.length === 1 ? "It is" : "Each is";
    // above the line finish() keeps replacing
    progress.value.splice(
      -1,
      0,
      `This item has ${what} (${Number(megabytes.toFixed(1))} MB). ${each} watermarked for you, so it takes longer to prepare.`,
    );
  }

  const ahead = new Map<number, Promise<Uint8Array | null>>();
  for (const [at, seg] of ordered.entries()) {
    const part =
      seg.kind === "image_tile"
        ? `picture ${pictures.indexOf(seg.blockIndex) + 1} of ${pictures.length}`
        : `part ${at + 1} of ${ordered.length}`;
    if (at === first) {
      if (isDoc) await arrange(docBlocks.slice(0, cut), gen);
      if (gen !== renderGen) return;
      await onShown?.();
      goToPlace();
    }
    if (at >= first)
      loadingRest.value = `Loading the rest of this item… ${part}`;
    else {
      finish(`Requesting content, ${part}…`);
      loaded.value = at / first;
    }
    for (let k = at; k < Math.min(at + SEGMENTS_AT_ONCE, ordered.length); k++) {
      if (ahead.has(k)) continue;
      const fetched = segmentPlaintext(ordered[k]!, fromCache, gen);
      fetched.catch(() => {}); // reported when its turn comes
      ahead.set(k, fetched);
    }
    const plaintext = await ahead.get(at)!;
    if (gen !== renderGen || !plaintext) return;
    if (seg.kind === "page_text")
      pageText = JSON.parse(
        new TextDecoder().decode(plaintext),
      ) as typeof pageText;
    else await render(seg, plaintext);
  }
  if (gen !== renderGen) return;
  if (isDoc)
    await arrange(docBlocks.slice(first < ordered.length ? cut : 0), gen);
  if (gen !== renderGen) return;
  loadingRest.value = "";
  if (first >= ordered.length) {
    await onShown?.();
    goToPlace();
  }
  if (gen !== renderGen) return; // cleared while onShown waited
  if (isDoc && tools) {
    const blocks = docBlocks
      .filter((b) => b.el && !b.el.hidden)
      .map((b) => ({
        el: b.el!,
        text: b.text ?? "",
        style:
          b.el!.dataset.style ??
          (b.segs[0].kind === "image_tile"
            ? "pic"
            : b.el!.tagName.toLowerCase()),
        sung: pageText.sung?.[b.index],
      }));
    scriptTools(tools, blocks, scrambleText, myPart, (part) => (myPart = part));
    for (const b of docBlocks) b.text = undefined; // only needed to build the lists
  }
  attachAnnotations();
}

/** The drawn blocks of a text or document item, with the segment each starts at. */
function placedBlocks(): { index: number; el: HTMLElement }[] {
  if (contentMeta.value?.contentType === "document") {
    return docBlocks
      .filter((b) => b.el && !b.el.hidden)
      .map((b) => ({ index: b.segs[0].segmentIndex, el: b.el! }));
  }
  return [
    ...(textBody?.querySelectorAll<HTMLElement>("p[data-segment-index]") ?? []),
  ].map((el) => ({ index: Number(el.dataset.segmentIndex), el }));
}

/** Scroll to where the reader was. Not while printing, and not for the top of an item. */
function goToPlace() {
  if (printing.value || status.value !== "ready" || place === null) return;
  const blocks = placedBlocks();
  const at = blocks.findIndex((b) => b.index >= place!);
  if (at > 0) blocks[at]!.el.scrollIntoView({ block: "start" });
}

/** Note the block at the top of the window, and save it once scrolling stops. Called by: scrolling. */
function onScroll() {
  clearTimeout(placeTimer);
  placeTimer = setTimeout(savePlace, 1000);
}

// Who has read it (server utils/reading.ts): every few seconds, note which blocks are on screen
// while the page is shown and focused, and send the total now and then. Only for the creator's
// report, and only when the server collects it.
const SAMPLE_SECONDS = 5;
const REPORT_EVERY = 3; // samples
const onScreen = new Map<number, number>();
let samples = 0;
let readingTimer: ReturnType<typeof setInterval> | undefined;

/** Note what is on screen now. Called by: the timer startReading() sets. */
function sampleReading() {
  if (
    status.value !== "ready" ||
    hidden.value ||
    printing.value ||
    document.hidden ||
    !document.hasFocus()
  )
    return;
  const blocks =
    contentMeta.value?.contentType === "image"
      ? [{ index: -1, el: textBody?.querySelector<HTMLElement>(".pic") }]
      : placedBlocks();
  for (const b of blocks) {
    const box = b.el?.getBoundingClientRect();
    if (!box || box.bottom <= pinnedTop.value || box.top >= window.innerHeight)
      continue;
    // A picture item is tiles: those whose part of it shows.
    if (b.index < 0) {
      const scale = box.height / (contentMeta.value!.imageHeight || box.height);
      for (const t of contentMeta.value!.segments) {
        const top = box.top + (t.tileTop ?? 0) * scale;
        if (
          top + (t.tileHeight ?? 0) * scale > pinnedTop.value &&
          top < window.innerHeight
        ) {
          onScreen.set(
            t.segmentIndex,
            (onScreen.get(t.segmentIndex) ?? 0) + SAMPLE_SECONDS,
          );
        }
      }
    } else onScreen.set(b.index, (onScreen.get(b.index) ?? 0) + SAMPLE_SECONDS);
  }
  if (++samples % REPORT_EVERY === 0) reportReading();
}

/** Send what has been noted. A report that fails is dropped: these are only figures. */
function reportReading() {
  if (!onScreen.size) return;
  const seen = [...onScreen].map(([segmentIndex, seconds]) => ({
    segmentIndex,
    seconds,
  }));
  onScreen.clear();
  fetch(`/api/content/${contentId}/reading`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ leaseId, seen }),
    keepalive: true,
  }).catch(() => {});
}

/** Start noting, unless this is the creator or the server collects nothing. */
function startReading() {
  if (!contentMeta.value?.readTracking || contentMeta.value.isCreator) return;
  readingNotice.value = true;
  clearInterval(readingTimer);
  readingTimer = setInterval(sampleReading, SAMPLE_SECONDS * 1000);
}

function savePlace() {
  if (status.value !== "ready" || hidden.value || printing.value) return;
  const top = placedBlocks().find(
    (b) => b.el.getBoundingClientRect().bottom > pinnedTop.value + 8,
  );
  if (!top) return;
  place = top.index;
  if (place === savedPlace) return;
  savedPlace = place;
  fetch(`/api/content/${contentId}/position`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ segmentIndex: place }),
    keepalive: true,
  }).catch(() => {}); // only a convenience: the next scroll tries again
}

/**
 * Put the person's annotations on the page just drawn. A print has them only if they chose so.
 * Called by: renderAll(), and onMounted once the page is shown.
 */
function attachAnnotations() {
  if (!sheet || status.value !== "ready" || hidden.value) return;
  if (!printing.value || printAnnotations)
    annotator.value?.attach(sheet, annotationBlocks(), printing.value);
}

/**
 * Blank the rendered content (shadow root + canvas) and invalidate any
 * in-flight render. Called on blur/hide and when the view ends; keys are
 * wiped separately by `endView`.
 * Called by: pause() and endView().
 */
function clearRendering() {
  renderGen++;
  // Keeps a note being typed, and saves.
  annotator.value?.detach();
  sheet?.destroy();
  sheet = null;
  if (tools) tools.innerHTML = "";
  if (shadow) shadow.innerHTML = "";
  for (const b of docBlocks) b.text = undefined; // no words kept once the page is blank
  const ctx = canvas.value?.getContext("2d");
  ctx?.clearRect(0, 0, canvas.value!.width, canvas.value!.height);
}

// Blur (another window) and a hidden tab both blank the page; focus or the
// tab showing again brings it back, from the key holder's cache.

/**
 * Hide the content because the window lost focus or the tab went hidden.
 * Skipped while already hidden or while a print is running — the print
 * render needs the DOM intact under `window.print()`.
 * Called by: the browser, on blur; onVisibilityChange().
 */
function pause() {
  if (hidden.value || printing.value) return;
  hidden.value = true;
  clearRendering();
}

/**
 * Bring content back on focus/visible. Background tabs throttle timers, so
 * the lease deadline is re-checked before anything is re-rendered from the
 * key holder's cache; an expired lease ends the view instead.
 * Called by: the browser, on focus; onVisibilityChange().
 */
function resume() {
  if (!hidden.value || document.hidden || status.value !== "ready") return;
  hidden.value = false;
  // Background tabs throttle timers: check the lease before showing anything.
  if (Date.now() >= leaseExpiresAt) {
    endView("Your access to this item has expired.", true);
    return;
  }
  renderAll(true).catch((err) => console.error("re-render failed", err));
}

/**
 * `visibilitychange` handler: hidden → pause; visible + focused → resume.
 * Called by: the browser, on visibilitychange.
 */
function onVisibilityChange() {
  if (document.hidden) pause();
  else if (document.hasFocus()) resume();
}

/**
 * Cancel copy/cut/drag/context-menu (deterrence only on Tier D; the scrambled DOM is the second layer).
 * Called by: the browser, on those events anywhere on the page.
 * @param e the event
 */
function blockEvent(e: Event) {
  e.preventDefault();
}

/**
 * Block Ctrl/Cmd+C/S/P/X — the shortcuts that would copy, save, print, or cut the view.
 * Called by: the browser, on keydown.
 * @param e the event
 */
function blockCopyShortcuts(e: KeyboardEvent) {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && ["c", "s", "p", "x"].includes(e.key.toLowerCase())) {
    e.preventDefault();
  }
}

/**
 * The segments covered by the user's selection inside the closed shadow root, or
 * null for "nothing selected" (= clip the whole item). A document's picture (music
 * included) counts when the selection runs over it.
 * ShadowRoot.getSelection() is Chromium-only, which matches the supported
 * browsers (Chrome/Edge); elsewhere this falls back to the whole item.
 * Called by: openShare(), copyTo() and, for text only, the annotator.
 * @param pictures false to leave pictures out
 * @returns segment indexes (inclusive) and offsets in UTF-16 units (0 to 1 for a picture)
 */
function selectedSegmentRange(pictures = true): {
  startIndex: number;
  endIndex: number;
  startOffset: number;
  endOffset: number;
} | null {
  if (!textBody) return null;
  let range = pictures && picked?.startContainer.isConnected ? picked : null;
  if (!range) {
    const sel = (shadow as any)?.getSelection?.() as
      | Selection
      | null
      | undefined;
    if (!sel?.anchorNode || !sel.focusNode || sel.isCollapsed) return null;
    range = document.createRange();
    range.setStart(sel.anchorNode, sel.anchorOffset);
    range.setEnd(sel.focusNode, sel.focusOffset);
    if (range.collapsed) {
      range.setStart(sel.focusNode, sel.focusOffset);
      range.setEnd(sel.anchorNode, sel.anchorOffset);
    } // dragged backwards
  }
  // The scrambled font maps one character to one PUA character, so a DOM offset
  // is the same offset in the plaintext (UTF-16 code units).
  const offsetIn = (el: HTMLElement, node: Node, offset: number) => {
    const r = document.createRange();
    r.setStart(el, 0);
    r.setEnd(node, offset);
    return r.toString().length;
  };
  let found: {
    startIndex: number;
    endIndex: number;
    startOffset: number;
    endOffset: number;
  } | null = null;
  let upToText: typeof found = null; // found, without the pictures after its last text
  for (const el of textBody.querySelectorAll<HTMLElement>(
    "[data-segment-index], [data-picture]",
  )) {
    if (!range.intersectsNode(el)) continue;
    let part;
    if (el.dataset.picture) {
      const at = [...el.childNodes].indexOf(el.querySelector(".pic-body")!);
      if (
        !pictures ||
        range.comparePoint(el, at) !== 0 ||
        range.comparePoint(el, at + 1) !== 0
      )
        continue;
      const [first, last] = el.dataset.picture.split("-").map(Number) as [
        number,
        number,
      ];
      part = {
        startIndex: first,
        endIndex: last,
        startOffset: 0,
        endOffset: 1,
      };
    } else {
      const index = Number(el.dataset.segmentIndex);
      const from = el.contains(range.startContainer)
        ? offsetIn(el, range.startContainer, range.startOffset)
        : 0;
      const to = el.contains(range.endContainer)
        ? offsetIn(el, range.endContainer, range.endOffset)
        : el.textContent!.length;
      // Only touched: a triple-click ends at the start of the next block. A picture in between
      // wasn't chosen either, unless the mouse was on it (picked).
      if (to <= from) {
        if (range !== picked && upToText && el.contains(range.endContainer))
          found = upToText;
        continue;
      }
      part = {
        startIndex: index,
        endIndex: index,
        startOffset: from,
        endOffset: to,
      };
    }
    found = found
      ? { ...found, endIndex: part.endIndex, endOffset: part.endOffset }
      : part;
    if (!el.dataset.picture) upToText = found;
  }
  return found;
}

// Chrome can't hold a selection that starts or ends on a canvas: it moves that end to the
// nearest text. So a drag with an end on a picture, or a click on one, is kept here as well,
// and its pictures are outlined. The browser's own selection still shows the text part.
let picked: Range | null = null;
let dragging: { picture: HTMLElement | null } | null = null;

/** Called by: the handlers below, and the annotator when it uses up the selection. */
function setPicked(range: Range | null) {
  picked = range;
  for (const pic of textBody?.querySelectorAll<HTMLElement>("[data-picture]") ??
    []) {
    pic.classList.toggle("picked", !!range?.intersectsNode(pic));
  }
}

/** Called by: mousedown on the page. The annotation tools prevent the default, and own that drag. */
function startSelecting(e: MouseEvent) {
  const at = shadow?.elementFromPoint(e.clientX, e.clientY);
  if (e.button !== 0 || !at || !textHost.value?.contains(e.target as Node))
    return; // the toolbar keeps the selection
  setPicked(null);
  if (!e.defaultPrevented && !e.shiftKey) dragging = { picture: pictureAt(e) };
}

/** The picture under the mouse, or null. Called by: startSelecting(), selectPictures(). */
function pictureAt(e: MouseEvent): HTMLElement | null {
  const el = shadow?.elementFromPoint(e.clientX, e.clientY);
  return el?.matches(".pic-body")
    ? el.closest<HTMLElement>("[data-picture]")
    : null;
}

/** Called by: mousemove and mouseup on the page. Waits until the browser has moved its own selection. */
function selectPictures(e: MouseEvent) {
  const drag = dragging;
  if (e.type === "mouseup") dragging = null;
  if (!drag) return;
  const over = pictureAt(e);
  setTimeout(() => {
    if (!drag.picture && !over) return setPicked(null);
    const sel = (shadow as any)?.getSelection?.() as
      | Selection
      | null
      | undefined;
    const from = drag.picture ?? sel?.anchorNode;
    const to = over ?? sel?.focusNode ?? drag.picture;
    if (!from?.isConnected || !to?.isConnected) return;
    const range = document.createRange();
    const backwards = !!(
      from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_PRECEDING
    );
    const [first, last] = backwards ? [to, from] : [from, to];
    if (first === drag.picture || first === over) range.setStartBefore(first);
    else
      range.setStart(first, backwards ? sel!.focusOffset : sel!.anchorOffset);
    if (last === drag.picture || last === over) range.setEndAfter(last);
    else range.setEnd(last, backwards ? sel!.anchorOffset : sel!.focusOffset);
    setPicked(range);
  });
}

/** Selecting with the keyboard replaces picked pictures. Called by: keydown on the page. */
function onSelectionKey(e: KeyboardEvent) {
  if (
    (e.shiftKey && /^(Arrow|Home|End|Page)/.test(e.key)) ||
    ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a")
  )
    setPicked(null);
}

/**
 * What goes into the email: no content, only the title, a link and the marker.
 * Called by: copyTo(), for Outlook.
 * @param title the item's title
 * @param origin this server's origin, for the link
 * @param ref the reference from `POST /api/clip`; the Outlook add-in looks for the marker holding it
 */
function emailPlaceholder(title: string, origin: string, ref: string): string {
  return [
    `[Protected content: requires the RUDRM Outlook add-in] ${title}`,
    `Open this message in classic Outlook and choose RUDRM > Show protected content, or view it at ${origin}/viewer/${contentId}`,
    `[RUDRM:${ref}]`,
  ].join("\n");
}

/**
 * plan.md §6 "Clip to Word / PowerPoint" step 1: request a clip grant for
 * Office (`POST /api/clip`). The selection range (if any) comes from
 * `selectedSegmentRange()`. Nothing is decrypted or posted to Office from this
 * page.
 *
 * Word and PowerPoint: the signed grant, good once and for 10 minutes, shows up
 * in the add-in's "Authorized clips" pane, which redeems it through rudrm-agent
 * with the person's cert + device signature; the agent trims the snippet before
 * it reaches Office. Outlook: a reference is put on the
 * clipboard, to paste into an email.
 * Called by: Vue, from the Copy to menu.
 * @param targetApp which add-in the grant is for
 */
async function copyTo(targetApp: "word" | "ppt" | "outlook") {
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
    const what = range ? "the selected text" : "the whole item";
    if (targetApp === "outlook") {
      // The email carries only this reference; each reader is checked when they open it.
      await navigator.clipboard.writeText(
        emailPlaceholder(contentMeta.value!.title, location.origin, body.ref),
      );
      clipMessage.value = `Copied a protected reference to ${what}. Paste it into your email.`;
      return;
    }
    const app = targetApp === "word" ? "Word" : "PowerPoint";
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

/**
 * A lease for every segment, keys handed to the key holder under a fresh ML-KEM key.
 * Called by: onMounted, renewLease(), and loadAnnotations() when the layer is newer than the lease.
 * @param previousLeaseId the lease this one follows
 * @returns the server's answer
 * @throws Error with .status when the server, or the agent for it, refuses
 */
async function requestLease(previousLeaseId?: string) {
  const holder = keys!;
  // For Tier E, `request` carries the licensed device's proof over the key the
  // lease is wrapped to. The attestation token is for the license only.
  const segmentIds = [...segmentById.keys()];
  const request = await holder.leaseRequest(
    licenseId,
    segmentIds,
    previousLeaseId,
  );
  const res = await fetch("/api/lease", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      licenseId,
      segmentIds,
      previousLeaseId,
      ...request,
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(
      new Error(body.statusMessage ?? `lease request failed: ${res.status}`),
      { status: res.status },
    );
  }
  const lease = await res.json();
  await holder.acceptLease(lease);
  leaseId = lease.leaseId;
  layerId = lease.annotations?.layerId;
  leaseExpiresAt = new Date(lease.expiresAt).getTime();
  scheduleLeaseTimers();
  return lease;
}

/**
 * (Re)arm the renewal timer at 80% of the remaining lease life and the expiry timer at the deadline.
 * Called by: requestLease().
 */
function scheduleLeaseTimers() {
  clearTimeout(renewTimer);
  clearTimeout(expiryTimer);
  const left = leaseExpiresAt - Date.now();
  renewTimer = setTimeout(renewLease, Math.max(1000, left * 0.8));
  expiryTimer = setTimeout(
    () => endView("Your access to this item has expired.", true),
    Math.max(0, left),
  );
}

/**
 * Renew the lease by re-requesting it with `previousLeaseId` (chains the
 * renewal count server-side). A 4xx means the server refused — access is
 * over, so end the view. A network/other failure is not a refusal: retry in
 * 5 s and let the expiry timer end the view if the lease truly runs out.
 * Called by: its timer.
 */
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

/**
 * Subscribe to `/api/events` (SSE) for pushes affecting this view: a revoke
 * of *this* license ends the view immediately (instead of waiting for the
 * next renewal to notice), and print-decided updates the print menu/toast.
 * Subscribed before the first lease so a revoke can't slip in between.
 * Called by: onMounted.
 */
function subscribeToRevocations() {
  const revoked = onDrmEvent("revoke", (e) => {
    const data = JSON.parse((e as MessageEvent).data);
    if (data.licenseId === licenseId)
      endView("The sender revoked your access to this item.");
  });
  const decided = onDrmEvent("print-decided", (e) => {
    const data = JSON.parse((e as MessageEvent).data);
    if (data.contentId !== contentId) return;
    const what = data.clean ? "Print without visible watermark" : "Print";
    printMessage.value =
      data.status === "approved"
        ? `${what} approved. Press the button to print once.`
        : `${what} was declined by the owner.`;
    toast.add({
      severity: data.status === "approved" ? "success" : "warn",
      summary:
        data.status === "approved" ? `${what} approved` : `${what} declined`,
      life: 8000,
    });
    loadPrintReqs();
  });
  unlisten = [revoked, decided];
}

/** Called by: endView() and onUnmounted. */
function stopListening() {
  for (const stop of unlisten) stop();
  unlisten = [];
}

/** Reopen the item from the ended page: a fresh load requests a new license and lease. Called by: Vue, the ended page's button. */
function reopenItem() {
  location.reload();
}

/**
 * Blank the page, drop every key and plaintext, and stop. Final.
 * Called by: resume() and the expiry timer, renewLease(), and the revoke event.
 * @param reason what to tell the person
 * @param leaseExpired true when the lease itself ran out (the page can be reopened for a new one)
 */
function endView(reason: string, leaseExpired = false) {
  if (status.value === "ended") return;
  status.value = "ended";
  endedReason.value = reason;
  endedExpired.value = leaseExpired;
  // Their last changes go out now; the server takes them for two minutes more.
  annotator.value?.finish().then(
    (until) => {
      if (until)
        endedAnnotations.value = `Your annotations are kept until ${fmtDate(until)}, in case you get access again.`;
    },
    () => {
      endedAnnotations.value =
        "Your last changes to your annotations couldn't be saved.";
    },
  );
  annotator.value = null;
  myPart = []; // a character's name is content too
  pageText = { header: "", footer: "" };
  clearRendering();
  clearTimeout(renewTimer);
  clearTimeout(expiryTimer);
  stopListening();
  removeListeners();
  // First out of reach, so that a render still under way can't use it again.
  const holder = keys;
  keys = null;
  holder?.wipe();
}

/**
 * Detach every document/window listener installed after a successful load.
 * Called by: endView() and onUnmounted.
 */
function removeListeners() {
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.removeEventListener("blur", pause);
  window.removeEventListener("focus", resume);
  window.removeEventListener("scroll", onScroll, { capture: true });
  clearTimeout(placeTimer);
  clearInterval(readingTimer);
  reportReading(); // the last few seconds; refused if the lease is already over
  document.removeEventListener("copy", blockEvent);
  document.removeEventListener("cut", blockEvent);
  document.removeEventListener("dragstart", blockEvent);
  document.removeEventListener("mousedown", startSelecting);
  document.removeEventListener("mousemove", selectPictures);
  document.removeEventListener("mouseup", selectPictures);
  document.removeEventListener("keydown", onSelectionKey);
  document.removeEventListener("contextmenu", blockEvent);
  document.removeEventListener("keydown", blockCopyShortcuts);
}

onMounted(async () => {
  // Everything here runs client-side only: SSR has no client certificate, so
  // every fetch below would 401 during setup. `protectedViewer` is likewise
  // only known in the browser (WebView2 host bridge), set after mount so
  // server and client hydrate the same markup first.
  protectedViewer.value = inProtectedViewer();
  await nextTick(); // the toolbar has moved to where it stays
  watchPinnedHeight();
  try {
    begin("Requesting item details…");
    if (textHost.value)
      shadow = textHost.value.attachShadow({ mode: "closed" });
    if (toolsHost.value)
      tools = toolsHost.value.attachShadow({ mode: "closed" });
    const me = await fetch("/api/session")
      .then((r) => r.json())
      .catch(() => ({}));
    userEmail = me?.email;
    userNumber = /^[1-9][0-9]{6}$/.test(me?.userNumber ?? "")
      ? me.userNumber
      : "";

    const metaRes = await fetch(`/api/content/${contentId}`);
    if (!metaRes.ok) throw new Error(`content fetch failed: ${metaRes.status}`);
    const meta: ContentMeta = await metaRes.json();
    contentMeta.value = meta;
    place = savedPlace = (meta as ContentMeta & { position: number | null })
      .position;
    finish("Item details received");
    // Tier E only inside the protected viewer, once rudrm-agent attests. In a
    // browser, an item allowing E can be opened there through the extension;
    // an E-only item isn't shown in the browser at all. plan.md §6: without a
    // managed device it gets a "requires managed device" page, not a bare 403.
    // (Inside the protected viewer the bridge is `window.chrome.webview`:
    // `hostInfo()` reports e.g. capture exclusion, and `attestDevice()` asks
    // the agent — which holds the device key in its service — for a token.
    // In a browser tab the extension is only *pinged* (`extensionPresent()`):
    // a token in a tab would be Tier E without capture protection (T-20).)
    const tiers = meta.yourAllowedTiers ?? ["D"];
    let attestation: string | undefined;
    if (protectedViewer.value) {
      captureState.value = (await hostInfo()).capture;
      if (tiers.includes("E")) {
        try {
          begin("Checking this device…");
          attestation = await attestDevice();
          finish("Device confirmed");
          viewTier.value = "E";
        } catch (err) {
          finish("This device was not confirmed");
          tierEReason.value = `${(err as Error).message[0].toUpperCase()}${(err as Error).message.slice(1)}.`;
          // Tier D is still allowed: say why Tier E isn't, on the Tier D page itself.
          if (tiers.includes("D")) deviceNotice.value = tierEReason.value;
        }
      }
    } else if (tiers.includes("E")) {
      if (await extensionPresent()) {
        // The extension answered: ask the agent whether this PC can do Tier E at all
        // before opening its window. Pending/rejected enrollment (or no TPM) falls back
        // to Tier D in this tab instead of a protected-viewer dead end.
        const ds = await deviceStatusViaExtension();
        if (ds && !ds.ready) {
          tierEReason.value = ds.status;
          if (tiers.includes("D")) {
            deviceNotice.value = ds.status;
          } else {
            status.value = "managed-only";
            return;
          }
        } else {
          canOpenProtected.value = true;
          // Tier E is preferred: open the protected viewer straight away, without showing Tier D
          // first. Only if it can't open does an E-or-D item fall back to Tier D (the message says why).
          if ((await openProtected(false)) || !tiers.includes("D")) {
            status.value = "elsewhere";
            return;
          }
        }
      } else {
        console.info(
          "[rudrm] the RUDRM extension didn't answer; offering the rudrm:// link",
        );
        // Extension didn't answer: the page can't tell whether the agent's rudrm:// handler is
        // installed, so it offers the link; the person clicks it (the browser asks first).
        protectedLink.value = protectedViewerLink(contentId);
        noExtensionNotice.value = tiers.includes("D");
        if (!tiers.includes("D")) {
          status.value = "elsewhere";
          protectedMessage.value =
            "If nothing opens, the protected viewer couldn't start on this PC — the RUDRM agent (the Tier E option of the installer) may be missing, or this device isn't enrolled for Tier E. Ask your IT administrator to check the agent and device enrollment on this PC.";
          return;
        }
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

    begin("Requesting the license…");
    const licenseRes = await fetch("/api/license", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentId, tier: viewTier.value, attestation }),
    });
    if (!licenseRes.ok) {
      const body = await licenseRes.json().catch(() => ({}));
      throw new Error(
        `license request failed: ${licenseRes.status} ${body.statusMessage ?? ""}`.trim(),
      );
    }
    const license = await licenseRes.json();
    licenseId = license.licenseId;
    viewCode = license.viewCode;
    finish("License received");

    // Subscribed before the lease, so a revoke can't slip in between.
    subscribeToRevocations();
    loadPrintReqs();

    // Tier E keys never enter the page: rudrm-agent holds them. The holder
    // abstraction is the only difference between tiers from here on — lease
    // requests, decryption, caching and wiping all go through it (Worker for
    // Tier D, host-bridge messages for Tier E).
    keys =
      viewTier.value === "E"
        ? agentKeyHolder()
        : workerKeyHolder(
            new Worker(
              new URL("../../workers/decrypt-worker.ts", import.meta.url),
              { type: "module" },
            ),
          );
    keyHolderKind.value = keys.kind;
    begin("Requesting the content keys…");
    await requestLease();
    finish("Content keys received");

    begin("Loading the font…");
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
    finish("Font loaded");

    watermarkLabel.value = `Tier ${viewTier.value}${userNumber ? ` · user no. ${userNumber}` : ""}`;

    begin("Loading your annotations…");
    await loadAnnotations();
    finish("Annotations loaded");
    begin("Requesting content…");
    // A long item is shown before it has all loaded, and must be protected from then on.
    await renderAll(false, async () => {
      if (status.value !== "loading") return;
      status.value = "ready";
      await nextTick();
      document.addEventListener("visibilitychange", onVisibilityChange);
      window.addEventListener("blur", pause);
      window.addEventListener("focus", resume);
      window.addEventListener("scroll", onScroll, {
        capture: true,
        passive: true,
      });
      document.addEventListener("copy", blockEvent);
      document.addEventListener("cut", blockEvent);
      document.addEventListener("dragstart", blockEvent);
      document.addEventListener("mousedown", startSelecting);
      document.addEventListener("mousemove", selectPictures);
      document.addEventListener("mouseup", selectPictures);
      document.addEventListener("keydown", onSelectionKey);
      document.addEventListener("contextmenu", blockEvent);
      document.addEventListener("keydown", blockCopyShortcuts);
      startReading();
    });
    if (status.value === "ended") return; // revoked while loading
    attachAnnotations(); // only now is there a layout to measure
  } catch (err) {
    status.value = "error";
    const last = progress.value.at(-1)?.replace(/…$/, "");
    errorMessage.value = `${(err as Error).message}${last ? ` (while ${last[0]!.toLowerCase()}${last.slice(1)})` : ""}`;
  }
});

onUnmounted(() => {
  annotator.value?.finish().catch(() => {});
  toolbarSize?.disconnect();
  keys?.wipe();
  stopListening();
  clearTimeout(renewTimer);
  clearTimeout(expiryTimer);
  removeListeners();
});
</script>

<template>
  <div
    class="viewer-root"
    :data-tier="viewTier"
    :data-capture="captureState"
    :data-key-holder="keyHolderKind"
    :data-printing="printing || undefined"
    :style="{ '--pinned-top': `${pinnedTop}px` }"
  >
    <div
      v-if="status === 'loading' || status === 'error'"
      class="splash"
      role="status"
    >
      <div class="splash-card" :class="{ failed: status === 'error' }">
        <BrandLogo class="splash-logo" />
        <h1>
          {{
            status === "loading"
              ? "Preparing your protected view"
              : "This item couldn't be opened"
          }}
        </h1>
        <p v-if="contentMeta" class="splash-title">{{ contentMeta.title }}</p>
        <progress
          v-if="status === 'loading'"
          :value="loaded"
          max="1"
          aria-label="Loading"
        ></progress>
        <p v-else class="splash-error">Error: {{ errorMessage }}</p>
        <ol aria-label="Loading steps">
          <li v-for="(line, i) in progress" :key="i">{{ line }}</li>
        </ol>
      </div>
    </div>
    <div v-else-if="status === 'ended'" class="managed-only" role="alert">
      <h1 v-if="endedExpired">The lease for this content has expired</h1>
      <h1 v-else>This item is closed</h1>
      <p>{{ endedReason }}</p>
      <p v-if="endedExpired">
        Press here to request a new one or reopen this item:
        <button type="button" @click="reopenItem">Reopen this item</button>
      </p>
      <p v-else>
        Nothing from it is left on this page. Ask the sender if you need it
        again.
      </p>
      <p v-if="endedAnnotations">{{ endedAnnotations }}</p>
    </div>
    <div v-else-if="status === 'elsewhere'" class="managed-only" role="status">
      <h1>This item opens in the protected viewer</h1>
      <p>
        It's allowed only on a managed device, in the RUDRM protected viewer,
        where screenshots and recording are blocked. It isn't shown in the
        browser.
      </p>
      <p>{{ protectedMessage }}</p>
      <a
        v-if="protectedLink"
        :href="protectedLink"
        class="protected-link"
        @click.prevent="openProtected()"
        >Open protected viewer</a
      >
      <button v-else @click="openProtected()">Open protected viewer</button>
    </div>
    <div
      v-else-if="status === 'managed-only'"
      class="managed-only"
      role="alert"
    >
      <h1>This item needs a managed device</h1>
      <p>
        The person who sent it allows it only on a managed Windows device with
        the RUDRM agent, where screenshots and recording are blocked. It can't
        be opened in an ordinary browser.
      </p>
      <p v-if="tierEReason">{{ tierEReason }}</p>
    </div>
    <!-- Inside the protected viewer this moves into the layout's top bar
         (no console links there); in a browser it stays its own row. -->
    <Teleport to="#viewer-toolbar-slot" :disabled="!protectedViewer">
      <div
        v-show="status === 'ready'"
        ref="toolbar"
        class="viewer-toolbar"
        :class="{ 'in-appbar': protectedViewer }"
        role="toolbar"
        aria-label="Viewer actions"
      >
        <button
          :disabled="
            (!canClip.word && !canClip.ppt && !canClip.outlook) || clipBusy
          "
          aria-haspopup="menu"
          title="Clip the selection (or the whole item) into Office"
          @click="copyMenu.toggle($event)"
        >
          Copy to…
        </button>
        <Menu ref="copyMenu" popup :model="copyItems" />
        <template v-if="canShare.part || canShare.whole">
          <button
            aria-haspopup="menu"
            title="Share this item with other people"
            @click="shareMenu.toggle($event)"
          >
            Share with…
          </button>
          <Menu ref="shareMenu" popup :model="shareItems" />
        </template>
        <template v-if="canAskPrint">
          <button
            aria-haspopup="menu"
            :disabled="printing || !!loadingRest"
            title="Ask the owner for permission to print once"
            @click="printMenu.toggle($event)"
          >
            Print…
          </button>
          <Menu ref="printMenu" popup :model="printItems" />
        </template>
        <button
          v-if="
            annotator && (!annotator.state.readOnly || annotator.state.count)
          "
          :aria-pressed="annotator.state.open"
          :disabled="!annotator.state.attached"
          title="Highlight, draw and write notes that only you can see"
          @mousedown.prevent
          @click="annotator.toggleOpen()"
        >
          Annotate
        </button>
        <a
          v-if="protectedLink"
          :href="protectedLink"
          class="protected-link"
          @click.prevent="openProtected()"
          title="Tier E: the agent's own window, hidden from screen capture"
          >Open in protected viewer</a
        >
        <button
          v-else-if="
            !protectedViewer && contentMeta?.yourAllowedTiers?.includes('E')
          "
          :disabled="!canOpenProtected"
          @click="openProtected()"
          :title="
            canOpenProtected
              ? 'Tier E: the agent\'s own window, hidden from screen capture'
              : deviceNotice || 'Tier E is not available on this PC'
          "
        >
          Open in protected viewer
        </button>
      </div>
    </Teleport>
    <!-- Action feedback on its own line below the toolbar, left-aligned, so a
         message appearing never shifts the buttons. The Tier E capture badge
         sits at the right of the same line. -->
    <div
      v-show="status === 'ready'"
      class="viewer-statusline"
      role="status"
      aria-live="polite"
    >
      <span v-if="clipMessage" class="clip-message">{{ clipMessage }}</span>
      <span v-if="shareMessage" class="clip-message">{{ shareMessage }}</span>
      <span v-if="printMessage" class="clip-message">{{ printMessage }}</span>
      <span v-if="annotationMessage" class="clip-message">{{
        annotationMessage
      }}</span>
      <span v-if="protectedMessage" class="clip-message">{{
        protectedMessage
      }}</span>
      <span v-if="viewTier === 'E'" class="tier-badge" :title="captureState">
        Protected viewer{{
          captureState === "protected"
            ? ", capture blocked"
            : `, ${captureState}`
        }}
      </span>
    </div>
    <!-- Notes can quote the item, so the list is drawn in a closed shadow root too. -->
    <div
      v-show="status === 'ready' && annotator?.state.listed"
      ref="annotationList"
      class="annotation-list"
      role="region"
      aria-label="Your annotations"
    ></div>
    <Accordion
      v-if="status === 'ready' && contentMeta?.metadata?.length"
      class="viewer-meta"
    >
      <AccordionPanel value="metadata">
        <AccordionHeader>Metadata</AccordionHeader>
        <AccordionContent>
          <dl class="meta-list">
            <template v-for="(m, i) in contentMeta.metadata" :key="i"
              ><dt>{{ m.tag }}</dt>
              <dd>{{ m.value }}</dd></template
            >
          </dl>
        </AccordionContent>
      </AccordionPanel>
    </Accordion>
    <!-- v-show, not v-else: the shadow root is attached to textHost in
         onMounted, while status is still "loading" - with v-else the ref
         was null then and text never rendered. -->
    <div
      v-if="status === 'ready' && noExtensionNotice"
      class="extension-notice"
      role="status"
    >
      <Message severity="info"
        >The RUDRM browser extension didn't answer on this PC, so this is shown
        in the browser as Tier D (watermarked, copy blocked, but screenshots are
        not blocked). Tier E opens in a separate protected viewer window that
        hides it from screen capture — use "Open in protected viewer" (or the
        rudrm:// link) to try. Tier E also needs a device enrolled with a TPM:
        without the extension, the agent, or an approved device, Tier D is the
        most this PC can show. Ask your IT administrator to check the extension
        and device enrollment on this PC.</Message
      >
    </div>
    <div
      v-if="status === 'ready' && deviceNotice"
      class="extension-notice"
      role="status"
    >
      <Message severity="warn"
        >This PC isn't approved for Tier E. {{ deviceNotice }} This item is
        shown as Tier D (watermarked, copy blocked, but screenshots are not
        blocked). Tier E needs a device enrolled with a TPM; an administrator
        approves this PC in Admin → Devices using the code shown for this PC
        (the agent tray menu shows it too).
        <button
          v-if="protectedViewer && contentMeta?.yourAllowedTiers?.includes('D')"
          type="button"
          class="open-browser-btn"
          @click="openInBrowser"
        >
          Open in browser (Tier D)
        </button></Message
      >
    </div>
    <AnnotationToolbar
      v-if="status === 'ready' && annotator?.state.open"
      :annotator="annotator"
      @delete-all="
        deleteAllError = '';
        deleteAllOpen = true;
      "
    />

    <div
      v-show="status === 'ready' && !hidden"
      ref="toolsHost"
      class="script-tools"
    ></div>
    <p
      v-if="status === 'ready' && loadingRest"
      class="loading-rest"
      role="status"
    >
      {{ loadingRest }}
    </p>
    <div v-show="status === 'ready'" class="viewer-surface">
      <!-- The canvas is only shown for a picture item, through the sheet's slot. -->
      <div ref="textHost"><canvas ref="canvas"></canvas></div>
      <div v-if="hidden" class="hidden-notice">
        Paused while this window isn't in front. Click it to show the content
        again.
      </div>
      <p v-if="readingNotice" class="reading-notice">
        The sender can see when you open this and which parts you have on
        screen.
      </p>
      <div v-if="!cleanPrint" class="watermark-overlay">
        {{ watermarkLabel }}
      </div>
    </div>
    <Dialog
      v-model:visible="printAskOpen"
      modal
      :header="
        printAskClean
          ? 'Request print without visible watermark'
          : 'Request print'
      "
      :style="{ width: '32rem' }"
    >
      <p>
        The owner decides.
        {{
          printAskClean
            ? "If approved you can print once, and the printout shows no watermark. The print still carries a hidden mark that identifies who printed it."
            : "If approved you can print once; the printout keeps your watermark."
        }}
      </p>
      <div class="share-field">
        <label for="print-why">Why do you need to print it?</label>
        <Textarea
          id="print-why"
          v-model="printJustification"
          rows="4"
          auto-resize
          maxlength="500"
          class="share-input"
        />
      </div>
      <p v-if="printError" role="alert">{{ printError }}</p>
      <template #footer>
        <Button
          label="Cancel"
          severity="secondary"
          text
          @click="printAskOpen = false"
        />
        <Button
          label="Send request"
          :disabled="!printJustification.trim()"
          :loading="printBusy"
          @click="sendPrintAsk"
        />
      </template>
    </Dialog>
    <Dialog
      v-model:visible="printChoiceOpen"
      modal
      header="Print"
      :style="{ width: '28rem' }"
      @after-hide="printAfterChoice"
    >
      <div class="print-choice">
        <Checkbox v-model="printChoiceWith" input-id="print-with" binary />
        <label for="print-with">Include my annotations</label>
      </div>
      <p>Your approval is used up by this print, whichever you choose.</p>
      <template #footer>
        <Button
          label="Cancel"
          severity="secondary"
          text
          @click="printChoiceOpen = false"
        />
        <Button
          label="Print"
          @click="
            printChosen = true;
            printChoiceOpen = false;
          "
        />
      </template>
    </Dialog>
    <Dialog
      v-model:visible="deleteAllOpen"
      modal
      header="Delete all your annotations?"
      :style="{ width: '28rem' }"
    >
      <p>
        Everything you added to this item is deleted for good. This can't be
        undone.
      </p>
      <p v-if="deleteAllError" role="alert">{{ deleteAllError }}</p>
      <template #footer>
        <Button
          label="Cancel"
          severity="secondary"
          text
          @click="deleteAllOpen = false"
        />
        <Button
          label="Delete all"
          severity="danger"
          :loading="deleteAllBusy"
          @click="deleteAllAnnotations"
        />
      </template>
    </Dialog>
    <Dialog
      :visible="!!protectedError"
      modal
      header="Protected viewer"
      :style="{ width: '28rem' }"
      @update:visible="protectedError = ''"
    >
      <p role="alert">{{ protectedError }}</p>
      <template #footer>
        <Button label="OK" @click="protectedError = ''" />
      </template>
    </Dialog>
    <Dialog
      v-model:visible="shareOpen"
      modal
      header="Share"
      :style="{ width: '32rem' }"
    >
      <p>
        You are sharing {{ shareWhat }}. They find it under "Shared with me", on
        the same kind of device as you are using now ({{
          viewTier === "E" ? "protected viewer" : "browser"
        }}).
      </p>
      <div class="share-field">
        <label id="share-to-label">Share with</label>
        <MultiSelect
          v-model="shareTo"
          aria-labelledby="share-to-label"
          :options="sharePeople"
          option-label="displayName"
          filter
          :filter-fields="['displayName', 'email']"
          placeholder="Choose one or more people"
          display="chip"
          class="share-input"
        />
      </div>
      <div class="share-field">
        <label for="share-note">Note</label>
        <Textarea
          id="share-note"
          v-model="shareNote"
          rows="3"
          auto-resize
          maxlength="500"
          class="share-input"
          placeholder="Why you're sharing it, shown next to it in their list"
        />
      </div>
      <p v-if="shareError" role="alert">{{ shareError }}</p>
      <template #footer>
        <Button
          label="Cancel"
          severity="secondary"
          text
          @click="shareOpen = false"
        />
        <Button
          label="Share"
          :disabled="!shareTo.length"
          :loading="shareBusy"
          @click="sendShare"
        />
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
/* A slotted canvas would otherwise add the gap below an inline element. */
.script-tools {
  position: fixed;
  left: 1rem;
  bottom: 1rem;
  z-index: 5;
  display: flex;
  gap: 0.5rem;
  align-items: flex-end;
  font-size: 0.9rem;
}
@media print {
  .script-tools {
    display: none;
  }
}
/* The waiting page: over the whole window until the item is up, or left there if it can't be. */
.splash {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: safe center;
  overflow: auto;
  padding: 1.5rem;
  background: var(--pq-ground);
  color: var(--pq-ink);
  font-family: var(--pq-sans);
}
.splash-card {
  box-sizing: border-box;
  width: min(30rem, 100%);
  padding: 2rem;
  text-align: center;
  background: var(--pq-paper);
  border: 1px solid var(--pq-line);
  border-top: 6px solid var(--pq-brand);
  border-radius: 10px;
}
.splash-card.failed {
  border-top-color: var(--pq-danger);
}
.splash-logo {
  height: 4rem;
}
.splash h1 {
  margin: 1rem 0 0;
  font: 600 1.25rem/1.3 var(--pq-display);
}
.splash-title {
  margin: 0.4rem 0 0;
  color: var(--pq-steel);
  overflow-wrap: anywhere;
}
.splash progress {
  width: 100%;
  height: 6px;
  margin: 1.5rem 0 0.5rem;
  accent-color: var(--pq-brand);
}
.splash-error {
  color: var(--pq-danger);
  overflow-wrap: anywhere;
}
.splash ol {
  margin: 1rem 0 0;
  padding: 0;
  list-style: none;
  text-align: left;
  font-size: 0.85rem;
  color: var(--pq-steel);
}
.splash li {
  padding: 0.15rem 0 0.15rem 1.5rem;
  text-indent: -1.5rem;
}
.splash li::before {
  content: "✓";
  display: inline-block;
  width: 1.5rem;
  text-indent: 0;
  color: var(--pq-live);
}
/* The last line is the step under way, or the one that failed. */
.splash li:last-child {
  color: var(--pq-ink);
}
.splash li:last-child::before {
  content: "›";
  color: inherit;
}
.splash-card.failed li:last-child::before {
  content: "✕";
  color: var(--pq-danger);
}
.loading-rest {
  position: fixed;
  right: 1rem;
  bottom: 1rem;
  z-index: 5;
  margin: 0;
  padding: 0.35rem 0.75rem;
  border-radius: 4px;
  background: #1f2430;
  color: #fff;
  font-size: 0.9rem;
}
.viewer-surface canvas {
  display: block;
}

/* Beside the content while it is open. */
.annotation-list {
  position: fixed;
  right: 1.5rem;
  bottom: 1.5rem;
  z-index: 6;
  width: 18rem;
  max-height: 50vh;
  overflow: auto;
  background: var(--pq-paper);
  border: 1px solid var(--pq-line);
  border-radius: 6px;
  font: 0.9rem/1.4 var(--pq-sans);
}
.print-choice {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.viewer-toolbar button[aria-pressed="true"] {
  background: transparent;
  color: var(--pq-bar-ink);
}

.managed-only {
  max-width: 36rem;
  margin: 4rem auto;
  font-family: system-ui, sans-serif;
}

.viewer-root {
  padding: 0 0 3rem;
  background: var(--pq-paper);
  color: var(--pq-ink);
  min-height: 100vh;
  box-sizing: border-box;
}

.viewer-surface {
  position: relative;
  padding: 1rem 1.5rem 0;
  user-select: text;
}

/* In a browser (Tier D) a frame wraps the content, so the protected area is
   obvious and shows in any screenshot: yellow in light mode, black in dark
   (console.css --pq-viewer-frame). The margin keeps the strip separate from
   the toolbar, which is yellow/black itself. The protected viewer (Tier E)
   is a capture-excluded window and gets no frame. */
.viewer-root[data-tier="D"] .viewer-surface {
  margin: 0.75rem 1rem 1rem;
  padding-bottom: 1rem;
  border: 4px solid var(--pq-viewer-frame);
}

.reading-notice {
  margin: 0.75rem 0 0;
  font-size: 0.8rem;
  opacity: 0.7;
  text-align: center;
}
@media print {
  .reading-notice {
    display: none;
  }
}
.watermark-overlay {
  position: fixed;
  inset: 0;
  pointer-events: none;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(var(--pq-ink-rgb), 0.15);
  font-size: 1.2rem;
  transform: rotate(-20deg);
}

.viewer-meta {
  font-family: var(--pq-sans);
}
.meta-list {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 0.25rem 1rem;
  margin: 0;
}
.meta-list dt {
  font-weight: 600;
}
.meta-list dd {
  margin: 0;
}
/* Full-width bar in the RUDRM brand (console.css --pq-bar*): yellow with black
   buttons in light mode, black with yellow buttons in dark. */
.viewer-toolbar {
  position: sticky;
  top: 0;
  z-index: 7;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
  padding: 0.6rem 1.5rem;
  background: var(--pq-bar);
  color: var(--pq-bar-ink);
  font-family: var(--pq-sans);
}

/* Teleported into the app bar inside the protected viewer: the bar already
   supplies the background and padding. */
.viewer-toolbar.in-appbar {
  position: static;
  background: transparent;
  padding: 0;
  flex: 1;
  min-width: 0;
}

.viewer-toolbar button,
.viewer-toolbar .protected-link {
  padding: 0.4rem 0.9rem;
  border: 2px solid var(--pq-bar-accent);
  border-radius: 6px;
  background: var(--pq-bar-accent);
  color: var(--pq-bar-accent-ink);
  font: 700 0.9rem/1.2 var(--pq-sans);
  text-decoration: none;
  cursor: pointer;
}

.viewer-toolbar button:hover:not(:disabled),
.viewer-toolbar .protected-link:hover {
  background: transparent;
  color: var(--pq-bar-ink);
}

.viewer-toolbar button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.viewer-toolbar :focus-visible {
  outline: 2px solid var(--pq-bar-ink);
  outline-offset: 2px;
}

.share-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin-top: 1rem;
}

.share-input {
  width: 100%;
}

/* The line below the toolbar: reserved height, so feedback appearing or
   clearing never moves the buttons or the content. */
.viewer-statusline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 1rem;
  /* One 0.9rem/1.5 line plus the 0.3rem padding: the same height with or
     without a message, so nothing below moves when feedback appears. */
  min-height: 1.95rem;
  padding: 0.3rem 1.5rem;
  font-family: var(--pq-sans);
  font-size: 0.9rem;
  color: var(--pq-ink);
  border-bottom: 1px solid var(--pq-line);
}

.viewer-statusline .clip-message {
  color: var(--pq-ink);
}

.tier-badge {
  margin-left: auto;
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--pq-steel);
}

.extension-notice {
  padding: 0.5rem 1.5rem;
  font-size: 0.9rem;
  color: var(--pq-steel);
  border-bottom: 1px solid currentColor;
}

.clip-message {
  font-size: 0.9rem;
  color: var(--pq-steel);
}

.hidden-notice {
  padding: 1rem;
  background: #222;
  color: #fff;
}

@media print {
  /* Nothing prints unless the creator approved it and the person pressed Print. */
  .viewer-root:not([data-printing]) {
    display: none;
  }

  /* The toolbar can be teleported outside .viewer-root (protected viewer). */
  .viewer-toolbar,
  .annotation-list,
  .viewer-root[data-printing] .viewer-statusline,
  .viewer-root[data-printing] .extension-notice {
    display: none;
  }

  /* The frame is screen chrome marking the viewing area, not part of the
     item: it does not print. */
  .viewer-root[data-tier="D"] .viewer-surface {
    border: none;
    margin: 0;
  }
}
</style>
