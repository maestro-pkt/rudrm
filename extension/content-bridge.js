/**
 * @module extension/content-bridge
 * The content script between the viewer page and background.js. The page's side is
 * extensionCall() in server/app/utils/drm-extension.ts; tests/unit/extension.test.ts covers it.
 */
// Runs on https://*/viewer/* (manifest.json). Relays the viewer page's three
// requests ("ping", "device-status", "open-viewer") to the background worker and nothing else. The worker decides
// whether this page's origin is the configured RUDRM server; for any other
// origin it answers `ignored` and this script says nothing to the page.
// Any other type is dropped here.
//
// Page -> extension: window.postMessage({source: "rudrm-page", id, type, contentId?})
// Extension -> page: window.postMessage({source: "rudrm-extension", id, ok, error?, version?,
//                    deviceReady?, deviceStatus?, deviceTpm?})
//
// MV3 constraints: a content script has no direct access to chrome.storage
// .managed or to native messaging - it can only relay between the page and
// the background worker, which is exactly the split here. The origin check
// itself lives in the worker (background.js): this script runs on any
// https://*/viewer/* page, and the worker decides whose requests to answer.

/**
 * Forward one viewer-page request to the background worker and relay the
 * reply back. Ignored replies (wrong origin per the worker) produce no
 * postMessage at all, so other sites' viewer-shaped pages learn nothing.
 * Called by: the browser, for every message posted to the page's window. That includes this
 * script's own replies, which the `source` check drops.
 */
window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const d = event.data;
  if (!d || d.source !== "rudrm-page" || typeof d.id !== "string") return;
  if (d.type !== "ping" && d.type !== "device-status" && d.type !== "open-viewer") return;
  chrome.runtime.sendMessage({ type: d.type, contentId: d.contentId }, (reply) => {
    if (chrome.runtime.lastError || !reply || reply.ignored) return;
    window.postMessage(
      {
        source: "rudrm-extension", id: d.id, ok: reply.ok === true, error: reply.error, version: reply.version,
        // What "device-status" answers with; absent from the other replies.
        deviceReady: reply.deviceReady, deviceStatus: reply.deviceStatus, deviceTpm: reply.deviceTpm,
      },
      location.origin,
    );
  });
});
