/**
 * @module extension/background
 * RUDRM Tier E helper - background service worker (plan.md §6). Loaded by the browser as the
 * extension's service worker (manifest.json); tests/unit/extension.test.ts runs it with a fake
 * `chrome`. Its only client is content-bridge.js, which passes on requests from the viewer page.
 */
// The viewer page in Chrome or Edge can ask three things:
//   1. "ping" - is the extension installed?
//   2. "device-status" - can this PC do Tier E (enrolled device, TPM - no secrets)?
//   3. "open-viewer" {contentId} - ask rudrm-agent, over native
//      messaging (agent/src/native_msg.rs), to open the item in its
//      protected viewer: the agent's own window, excluded from screen
//      capture, hosting the viewer page in WebView2 (threat model T-20).
//
// It no longer relays attestation tokens or tries to protect the browser
// window. Windows only lets a process exclude its own windows from capture,
// so the agent can't protect a browser window (T-20), and a token handed
// to a browser page would give a tab Tier E without that protection.
//
// Run in a real browser by tests/manual/viewer-tier-e.mjs.
//
// MV3 constraints: this is a service worker - no DOM, no long-lived state
// (it can be killed and restarted at any time), and every async reply must
// return true from the message listener to keep the channel open.

/**
 * The native messaging host's name, as registered in com.rudrm.agent.json. Used by relayToAgent().
 */
const NATIVE_HOST_NAME = "com.rudrm.agent";

/**
 * Send one request to rudrm-agent over native messaging and await its reply.
 * A fresh port per request: native ports are long-lived, and the agent is
 * only ever asked to do one thing at a time here.
 * Called by: handleOpenViewer() and handleDeviceStatus().
 * @param {object} message Agent request without requestId (added here).
 * @returns {Promise<object>} The agent's reply, matched by requestId.
 * @throws {Error} On timeout, disconnect, or a native-messaging failure.
 */
function relayToAgent(message) {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connectNative(NATIVE_HOST_NAME);
    const requestId = crypto.randomUUID();

    const timeout = setTimeout(() => {
      port.disconnect();
      reject(new Error("rudrm-agent did not respond in time"));
    }, 10_000);

    port.onMessage.addListener((response) => {
      if (response.requestId !== requestId) return;
      clearTimeout(timeout);
      port.disconnect();
      resolve(response);
    });
    port.onDisconnect.addListener(() => {
      clearTimeout(timeout);
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      }
    });

    port.postMessage({ ...message, requestId });
  });
}

/**
 * Handle an "open-viewer" request: validate the content id, then ask the
 * agent to open the item in its protected viewer (T-20). No user is sent -
 * the agent opens it as the person registered on this PC.
 * Called by: the runtime.onMessage listener below, for "open-viewer".
 * @param {{contentId?: string}} message The page's request.
 * @returns {Promise<object>} Empty object on success (reply carries ok:true).
 * @throws {Error} If contentId is not a UUID, or the agent refuses.
 */
async function handleOpenViewer(message) {
  const contentId = String(message.contentId ?? "");
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      contentId,
    )
  ) {
    throw new Error("contentId must be a UUID");
  }
  // No user: the agent opens the viewer as the person registered on this PC.
  const result = await relayToAgent({ type: "open-viewer", contentId });
  if (!result.ok)
    throw new Error(result.error ?? "the protected viewer didn't open");
  return {};
}

/**
 * Handle a "device-status" request: relayed to the agent, which answers from its
 * enrollment state - ready to sign for Tier E or not, why not, TPM present or not.
 * No key material crosses: status text and booleans only.
 * Called by: the runtime.onMessage listener below, for "device-status".
 * @returns {Promise<{deviceReady: boolean, deviceStatus: string, deviceTpm: boolean}>} Whether the
 *   device can sign, the agent's status text, and whether it has a TPM.
 * @throws {Error} If the agent refuses or doesn't answer.
 */
async function handleDeviceStatus() {
  const result = await relayToAgent({ type: "device-status" });
  if (!result.ok) throw new Error(result.error ?? "the agent didn't answer");
  return {
    deviceReady: result.ready === true,
    deviceStatus: String(result.status ?? ""),
    deviceTpm: result.tpm === true,
  };
}

// The RUDRM server's origin comes from browser policy (managed storage, set by
// the installer or IT; managed_schema.json) and from nowhere else: not from the
// page, not from storage.local. Without it the extension answers nobody.
// A development build may also carry test-server.json ({"server": "https://..."},
// never packaged: build-package.ps1 leaves it out). It is fetched, not
// importScripts()ed: a missing imported script fails the worker's install.
let devServer;
const devServerLoaded = fetch(chrome.runtime.getURL("test-server.json"))
  .then((r) => (r.ok ? r.json() : null))
  .then((j) => {
    devServer = j?.server;
  })
  .catch(() => {});

/**
 * The one origin this extension will answer: the RUDRM server configured by
 * browser policy (storage.managed "server"), or in dev builds test-server.json.
 * Only https origins count; anything else means "answer nobody".
 * Called by: the runtime.onMessage listener below, for every request (policy can change while the
 * worker runs).
 * @returns {Promise<string|null>} The configured origin, or null.
 */
async function configuredOrigin() {
  const managed = await chrome.storage.managed.get("server").catch(() => ({}));
  await devServerLoaded;
  const value = managed.server ?? devServer;
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * The content script (content-bridge.js) forwards the page's requests here.
 * Gate every forwarded request on the sender: it must come from this
 * extension's own content script (sender.id) on the configured server origin.
 * Anything else gets {ignored:true} - silent to the page, logged here. This
 * answers only "ping", "device-status" and "open-viewer"; it never relays attestation tokens
 * to pages (Tier E content lives only in the agent's protected viewer, T-20).
 * Called by: Chrome, for each message sent to this extension.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      const configured = await configuredOrigin();
      let from = null;
      try {
        from = new URL(sender.url ?? "").origin;
      } catch {}
      if (
        sender.id !== chrome.runtime.id ||
        !configured ||
        from !== configured
      ) {
        // Silent to the page, but say why here (edge://extensions > this extension > service worker).
        console.warn(
          "[rudrm] ignored a request from",
          from,
          configured
            ? `(configured server is ${configured})`
            : '(no server is configured: browser policy for this extension has no "server" value)',
        );
        sendResponse({ ignored: true });
        return;
      }
      switch (message?.type) {
        case "ping":
          sendResponse({
            ok: true,
            version: chrome.runtime.getManifest().version,
          });
          break;
        case "device-status":
          sendResponse({ ok: true, ...(await handleDeviceStatus()) });
          break;
        case "open-viewer":
          sendResponse({ ok: true, ...(await handleOpenViewer(message)) });
          break;
        default:
          sendResponse({
            ok: false,
            error: `unknown message type: ${message?.type}`,
          });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message ?? err) });
    }
  })();
  return true; // keep the message channel open for the async response
});
