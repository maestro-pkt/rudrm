# SECURITY_HEADERS Security Report

## Status: MEDIUM (fixed)

## Findings

**Before the fix**

- `server/server/middleware/security-headers.ts` set:
  - `Strict-Transport-Security: max-age=31536000` — **missing `includeSubDomains`**
    (AGENTS.md requires `max-age=31536000; includeSubDomains`).
  - `X-Content-Type-Options: nosniff` ✓
  - `Referrer-Policy: no-referrer` ✓ (stricter than `strict-origin-when-cross-origin`)
  - `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` ✓
  - `Cache-Control: no-store` on `/api/*` ✓
  - **`X-Frame-Options` was missing** (CSP has `frame-ancestors 'none'`, but legacy/clients
    and the checklist require the header too).
- `server/server/middleware/csp.ts` sets a strict `Content-Security-Policy` on every response:
  `default-src 'self'`, `script-src 'self'` (+ per-page sha256 hashes via
  `plugins/csp-hashes.ts`, never `unsafe-inline`), `object-src 'none'`, `frame-ancestors 'none'`,
  `base-uri 'none'`, `form-action 'none'`, optional admin-configured analytics origins only.
- **Headers were skipped on early middleware refusals:** `security-headers.ts` ran last (file-name
  order after `body-limit`, `cross-site`, `csp`, `mtls`, `rate-limit`), so requests refused with 401,
  403, 411, 413, or 429 never reached it and lacked the hardening headers.

**After the fix**

- Extracted `server/server/utils/security-headers.ts` `securityHeaders(path)` returning:
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  - `X-Frame-Options: DENY`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=()`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Resource-Policy: same-origin`
  - `Cache-Control: no-store` for `/api` and `/api/*`
- `middleware/security-headers.ts` now calls it on every request.
- New `server/server/plugins/security-headers.ts` applies the same headers on Nitro `request` and
  `error` hooks, so middleware-refused responses also carry them.
- CSP remains global via `middleware/csp.ts` + per-page hashes plugin.
- `tests/api/p9-hardening.test.ts` now asserts `X-Frame-Options`, HSTS `includeSubDomains`, and
  headers on a 415-refused request.

## What's at risk

Without `X-Frame-Options` (and for early errors without headers): clickjacking in user agents that
ignore CSP `frame-ancestors`, and missing MIME-sniffing/referrer/HSTS protections on error responses.
CSP `frame-ancestors 'none'` already mitigated most clickjacking in modern browsers; the missing
headers on 401/403/413/415/429 responses were a defense-in-depth gap.

## What's already secure

- Strict CSP with no `unsafe-inline` for scripts and per-page script hashes; `object-src 'none'`,
  `frame-ancestors 'none'`, `base-uri 'none'`, `form-action 'none'`.
- `nosniff`, `no-referrer`, Permissions-Policy denying camera/mic/geolocation/display-capture/
  clipboard-read, COOP/CORP same-origin.
- `Cache-Control: no-store` on all API responses (key material not cached).
- HSTS enforced by the HTTPS-only mTLS listener.
- Headers are set globally, not per route.

## Recommendations

1. (Implemented) Add `X-Frame-Options: DENY` and HSTS `includeSubDomains`.
2. (Implemented) Apply headers on the request/error hooks so refusals get them too.
3. (Manual) After deployment, verify with `curl -kI https://server/` from a client with a cert and
   check an unauthenticated 401 response carries all headers.
4. (Manual) Keep `ANALYTICS_ORIGINS` empty or tightly scoped; CSP adds only validated https/wss
   origins.
