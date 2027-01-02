# AUTH_MIDDLEWARE Security Report

## Status: PASS

## Findings

**Global authentication middleware**

`server/server/middleware/mtls.ts` runs before every Nitro handler and authenticates the request:

1. `server/server.mjs` sets `requestCert: true` and deliberately `rejectUnauthorized: false` so
   certificate failures become HTTP 401s instead of dropped connections.
2. `checkClientCert()` requires a peer certificate that chains in Node TLS, then independently
   verifies the issuer (`utils/trust.ts`) is a **user** issuer (classical) or the PQ intermediate,
   checks that issuer's CRL (or PQ revocation set), looks up the cert fingerprint in `certs`, and
   requires the owner to be an active user (or an active device/service row).
3. A successful check sets `event.context.mtls` with `ownerType: "user" | "device" | "service"`.
   Failures on non-public paths throw 401.
4. A service certificate is only admitted on `/oauth/token` and `/oauth/revoke`, or on API routes
   with a sender-constrained Bearer access token (`utils/oauth.ts` `tokenAccess` — token hash,
   matching certificate fingerprint, live grant, active service/user, scope check). Without a token
   it is refused with 401/403, so a route that forgets to check owner type stays closed.

`utils/auth.ts` builds authorization on top:

- `requireUser()` — 401 without an mTLS **user** identity (device/service excluded).
- `requireAdmin()` — `requireUser()` + `isAdmin(userId)` read from the DB on every request; 403 for
  non-admins.

**Route inventory (100 routes under `server/server/api` and `server/server/routes`)**

Every route falls into one of these protected groups:

- **Admin only (`requireAdmin`, 22 routes)** — all `/api/admin/**` routes plus
  `/api/invitations` (GET). `requireAdmin(event)` is the **first statement** of every handler.
  Non-admin → 403; unauthenticated → 401.
  - `admin/audit/{index,verify}.get`
  - `admin/device-enrollments/pending-count.get`, `.../[id]/{approve,reject}.post`
  - `admin/devices.get`, `admin/devices/[id]/{exempt,retire}.post`
  - `admin/leaks/{items,trace}.get/post`
  - `admin/rekey.get`, `admin/revocations.get`
  - `admin/services/{index.get,index.post,[id].patch,[id]/certs.post}`
  - `admin/users/{index.get,index.post,[id].patch,[id].delete,[id]/certs.post}`
- **User only (`requireUser` or explicit `mtls.ownerType === "user"`, ~40 routes)** — all content,
  annotations, groups, invitations (POST/DELETE), extension requests, print requests, shares inbox,
  directory, `me/certs`, recipients check, segment/font lease, samples, license/share revoke,
  oauth consent/request/grants, events SSE, lease, license, share, content create, clip.
  Device and service identities are rejected with 401.
- **Draft routes (`draftUser()` + `findDraft`, 12 routes)** — require a user cert; `findDraft`
  restricts to the owner or invited members (404 otherwise), with `ownerOnly` (403) on
  delete/member management.
- **User + device signature (`authenticateClipCaller`, 4 routes)** —
  `/api/clip/{pending,redeem,read,lease}` require the person's user cert **and** a device signature
  over a fresh nonce and purpose string (`utils/device-auth.ts`).
- **Device-signed / unauthenticated exemptions (`mtls.ts` exact paths)**:
  - `/api/attest`, `/api/attest/boot` — authenticate via ML-DSA + optional TPM signature over a
    single-use nonce (`authenticateDevice`).
  - `/api/attest/nonce`, `/api/enroll`, `/api/enroll/nonce`, `/api/enroll/challenge` — pre-enrollment
    helpers; nonces/keys only, enrollment verifies signatures in `utils/enrollment.ts` and TPM
    challenges in `utils/attestation.ts`.
- **OAuth service endpoints (`oauthEndpoint`, 2 routes)** — `/oauth/token`, `/oauth/revoke`: require
  a registered active service certificate and matching `client_id`; reject browser requests
  (`Origin`/`Sec-Fetch-Site` present → 403).
- **Public (`PUBLIC_PATHS`, no cert)** — only `/`, `/favicon.ico`, `/_nuxt/*`, `/api/session`
  (returns only the caller's own sign-in state), and
  `/.well-known/oauth-authorization-server` (static metadata).
- **Cert required, no user-data check** — `/api/openapi.json` (static spec), `/api/whoami` (echoes
  the caller's own context), `/api/fonts/[family]` (public DejaVu fonts),
  `/api/license/signer` (public signing certificate). None return user data.

**Infrastructure checks**

- The plain-HTTP dev server (`nuxt` service) is behind `profiles: ["dev"]`, not started by default,
  and only loopback-published by `docker-compose.debug.yml`. Production traffic goes through the
  proxy to `nuxt-mtls`.
- `requireAdmin`/`requireUser` are awaited before any handler work in every route checked.

## What's at risk

No auth bypass found for user data or admin actions. Minor observations:

- `/api/attest/nonce` and `/api/enroll/nonce` are unauthenticated and reveal whether a device/key
  is known (404 vs nonce); documented and rate-limited/capped.
- The dev `nuxt` profile bypasses mTLS by design; it must never be enabled on a real installation
  (compose comment warns it runs as DB owner).

## What's already secure

- Default-deny middleware on every route with exact-path exemptions only.
- Issuer-role and CRL checks at the application layer, not just TLS chain trust.
- Admin status re-read from the DB per request.
- Sender-constrained OAuth tokens bound to the service certificate (`tls_client_auth`).
- Single-use nonces consumed before signature verification; purpose binding prevents replay across
  actions.
- Device identities cannot call user routes (`requireUser` rejects them).

## Recommendations

1. (Manual) Never run the `dev` Compose profile on a real deployment.
2. (Informational) Keep the exact-path exemption list (`DEVICE_SIGNED_PATHS`) minimal and reviewed
   whenever new device endpoints are added.
