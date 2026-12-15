// Runs on https://*/viewer/* (manifest.json). Relays the viewer page's two
// requests to the background worker and nothing else. The worker decides
// whether this page's origin is the configured RUDRM server; for any other
// origin it answers `ignored` and this script says nothing to the page.
//
// Page -> extension: window.postMessage({source: "rudrm-page", id, type, contentId?})
// Extension -> page: window.postMessage({source: "rudrm-extension", id, ok, error?, version?})

window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const d = event.data;
  if (!d || d.source !== "rudrm-page" || typeof d.id !== "string") return;
  if (d.type !== "ping" && d.type !== "open-viewer") return;
  chrome.runtime.sendMessage({ type: d.type, contentId: d.contentId }, (reply) => {
    if (chrome.runtime.lastError || !reply || reply.ignored) return;
    window.postMessage(
      { source: "rudrm-extension", id: d.id, ok: reply.ok === true, error: reply.error, version: reply.version },
      location.origin,
    );
  });
});
