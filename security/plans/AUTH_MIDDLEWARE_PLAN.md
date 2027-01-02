# AUTH_MIDDLEWARE Fix Plan

## Changes

No code changes required (PASS).

- `server/server/middleware/mtls.ts` — verified global auth before handlers, exact exemptions, issuer/CRL checks.
- `server/server/utils/auth.ts` — verified `requireUser` and `requireAdmin` (DB-read admin flag).
- `server/server/utils/oauth.ts` — verified sender-constrained service tokens and scope checks.
- `server/server/utils/device-auth.ts` — verified device signature/nonce authentication.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] Every `/api/admin/**` route calls `requireAdmin` before the handler body; non-admin → 403
- [x] Every user-data route requires a user mTLS identity; unauthenticated → 401
- [x] Device and service identities are rejected on user routes
- [x] OAuth token/revoke require a registered service cert + matching `client_id`
- [x] Device-signed routes verify a single-use nonce + ML-DSA/TPM signature
- [x] Only documented public paths bypass the certificate check
- [x] The dev HTTP server is opt-in via Compose profile and not exposed in production

## Manual verification (for the human)

- Confirm production Compose never enables the `dev` profile or the debug override.
- When adding new routes, confirm they call `requireUser`/`requireAdmin` or document an explicit
  device/public exemption in `middleware/mtls.ts`.
