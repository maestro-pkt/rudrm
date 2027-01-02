# SECURITY_HEADERS Fix Plan

## Changes

- `server/server/utils/security-headers.ts` — new shared header builder (HSTS with
  `includeSubDomains`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`,
  Permissions-Policy, COOP/CORP, `Cache-Control: no-store` on `/api`).
- `server/server/middleware/security-headers.ts` — now calls the shared builder.
- `server/server/plugins/security-headers.ts` — new plugin; applies the headers on Nitro `request`
  and `error` hooks so middleware refusals (401/403/411/413/415/429) also carry them.
- `tests/api/p9-hardening.test.ts` — asserts `X-Frame-Options`, HSTS `includeSubDomains`, and
  headers on a refused request.

## New files

- `server/server/utils/security-headers.ts`
- `server/server/plugins/security-headers.ts`

## Verification goals

After implementation, ALL of these must be true:

- [x] `Content-Security-Policy` present on every response (global middleware + page hashes)
- [x] `Strict-Transport-Security: max-age=31536000; includeSubDomains` present
- [x] `X-Frame-Options: DENY` present
- [x] `X-Content-Type-Options: nosniff` present
- [x] `Referrer-Policy: no-referrer` present
- [x] Headers applied by global mechanism (middleware + request/error hooks), not per-route
- [x] Early-refused requests (e.g. cross-site 415, unauthenticated 401) also carry the headers
- [ ] `npm run test:unit` passes (run during verification)
- [ ] API hardening test passes against the test stack (`tests/api/p9-hardening.test.ts`)

## Manual verification (for the human)

- With a client certificate: `curl --cert ... --key ... -I https://<server>/` and confirm all five
  headers (CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy).
- Without a client certificate: `curl -k -I https://<server>/api/whoami` (401) and confirm the same
  headers are present.
- Confirm the browser blocks framing: load the app in an iframe on another origin and see it refused.
