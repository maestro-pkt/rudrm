# ERROR_HANDLING Security Report

## Status: LOW (fixed)

## Findings

**Global error handling**

- Nitro/h3's default error handler handles all thrown/unhandled errors (`server/.output` /
  `server/nitro` — verified in the built bundle `chunks/nitro/nitro.mjs`):
  - Unhandled exceptions are flagged `unhandled = true` (h3 `toNodeListener`), which makes Nitro's
    `defaultHandler` treat them as sensitive: the response body is
    `{ error: true, url, statusCode, statusMessage, message: "Server Error" }` with **no stack, no
    SQL error, no file path**. Full details are written to server logs (`console.error`).
  - Handled errors (`createError({ statusCode, statusMessage })`) return only the route's own short
    status message; `stack` is only included when Nitro debug mode is on.
  - Error responses are JSON with `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
    `Referrer-Policy: no-referrer`, and a restrictive CSP.
- Production image sets `NODE_ENV=production` (`server/Dockerfile`), built with `npm run build` and
  started with `npm run start` (compiled `server.mjs`, not the dev server). Nuxt/Nitro debug is not
  enabled in `nuxt.config.ts`; the plain-HTTP `nuxt` dev server is a separate opt-in Compose profile
  (not production).
- `server/server/plugins/security-headers.ts` now also adds hardening headers on the `error` hook
  (see SECURITY_HEADERS report).

**Error message audit**

All `createError` calls return short, own status messages (400/401/403/404/409/413/429/502 etc.).
An audit of places that forward exception text found two spots that could include a third-party
library message (sharp/libvips) for an unreadable image:

- `server/server/utils/document.ts` — `an image couldn't be read: ${e.message}`
- `server/server/utils/segmenting.ts` — raw sharp metadata/extract errors propagated to
  `content-body.ts`, which returns `(e as Error).message` to the client.

**Fixed**

- `document.ts` now throws `DocumentError("an image couldn't be read")` with no underlying message.
- `segmenting.ts` wraps sharp `metadata()` and `extract()` failures in generic
  `"the image couldn't be read"` errors, preserving only the app's own cap messages
  (`image is over N pixels`, `image would produce over N tiles`).

**Other reviewed call sites**

- `oauth-endpoint.ts` returns only `OauthError` messages constructed by the app (all other errors
  rethrow to the global handler).
- `attestation.ts` / `device-auth.ts` / `boot.post.ts` return app-written TPM/boot validation
  reasons (own parser messages, no stack/path/library names).
- `content.post.ts`, `content/[id].patch.ts`, `invitations/index.post.ts` catch only app validators
  (`validatePolicyWindow`, `validateSubsetTiers`, `validateMetadata`, `DocumentError`) whose
  messages are user-facing validation text.
- `invitations/index.post.ts` logs mail server errors server-side and returns a generic 502.
- `audit.ts`, `crl.ts`, `trust.ts` log details server-side only.
- `server.mjs` logs dropped connections/TLS errors to console; it does not send them to clients
  (except the documented, brief 401 `client certificate not trusted: <TLS code>` mTLS reason, which
  is a controlled reason string, not a stack or path).

## What's at risk

Before the fix, a malformed/unsupported image could surface a sharp/libvips error string in a 400
response (library-name/internal detail leak). No stack traces, SQL errors, or file paths were
exposed. Unhandled 500s now return only `"Server Error"`.

## What's already secure

- Global h3/Nitro handler catches all unhandled exceptions; sensitive errors are logged server-side
  and replaced with `"Server Error"`.
- Production build has `NODE_ENV=production`; no debug/error stack in responses.
- Route handlers use short app-defined `statusMessage` values; no raw DB/sharp/fs errors forwarded
  after this fix.
- Error responses carry security headers.

## Recommendations

1. (Implemented) Remove third-party exception text from image error responses.
2. (Manual) Keep `NODE_ENV=production` and never set Nitro/debug flags in production Compose.
3. (Informational) Prefer `createError({ statusCode, statusMessage: "<own message>" })`; do not pass
   `error.message` from third-party libraries into responses.
