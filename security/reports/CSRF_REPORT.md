# CSRF Security Report

## Status: PASS

## Findings

**No cookie-based sessions**

The application does not set or read any HTTP cookies (`grep` for `setCookie`/`getCookie`/`Set-Cookie`
returns nothing in server code). Authentication is by mutual TLS client certificate; OAuth access
tokens are explicit `Authorization: Bearer` headers, not ambient credentials. There is therefore no
classic cookie CSRF, but the client certificate is still an ambient browser credential (the browser
presents it automatically to this origin), so explicit anti-CSRF defenses are needed and present.

**State-changing request protection (`server/server/middleware/cross-site.ts`)**

Runs before `mtls.ts` for every non-safe method (`POST`/`PUT`/`PATCH`/`DELETE`) on `/api/*`:

1. `Sec-Fetch-Site`, when present, must be `same-origin` or `none`; `cross-site`/`same-site` → 403.
2. `Origin`, when present, must parse and its host must equal the request `Host`; `Origin: null` → 403.
3. Any request with a body (`Content-Length > 0`) must use `application/json`; HTML forms cannot send
   JSON cross-origin without a CORS preflight (and the server never answers preflight) → 415.
4. The path is taken from `event.path` (the decoded path the router matches, `utils/request-path.ts`)
   so percent-encoded paths like `/%61pi/share` cannot bypass the check (threat model T-60).

Non-browser clients (`rudrm-agent`, scripts, tests) send neither `Origin` nor `Sec-Fetch-Site` and
send JSON, so they pass without weakening the browser check.

**OAuth endpoints (`server/server/utils/oauth-endpoint.ts`)**

`/oauth/token` and `/oauth/revoke` live outside `/api/`, so `cross-site.ts` does not cover them; they
independently refuse any request that carries `Origin` or `Sec-Fetch-Site` (403 `"not for browsers"`),
require a registered service client certificate, and require `client_id` to match the certificate's
service.

**SameSite / token options**

No session cookies exist, so the SameSite requirement is satisfied vacuously. The only cookies
would be none; `oauth` uses sender-constrained tokens bound to the service certificate fingerprint.

**Read endpoints**

Safe methods (`GET`/`HEAD`/`OPTIONS`) are skipped by the CSRF middleware, but all data routes still
require mTLS authentication and authorization; `GET /api/content/:id` etc. do not mutate state.

## What's at risk

No CSRF bypass found. Residual notes:

- A non-browser client that omits `Origin`/`Sec-Fetch-Site` is allowed, but it still needs a valid
  client certificate (or device signature / OAuth token) to do anything.
- `Sec-Fetch-Site` is not sent by very old browsers; the `Origin` check and JSON-only body rule still
  apply to cross-origin browser requests from modern browsers.

## What's already secure

- Origin + Sec-Fetch-Site + JSON-only validation on every state-changing `/api` route.
- Decoded-path normalization to prevent encoding bypass.
- OAuth endpoints refuse all browser requests outright.
- No cookies; mTLS + sender-constrained tokens instead of ambient cookie sessions.
- CORS preflight is never answered (see CORS category), so cross-origin JSON requests cannot be sent.

## Recommendations

1. (Informational) Keep `cross-site.ts` ahead of `mtls.ts` in Nitro middleware ordering and preserve
   the `requestPath` decoding when adding middleware.
2. (Manual) Verify the CSP and CORS config remain restrictive (categories 8 and 9).
