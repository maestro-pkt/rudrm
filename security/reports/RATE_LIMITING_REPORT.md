# RATE_LIMITING Security Report

## Status: PASS (password login/registration/reset N/A — certificate-based auth)

## Findings

**Authentication model**

RUDRM has no password login, registration, or password-reset endpoints. People authenticate with
mTLS client certificates (`middleware/mtls.ts`); devices enroll via signed nonce exchanges
(`/api/enroll`, `/api/enroll/nonce`, `/api/enroll/challenge`, `/api/attest*`). Those unauthenticated
enrollment/attestation endpoints are the closest equivalent and are rate-limited.

**Rate limiting middleware (`server/server/middleware/rate-limit.ts`)**

- Token-bucket rate limiter applied globally after `mtls.ts`, with `Retry-After` header and HTTP
  **429** when exhausted.
- Route groups and default limits:
  - `RIGHTS` (license, lease, share, clip, attest, enroll, revoke, print, extension, annotation,
    me-certs, groups, recipients, reading, oauth token/revoke): 60 burst, 120/min
    (`RATE_LIMIT_BURST`, `RATE_LIMIT_PER_MIN`; 0 disables).
  - `content` (`POST /api/content`, draft create, content body PUT, large draft updates): 10 burst,
    20/min (`CONTENT_RATE_BURST`, `CONTENT_RATE_PER_MIN`).
  - `segment` (`GET /api/segment/:id`): 600 burst, 6000/min.
  - `font` (`GET /api/lease/:id/font`): 10 burst, 60/min.
  - `draft` (typing updates): 120 burst, 600/min.
  - `trace` (`POST /api/admin/leaks/trace`): 10 burst, 6/min.
  - `invite` (`POST /api/invitations`): 10 burst, 6/min.
  - `service` (all calls by an OAuth service): 600 burst, 600/min.
- **Keying:** authenticated requests are keyed by client certificate fingerprint (or by OAuth grant
  for service tokens), not by IP, so NAT/proxy changes cannot reset a user's bucket. Unauthenticated
  device-signed/enroll paths are keyed by network address from the socket or, behind the passthrough
  proxy, the PROXY-protocol client address recorded by `server.mjs` for trusted proxy connections.
- **X-Forwarded-For is not trusted or read** for rate limiting (`utils/client-address.ts` reads only
  `socket.remoteAddress` and the trusted PROXY-protocol map). Spoofing `X-Forwarded-For` cannot
  bypass limits.
- Bucket map is capped (`MAX_BUCKETS = 50_000`) with refilled-bucket eviction to bound memory.
- Additional non-middleware caps:
  - `POST /api/events` (SSE): per-user connection cap returns 429 (`utils/events.ts`).
  - Attestation/enrollment nonce pools and enrollment queue have global caps returning 429.
  - `POST /api/me/certs`: one replacement certificate per 24 hours (429).
  - `POST /api/admin/leaks/trace`: one trace at a time (429).
  - `POST /api/content`: per-creator item/byte quotas (413).

**Coverage of state-changing / sensitive routes**

`limitsFor()` maps all state-changing routes that issue rights/keys, all enrollment/attestation
routes, content writes, expensive segment/font GETs, revokes, drafts, and invitations. Admin routes
are auth-gated; `/api/content` quota/rate limits bound growth.

**Notes**

- Defaults are configurable via environment; production docs list them.
- In-memory per-process buckets (documented threat T-12); a multi-replica deployment would need a
  shared store for strict global limits, but the certificate-keyed enforcement still applies per
  process.

## What's at risk

No bypass found. Rate limiting on enrollment/attestation uses the general rights budget (60 burst,
120/min per address) rather than a strict 10/15 min; the enrollment queue and nonce caps also bound
abuse. No password-guessing surface exists.

## What's already secure

- 429 + `Retry-After` on over-limit requests, with per-cert fingerprint/per-grant/per-address keys.
- X-Forwarded-For spoofing cannot bypass the limiter.
- Device-signed/enroll endpoints are rate-limited by real socket/PROXY address.
- Additional caps: SSE streams, nonce pools, enrollment queue, cert replacement, content quotas.

## Recommendations

1. (Manual) Keep the front door proxy trusted-list (`PROXY_PROTOCOL_TRUSTED`) tight; never expose the
   PROXY-protocol listener directly.
2. (Informational) For multi-replica deployments, consider backing the token bucket with a shared
   store if global limits matter.
3. (Low, optional) Tighten enrollment/attest-specific limits (`ENROLL_RATE_*`) below the general
   rights budget if you expect high abuse pressure on public enrollment.
