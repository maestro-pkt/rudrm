# SSRF Security Report

## Status: PASS (N/A — no user-supplied URL fetching)

## Findings

The application has no feature that fetches a URL supplied by a user (no link previews, image
proxies, URL validators, webhook testers, or import-from-URL endpoints). Searched all server routes,
server utilities, the MCP server, the Rust agent, and the Office add-ins.

**Server-side outbound clients (all admin-configured, not user input)**

- `server/server/utils/s3.ts` — S3/RustFS client; `S3_ENDPOINT` from environment.
- `server/server/utils/openbao.ts` — `OPENBAO_ADDR` from environment; enforces `https://`.
- `server/server/utils/kmip.ts` — `KMIP_URL` from environment; enforces `https://`.
- `server/server/utils/mail.ts` — `SMTP_URL` from environment (nodemailer).
- CRL reading (`utils/crl.ts`) reads local files synced by a separate admin-configured job
  (`CRL_URL` in deploy), not user input.
- `server/server/plugins/analytics.ts` only injects `<script src>` into HTML from the admin-set
  `ANALYTICS_SCRIPT` value; no server-side fetch.

**User-controlled URLs that are not fetched**

- OAuth redirect URIs (`server/server/utils/service-input.ts`): registered by admins, validated as
  full `https://` addresses with no `*` or `#`; `authorizationRequest()` requires exact membership in
  the service's allowlist. The server returns them to the browser; it never requests them.
- OAuth `resource` parameter is compared to the configured issuer, not fetched.
- The `mcp/` server and agent connect to a configured RUDRM server URL, not a user-supplied target.

**URL parsing / validation**

- `service-input.ts` rejects non-https redirect addresses.
- `openbao.ts`/`kmip.ts` reject non-https endpoints.
- Invitation mail uses `RUDRM_PUBLIC_URL`, not user input, for links.

## What's at risk

No SSRF vector found. If a future feature adds URL fetching, it must validate scheme (http/https
only), resolve DNS and reject private/link-local/loopback ranges, and re-check after redirects.

## What's already secure

- No user-supplied outbound fetch surface.
- Outbound integrations require explicit admin configuration and HTTPS.
- Redirect URI allowlisting prevents open redirects used for credential/token exfiltration.

## Recommendations

1. (Informational) If URL-fetching features are added later, implement a shared fetch guard that
   blocks `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, and
   allows only `http`/`https`, checking the resolved IP before connecting.
2. (Manual) Keep `S3_ENDPOINT`, `SMTP_URL`, `OPENBAO_ADDR`, `KMIP_URL`, `ANALYTICS_SCRIPT` restricted to
   trusted administrators.
