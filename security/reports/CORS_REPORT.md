# CORS Security Report

## Status: PASS

## Findings

- The application emits **no CORS response headers** (`Access-Control-Allow-Origin`,
  `Access-Control-Allow-Credentials`, etc.) anywhere in `server/` (Nitro routes, middleware,
  `server.mjs`). There is no CORS middleware or wildcard origin in the app.
- The server does **not** answer CORS preflight (`OPTIONS`) requests with permissive headers;
  browsers therefore block cross-origin reads and block cross-origin JSON requests.
- `middleware/cross-site.ts` complements this for state-changing requests by requiring same-origin
  `Origin`/`Sec-Fetch-Site` headers and a JSON body (see CSRF category).
- Browser extension native messaging uses an explicit `allowed_origins` extension ID
  (`extension/com.rudrm.agent.json`, `deploy/msi/com.rudrm.agent.json.template`) and managed policy
  (`deploy/policy/browser-policies.json` uses `{SERVER_ORIGIN}`), not a wildcard.

**Third-party container note**

- `deploy/docker-compose.yml` sets `RUSTFS_CONSOLE_CORS_ALLOWED_ORIGINS: "*"` for the RustFS
  console service. That is the S3 server's internal admin console (port 9001), not the RUDRM app;
  it is not published in the default stack (only loopback in `docker-compose.debug.yml`) and is
  behind RustFS authentication. It does not expose RUDRM user data on the app origin.
- No wildcard CORS is configured for OpenSearch, Dashboards, or the proxy.

## What's at risk

No app CORS misconfiguration found. Cross-origin browser requests to the RUDRM app receive no
`Access-Control-Allow-Origin`, so responses cannot be read by other origins, and preflights fail.
Residual note: if RustFS console is exposed on a shared network via the debug override, its
wildcard CORS is third-party console behavior; keep port 9001 internal/loopback only.

## What's already secure

- Default same-origin policy: no CORS headers at all, no wildcard, no `credentials: true` pairing.
- State-changing API requests additionally require same-origin and JSON (CSRF defense).
- Extension/native-messaging origins are explicitly allowlisted to the configured extension ID /
  server origin.
- Front-door proxy passes TLS through without adding CORS headers.

## Recommendations

1. (Manual) Do not publish RustFS console port 9001 or OpenSearch/Dashboards beyond loopback or a
   trusted network; the debug Compose override is loopback-only by design.
2. (Informational) If an external browser-based integration is ever needed, add an explicit
   origin allowlist for `/api/*` with no wildcard and never combine `*` with credentials.
