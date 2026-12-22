# 13 · Cross-site and abuse refusals

<DiagramZoom />

Bob is signed in. A page on another site tries to make his browser share an item or revoke a license. The browser will happily attach his client certificate — that is exactly the problem this scenario is about.

## What the attacker does

Hosts a form (or script) on `evil.example` that POSTs to `https://drm.local/api/share`. No CORS preflight is needed for a form, and the browser presents Bob's ambient client certificate by itself — like a cookie, which is how the client certificate must be treated for CSRF purposes (T-21, confirmed in Edge 2026-12-12: a cross-site form shared an item).

## Behind the scenes

**Gate 1 — cross-site (before everything).** `middleware/cross-site.ts` runs before `mtls.ts` (Nitro orders middleware by file name), so refused requests cost no certificate lookup. For every state-changing `/api` request it requires all three:

1. `Sec-Fetch-Site`, when sent, must be `same-origin` or `none` (typed by the user).
2. `Origin`, when sent, must be this server's own origin — including refusing `null` (sandboxed frames and `data:` pages send it).
3. A body must be `application/json` (415 otherwise). Forms can only send form-encoded/multipart/text-plain without a preflight; JSON from another origin needs one, and this server answers no CORS preflight.

A refusal is 403 (or 415 for the body check) with `crossSiteBlocked` set for metrics. `rudrm-agent` and scripts send neither browser header and always JSON, so they pass; the protected viewer is same-origin. GET/HEAD/OPTIONS and non-`/api` paths skip the checks.

**Gate 2 — rate limits.** After mTLS knows the caller, `middleware/rate-limit.ts` applies token buckets per certificate (or per real client address on device-signed routes) and route group (T-16/T-31/T-32): rights groups burst 60/min 120 by default, content creation 10/20, segment fetches 600/6000, fonts 10/60 (env-overridable, 0 disables). Over limit: 429 with `Retry-After`.

**Gate 3 — body caps.** `body-limit` middleware caps request size before routes parse anything.

## What the attacker (and Bob) get back

The attacker gets 403/415 — the request never reaches a route, let alone a share. Bob sees nothing: his browser made a call his page never asked for, and it died at the front gate. A legitimate client that posts forms or another content type will be refused the same way — the contract is JSON, same-origin.

## The three views

Architecture — order is the defense:

<figure class="diagram-zoom">
  <img src="/scenarios/csrf-arch.svg" alt="Architecture: cross-site form to browser, cross-site middleware first, then mTLS, then rate limits, then routes">
  <figcaption>Cheapest refusals first: cross-site verdicts cost no cert lookup. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — refuse before routing:

<figure class="diagram-zoom">
  <img src="/scenarios/csrf-seq.svg" alt="Sequence: form POST arrives with ambient cert, middleware checks Sec-Fetch-Site, Origin and JSON, refuses 403/415; legitimate bursts meet 429">
  <figcaption>The ambient credential is the threat; the JSON requirement is the structural fix. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — three gates to routes:

<figure class="diagram-zoom">
  <img src="/scenarios/csrf-wf.svg" alt="Activity: POST arrives, Sec-Fetch-Site check, Origin check, JSON check, pass to mTLS, rate limits applied">
  <figcaption>Any gate failing ends the request; all three passing costs one lookup each. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Threat model](/security/threat-model) (T-21, T-16), tests `p9-cross-site.test.ts`.
