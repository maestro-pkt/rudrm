# CSRF Fix Plan

## Changes

No code changes required (PASS).

- `server/server/middleware/cross-site.ts` — verified same-origin/Origin/JSON checks on all state-changing `/api` requests before auth.
- `server/server/utils/request-path.ts` — verified decoded path used to prevent percent-encoding bypass.
- `server/server/utils/oauth-endpoint.ts` — verified browser requests refused on `/oauth/token` and `/oauth/revoke`.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] No session cookies exist (authentication via mTLS / Bearer token)
- [x] Every state-changing `/api` request rejects cross-site `Sec-Fetch-Site` and mismatched `Origin`
- [x] Request bodies on state-changing `/api` routes must be `application/json` (blocks simple form POSTs)
- [x] Encoded-path bypass of the `/api/` check is prevented by using the decoded router path
- [x] `/oauth/token` and `/oauth/revoke` reject any browser (`Origin`/`Sec-Fetch-Site`) request
- [x] CORS preflight is not answered (cross-origin JSON requests cannot be made)

## Manual verification (for the human)

- Re-run the browser CSRF test (`tests/manual/csrf-browser.mjs`) against a test stack.
- Confirm no new state-changing endpoint is added outside `/api` without an explicit same-origin check.
