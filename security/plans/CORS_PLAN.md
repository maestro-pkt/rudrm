# CORS Fix Plan

## Changes

No code changes required (PASS).

- Verified: no `Access-Control-Allow-*` headers anywhere in the server application.
- Verified: extension/native-messaging allowlists use explicit extension ID / configured server origin.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] No `Access-Control-Allow-Origin: *` in the RUDRM app
- [x] No dynamic origin reflection or wildcard+credentials combination in the app
- [x] No preflight handler grants cross-origin access
- [x] Extension/native-messaging origins are explicit (extension ID / configured origin)
- [x] RustFS console CORS is internal-only (not the app) and not published by default

## Manual verification (for the human)

- From another origin in a browser, fetch `https://<server>/api/session` and confirm it is blocked by
  CORS (no `Access-Control-Allow-Origin` header).
- Confirm the debug override is not used on shared networks (ports 9000/9001/9200 loopback only).
