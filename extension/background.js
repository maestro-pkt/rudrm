// RUDRM Tier E helper - background service worker (plan.md §6).
// The viewer page in Chrome or Edge can ask two things:
//   1. "ping" - is the extension installed?
//   2. "open-viewer" {contentId, user} - ask rudrm-agent, over native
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

const NATIVE_HOST_NAME = "com.rudrm.agent";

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

async function handleOpenViewer(message) {
  const contentId = String(message.contentId ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contentId)) {
    throw new Error("contentId must be a UUID");
  }
  const user = typeof message.user === "string" ? message.user : undefined;
  const result = await relayToAgent({ type: "open-viewer", contentId, user });
  if (!result.ok) throw new Error(result.error ?? "the protected viewer didn't open");
  return {};
}

// The viewer page calls chrome.runtime.sendMessage(EXTENSION_ID, ...)
// (plan.md §6) - externally_connectable in manifest.json is what allows
// this origin to reach us at all.
chrome.runtime.onMessageExternal.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case "ping":
          sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
          break;
        case "open-viewer":
          sendResponse({ ok: true, ...(await handleOpenViewer(message)) });
          break;
        default:
          sendResponse({ ok: false, error: `unknown message type: ${message?.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message ?? err) });
    }
  })();
  return true; // keep the message channel open for the async response
});
