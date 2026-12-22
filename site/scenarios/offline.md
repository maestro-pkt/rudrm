# 15 · Offline and degraded paths

<DiagramZoom />

Three everyday degradations — Bob switches tabs, the device service is not up yet at sign-in, a clip lease cannot renew. Each degrades differently: pixels recover, signing defers, regions revert, views end. Only one of them fakes anything, and it is none of them.

## What Bob does

Alt-tabs away and back. Opens Word before the device service has started. Reads an Office clip whose lease expires while the server is unreachable.

## Behind the scenes

**Blur clears pixels, not keys (viewer).** On `visibilitychange`/blur the viewer clears the shadow root (Tier D) or canvas and the protected viewer blanks — keys and plaintext stay in the Worker/agent cache. On focus/visible again it re-renders **from that cache**, re-fetching any segment the cache lacks (`server/app/pages/viewer/[id].vue`). The earlier bug — no focus handler, and a Worker buffer transferred away — is fixed and regression-checked by `tests/manual/viewer-lifecycle.mjs`. Nothing is written to disk or IndexedDB in any of this.

**Renewal is the hard edge (viewer and clips).** Leases renew at 80% of TTL. A refused renewal (revoked, expired, out of window) or a pushed revoke ends the view: keys wiped, page blanked, reason shown. For Office clips the add-in's region reverts to a placeholder and renews silently while the license lives; a clip whose lease cannot renew likewise reverts — and on save, regions are stripped anyway, so a lapsed clip never writes plaintext. **Offline grace is reserved but not enforced** (`maxOfflineGraceSeconds` on the item, default 0): there is no offline key cache today, by design, because keys live in memory only.

**Startup order is tolerated (pipe server).** The pipe server starts at sign-in, possibly before `RudrmDevice` or enrollment exists. It therefore uses a `DeferredSigner` (`agent/src/service_signer.rs`): `hello` reports `deviceError`/`userError` instead of failing, the pipe answers, and signing connects once the service appears — the add-in shows the honest reason rather than &quot;agent isn't answering&quot;. The device service, meanwhile, signs only for the installed exe as `viewer`/`pipe-server` and only that role's purposes; a pipe squatted by anything else is refused loudly (`first_pipe_instance`).

## What Bob gets back

- Alt-tab: a blank page that faithfully re-renders on return (cache hit, or re-fetch for gaps).
- Word before the service: an add-in pane that says exactly what is missing (`deviceError`), then works once the service is up.
- Lapsed clip: a placeholder region, never plaintext; the saved file stays clean either way.

## The three views

Architecture — what survives what:

<figure class="diagram-zoom">
  <img src="/scenarios/offline-arch.svg" alt="Architecture: viewer cache survives blur, pipe server runs before the device service via deferred signer, Office regions revert on refused renewal">
  <figcaption>Pixels and startup order degrade; keys and leases never do. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — three degradations in one page:

<figure class="diagram-zoom">
  <img src="/scenarios/offline-seq.svg" alt="Sequence: blur clears and refocus re-renders from Worker cache; hello defers signing; refused renewal reverts the region">
  <figcaption>Recoverable failures recover locally; only server refusals end views. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — continue, defer, revert, end:

<figure class="diagram-zoom">
  <img src="/scenarios/offline-wf.svg" alt="Activity: blur to cached re-render, service down to deferred signing, renewal failure to revert or end view">
  <figcaption>A refused renewal wipes — there is no silent extension, online or off. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Clip to Word / PowerPoint](/scenarios/clip), [Honest limits](/guide/limits).
