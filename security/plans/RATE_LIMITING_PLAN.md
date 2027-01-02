# RATE_LIMITING Fix Plan

## Changes

No code changes required (PASS).

- `server/server/middleware/rate-limit.ts` — verified token buckets, route groups, 429 + Retry-After.
- `server/server/utils/client-address.ts` — verified X-Forwarded-For is not used; trusted PROXY map only.
- `server/server/plugins/metrics.ts` — verified 429 metrics.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] No password login/registration/reset endpoints exist (mTLS auth); enrollment/attest endpoints
      are rate-limited instead
- [x] Sensitive/rights-issuing routes, content writes, expensive GETs, revokes, invites have limits
- [x] Over-limit requests return 429 with a positive Retry-After (unit-tested in
      `tests/unit/rate-content-sse.test.ts`)
- [x] Rate limiter keys authenticated callers by certificate/grant, not spoofable headers
- [x] `X-Forwarded-For` is never trusted for rate limiting
- [x] Device-signed/enroll requests keyed by socket or trusted PROXY-protocol address

## Manual verification (for the human)

- Run `npm run test:unit -- tests/unit/rate-content-sse.test.ts` and the live rate-limit API tests
  (`tests/api/p9-rate-limit.test.ts` / `p9-rate-limit-guards.test.ts`) against the test stack.
- Optionally tighten enrollment-specific limits by adding `ENROLL_RATE_*` if public enrollment sees
  abuse; re-test 429 behavior after any change.
