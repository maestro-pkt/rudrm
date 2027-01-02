/**
 * @module utils/drm-extension
 * Tier E handoff from the viewer page's side (threat model T-19, T-20).
 *
 * Two channels, and only inside the agent's protected viewer does the page
 * ever receive an attestation token or touch lease keys (via key-holder.ts,
 * which routes them to `agentBridge`).
 * Used by pages/viewer/[id].vue, layouts/default.vue and utils/key-holder.ts:
 *
 * 1. Inside the protected viewer — WebView2 bridge to rudrm-agent.
 *    `chrome.webview.postMessage` out, `message` events back, correlated by
 *    a monotonic `id`; a host that never answers resolves to "didn't answer"
 *    (see hostCall below).
 * 2. In Chrome/Edge — window.postMessage to the RUDRM extension's content
 *    script (extension/content-bridge.js). The extension can only ask the
 *    agent (over native messaging) to *open* the protected viewer; it never
 *    relays tokens to a browser page, because the agent cannot hide a browser
 *    window from capture (T-20), so a browser tab gets Tier D at most.
 *
 * Server origin gate: the browser-side content script answers only on the
 * configured RUDRM server's pages (storage.managed origin in the store
 * build, extension/test-server.json in dev). In-page, extensionCall below
 * additionally only accepts replies from this window, this origin,
 * source "rudrm-extension", and the id it sent. Timeouts resolve to a
 * not-installed / no-answer error rather than hanging: extensionPresent()
 * then reports false and the viewer falls back to Tier D (for E-only items
 * it shows "opens in the protected viewer" instead, per viewer/[id].vue).
 */
// Tier E from the viewer page's side (threat model T-19, T-20).
//
// Tier E content is shown only in rudrm-agent's protected viewer: the agent's
// own window, excluded from screen capture, hosting this same page in
// WebView2. There the page talks to the agent through WebView2's bridge
// (window.chrome.webview) and gets its attestation token from it.
//
// In Chrome or Edge, the RUDRM extension can only *open* the protected
// viewer (it asks rudrm-agent over native messaging). It never hands a token
// to a browser page: Windows won't let the agent hide a browser window from
// capture, so a browser tab gets Tier D at most.

/** An answer from the agent or the extension: `ok`, or `error`, plus fields that depend on the request. */
type Reply = { ok: boolean; error?: string; [k: string]: unknown };

// ------------------------------------------------- inside the protected viewer
/**
 * The bridge WebView2 adds to the page, or undefined in an ordinary browser.
 * Called by: inProtectedViewer() and hostCall().
 */
const hostBridge = () =>
  (globalThis as any).chrome?.webview as
    | {
        postMessage(m: unknown): void;
        addEventListener(t: "message", f: (e: MessageEvent) => void): void;
        removeEventListener(t: "message", f: (e: MessageEvent) => void): void;
      }
    | undefined;

/**
 * True when this page runs inside rudrm-agent's protected viewer window.
 * Called by: layouts/default.vue and pages/viewer/[id].vue on mount, and attestDevice().
 */
export function inProtectedViewer(): boolean {
  return !!hostBridge();
}

let nextId = 1;
/**
 * Send rudrm-agent one request over the bridge and wait for the reply with the same id. The agent's
 * side is the message handler in agent/src/viewer.rs.
 * Called by: hostInfo(), attestDevice() and agentBridge().
 * @param type - the request, such as "attest"
 * @param payload - its other fields
 * @param timeoutMs - how long to wait
 * @returns the reply; never rejects: no bridge and no answer are `ok: false`
 */
function hostCall(
  type: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 20000,
): Promise<Reply> {
  const bridge = hostBridge();
  if (!bridge)
    return Promise.resolve({ ok: false, error: "not in the protected viewer" });
  const id = nextId++;
  return new Promise((resolve) => {
    /** Take the reply to this request; others may be waiting for theirs. */
    const onMessage = (e: MessageEvent) => {
      if (e.data?.id !== id) return;
      clearTimeout(timer);
      bridge.removeEventListener("message", onMessage);
      resolve(e.data as Reply);
    };
    const timer = setTimeout(() => {
      bridge.removeEventListener("message", onMessage);
      resolve({ ok: false, error: "rudrm-agent didn't answer" });
    }, timeoutMs);
    bridge.addEventListener("message", onMessage);
    // type and id last, so that nothing in the payload can replace them.
    bridge.postMessage({ ...payload, type, id });
  });
}

/**
 * The agent's view of its window: capture is "protected", or why not.
 * Called by: pages/viewer/[id].vue, on mount in the protected viewer.
 */
export async function hostInfo(): Promise<{ capture: string }> {
  const r = await hostCall("host-info", {}, 5000);
  return { capture: r.ok ? String(r.capture ?? "") : `unknown: ${r.error}` };
}

/**
 * A fresh attestation token from rudrm-agent. Only inside the protected viewer.
 * Called by: pages/viewer/[id].vue, before the Tier E license.
 * @throws Error with the agent's reason, and .status when the server refused the device
 */
export async function attestDevice(): Promise<string> {
  if (!inProtectedViewer())
    throw new Error("Tier E opens only in the RUDRM protected viewer");
  const reply = await hostCall("attest");
  if (!reply.ok || typeof reply.attestationToken !== "string")
    throw deviceError(reply);
  return reply.attestationToken;
}

/** What rudrm-agent signed to show a lease request comes from this device. */
export interface DeviceProof {
  deviceId: string;
  nonce: string;
  signature: string;
  tpmSignature?: string;
  /** The TPM's quote of the boot PCRs over the same request, from the device service. */
  quote?: { attest: string; signature: string };
}

/**
 * The server refused the device (revoked, owner disabled): reqwest's
 * error_for_status reads "HTTP status client error (401 Unauthorized)".
 * Carried as .status so the viewer ends the view, as for a refused lease;
 * anything else (network) stays retryable.
 * Called by: attestDevice() and agentBridge().
 * @param reply - the agent's failed reply
 * @returns the error to throw
 */
function deviceError(reply: Reply): Error {
  const error = String(reply.error ?? "no token");
  const refused = /client error \((4\d\d)/.exec(error);
  return Object.assign(
    new Error(`this device couldn't prove it's managed (${error})`),
    {
      status: refused ? Number(refused[1]) : undefined,
    },
  );
}

/**
 * A key operation in rudrm-agent (Tier E): "tier-e-lease-key", "tier-e-unwrap", "decrypt", "wipe".
 * Called by: agentKeyHolder() in utils/key-holder.ts, and openInBrowserViaBridge().
 * @param type - the operation
 * @param payload - its fields
 * @throws Error when the agent refuses or doesn't answer; with .status if the server refused the
 *   device
 */
export async function agentBridge(
  type: string,
  payload: Record<string, unknown> = {},
): Promise<Reply> {
  const reply = await hostCall(type, payload);
  if (reply.ok) return reply;
  if (type === "tier-e-lease-key") throw deviceError(reply);
  throw new Error(`rudrm-agent: ${reply.error ?? "no answer"}`);
}

/**
 * Ask the agent (inside the protected viewer) to open this item in the default
 * browser - the Tier D escape hatch when this device turns out not to be
 * Tier-E-capable (enrollment pending/rejected, no TPM). The agent launches
 * only its own origin's viewer URL for the validated content id.
 * Called by: openInBrowser() in pages/viewer/[id].vue.
 * @param contentId - the item to open
 */
export async function openInBrowserViaBridge(
  contentId: string,
): Promise<Reply> {
  return agentBridge("open-in-browser", { contentId });
}

/**
 * ------------------------------------------------------- in Chrome or Edge
 * The extension's content script (extension/content-bridge.js) answers these
 * postMessage requests on the configured RUDRM server's pages only.
 * Called by: extensionPresent(), deviceStatusViaExtension() and openProtectedViewer().
 * @param message - the request; the content script passes on only "ping", "device-status" and "open-viewer"
 * @param timeoutMs - how long to wait. No extension, a wrong origin and a dropped request all look
 *   the same: silence
 * @returns the reply; never rejects
 */
function extensionCall(
  message: { type: string; [k: string]: unknown },
  timeoutMs = 15000,
): Promise<Reply> {
  if (typeof window === "undefined")
    return Promise.resolve({
      ok: false,
      error:
        "the RUDRM extension didn't answer (it may not be installed, or this PC's device isn't enrolled for Tier E)",
    });
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    /** Stop listening and answer. */
    const done = (reply: Reply) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(reply);
    };
    /**
     * Take the reply to this request. Any script in the window can post one, so it proves nothing:
     * it is only ever used to choose what to show.
     */
    const onMessage = (event: MessageEvent) => {
      const d = event.data;
      if (
        event.source !== window ||
        event.origin !== location.origin ||
        d?.source !== "rudrm-extension" ||
        d.id !== id
      )
        return;
      done({
        ok: d.ok === true,
        error: d.error,
        version: d.version,
        ready: d.ready,
        status: d.status,
        tpm: d.tpm,
        deviceReady: d.deviceReady,
        deviceStatus: d.deviceStatus,
        deviceTpm: d.deviceTpm,
      });
    };
    const timer = setTimeout(
      () =>
        done({
          ok: false,
          error:
            "the RUDRM extension didn't answer (it may not be installed, or this PC's device isn't enrolled for Tier E)",
        }),
      timeoutMs,
    );
    window.addEventListener("message", onMessage);
    window.postMessage(
      { source: "rudrm-page", id, ...message },
      location.origin,
    );
  });
}

/**
 * True if the extension is installed and enabled for this page.
 * Called by: pages/viewer/[id].vue, on mount in a browser when the item allows Tier E.
 */
export async function extensionPresent(): Promise<boolean> {
  // A few tries: right after the browser starts, the content script can arrive after the page's first look.
  for (let attempt = 0; attempt < 3; attempt++) {
    if ((await extensionCall({ type: "ping" }, 1000)).ok) return true;
  }
  return false;
}

/**
 * Whether this PC's agent can sign for Tier E (an enrolled device), why not when it
 * can't (pending approval, rejected, no TPM - the agent's own enrollment status text),
 * via the extension. Null when the extension/agent didn't answer at all - callers then
 * cannot tell "no extension" from "agent down" and must not claim either. Extensions older
 * than 0.1.1 don't pass "device-status" on, so with those it is null after the full 5 seconds.
 * Called by: pages/viewer/[id].vue, on mount, once extensionPresent() is true.
 */
export async function deviceStatusViaExtension(): Promise<{
  ready: boolean;
  status: string;
  tpm: boolean;
} | null> {
  const r = await extensionCall({ type: "device-status" }, 5000);
  if (!r.ok) return null;
  return {
    ready: r.deviceReady === true || r.ready === true,
    status:
      typeof r.deviceStatus === "string"
        ? r.deviceStatus
        : typeof r.status === "string"
          ? r.status
          : "",
    tpm: r.deviceTpm === true || r.tpm === true,
  };
}

/**
 * Ask rudrm-agent, through the extension, to open this item in the protected viewer.
 * Called by: openProtected() in pages/viewer/[id].vue.
 * @param contentId - the item to open
 */
export async function openProtectedViewer(contentId: string): Promise<Reply> {
  return extensionCall({ type: "open-viewer", contentId });
}

/**
 * The link Windows hands to rudrm-agent when no extension is there (the MSI's Tier E
 * feature registers `rudrm://`). It names the item and nothing else: the agent uses its
 * own server and the registered user. The content id is checked here too, so the link
 * can't carry anything else.
 * Called by: pages/viewer/[id].vue, on mount, when the extension didn't answer.
 * @param contentId - the item to open
 * @throws Error if it isn't a UUID
 */
export function protectedViewerLink(contentId: string): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      contentId,
    )
  )
    throw new Error("not a content id");
  return `rudrm://open?content=${contentId.toLowerCase()}`;
}

/**
 * Follow a `rudrm://` link and say whether anything took it. A page gets no event for "no
 * handler registered" (Chrome only logs "Failed to launch 'rudrm:' because the scheme does
 * not have a registered handler"), but a working handler makes the browser show its
 * "open this app?" prompt or switch to the app, and the page loses focus or visibility
 * either way. No focus change within the wait means nothing opened.
 * Called by: openProtected() in pages/viewer/[id].vue.
 * @param link - from protectedViewerLink()
 * @param waitMs - how long to wait for the page to lose focus
 * @returns ok if something took the link; never rejects
 */
export function launchProtectedViewerLink(
  link: string,
  waitMs = 3000,
): Promise<Reply> {
  return new Promise((resolve) => {
    /** Stop listening and answer. */
    const finish = (reply: Reply) => {
      clearTimeout(timer);
      window.removeEventListener("blur", onAway);
      window.removeEventListener("pagehide", onAway);
      document.removeEventListener("visibilitychange", onAway);
      resolve(reply);
    };
    /** The page lost focus or was hidden: something took the link. */
    const onAway = () => finish({ ok: true });
    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          error:
            "nothing opened. The RUDRM agent isn't installed on this PC (the Tier E option of the RUDRM installer), or the browser blocked it",
        }),
      waitMs,
    );
    window.addEventListener("blur", onAway);
    window.addEventListener("pagehide", onAway);
    document.addEventListener("visibilitychange", onAway);
    location.href = link;
  });
}
