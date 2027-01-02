# Security Audit Summary

Date: 2027-01-02

## Results

| #   | Category         | Status                                  | Report                                       | Plan                                   |
| --- | ---------------- | --------------------------------------- | -------------------------------------------- | -------------------------------------- |
| 1   | SECRETS_EXPOSURE | PASS                                    | [report](reports/SECRETS_EXPOSURE_REPORT.md) | [plan](plans/SECRETS_EXPOSURE_PLAN.md) |
| 2   | DATABASE_ACCESS  | PASS (RLS/anon-key N/A)                 | [report](reports/DATABASE_ACCESS_REPORT.md)  | [plan](plans/DATABASE_ACCESS_PLAN.md)  |
| 3   | AUTH_MIDDLEWARE  | PASS                                    | [report](reports/AUTH_MIDDLEWARE_REPORT.md)  | [plan](plans/AUTH_MIDDLEWARE_PLAN.md)  |
| 4   | ACCESS_CONTROL   | PASS                                    | [report](reports/ACCESS_CONTROL_REPORT.md)   | [plan](plans/ACCESS_CONTROL_PLAN.md)   |
| 5   | FRONTEND_SECRETS | PASS                                    | [report](reports/FRONTEND_SECRETS_REPORT.md) | [plan](plans/FRONTEND_SECRETS_PLAN.md) |
| 6   | SSRF             | PASS (N/A)                              | [report](reports/SSRF_REPORT.md)             | [plan](plans/SSRF_PLAN.md)             |
| 7   | CSRF             | PASS                                    | [report](reports/CSRF_REPORT.md)             | [plan](plans/CSRF_PLAN.md)             |
| 8   | SECURITY_HEADERS | MEDIUM (fixed)                          | [report](reports/SECURITY_HEADERS_REPORT.md) | [plan](plans/SECURITY_HEADERS_PLAN.md) |
| 9   | CORS             | PASS                                    | [report](reports/CORS_REPORT.md)             | [plan](plans/CORS_PLAN.md)             |
| 10  | RATE_LIMITING    | PASS (password endpoints N/A)           | [report](reports/RATE_LIMITING_REPORT.md)    | [plan](plans/RATE_LIMITING_PLAN.md)    |
| 11  | SQL_INJECTION    | PASS                                    | [report](reports/SQL_INJECTION_REPORT.md)    | [plan](plans/SQL_INJECTION_PLAN.md)    |
| 12  | XSS              | PASS                                    | [report](reports/XSS_REPORT.md)              | [plan](plans/XSS_PLAN.md)              |
| 13  | PAYMENT_WEBHOOKS | N/A (no payments)                       | [report](reports/PAYMENT_WEBHOOKS_REPORT.md) | [plan](plans/PAYMENT_WEBHOOKS_PLAN.md) |
| 14  | FILE_UPLOADS     | PASS                                    | [report](reports/FILE_UPLOADS_REPORT.md)     | [plan](plans/FILE_UPLOADS_PLAN.md)     |
| 15  | ERROR_HANDLING   | LOW (fixed)                             | [report](reports/ERROR_HANDLING_REPORT.md)   | [plan](plans/ERROR_HANDLING_PLAN.md)   |
| 16  | PASSWORD_HASHING | N/A (certificate auth)                  | [report](reports/PASSWORD_HASHING_REPORT.md) | [plan](plans/PASSWORD_HASHING_PLAN.md) |
| 17  | DEPENDENCIES     | MEDIUM (fixed; no high/critical remain) | [report](reports/DEPENDENCIES_REPORT.md)     | [plan](plans/DEPENDENCIES_PLAN.md)     |

## Changes implemented during the audit

- **SECURITY_HEADERS** — added `X-Frame-Options: DENY`, added `includeSubDomains` to HSTS, and
  moved header application into `server/server/utils/security-headers.ts` with a Nitro plugin
  (`server/server/plugins/security-headers.ts`) that also applies headers on `request`/`error`
  hooks so 401/403/411/413/415/429 refusals carry them. Extended `tests/api/p9-hardening.test.ts`.
- **ERROR_HANDLING** — removed raw sharp/libvips exception text from document/image error responses
  (`utils/document.ts`, `utils/segmenting.ts`), returning generic app messages instead.
- **DEPENDENCIES** — updated `node-forge` 1.4.4 → 1.7.0; added exact overrides `tar: 8.2.5`
  (server) and `image-size: 2.4.0` (docs presentation); replaced `vite: npm:rolldown-vite@latest`
  with exact `8.4.1`; pinned every dependency/devDependency in all six `package.json` files to its
  locked exact version and synced the lockfile root entries.

## Verification performed

- `npm run lint` (root, oxlint): passed.
- `npm run format:check`: passed.
- Unit tests (tests/): `content-body`, `document-glyphfont`, `rate-content-sse`,
  `policy-paging-ids-csp`, `secret-env` — 5 files, 78 tests passed.
- `npm ci --dry-run` (root, server, tests, mcp, site, docs/presentation): passed with pinned versions.
- `npm audit` final: server 0 high/0 critical (15 moderate transitive), tests 4 moderate, site 2 low,
  mcp/root/docs-presentation 0.
- `tar` module loads; `pptxgenjs` + `image-size 2.4.0` slide/image generation smoke test passed.
- `server` `npm run typecheck` still reports pre-existing errors outside the files changed here; no
  type errors were reported for the new/changed security files.

## Critical issues

None. No CRITICAL findings; two MEDIUM items (missing `X-Frame-Options` / early-refusal headers and
unpinned dependencies with 2+2 HIGH transitive vulnerabilities) were fixed during the audit.

## Remaining manual verification

- **SECURITY_HEADERS**: after deployment, `curl -kI https://<server>/` with a client cert and an
  unauthenticated 401 check to confirm CSP, HSTS (with `includeSubDomains`), `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, and `Referrer-Policy` on normal and refused responses.
- **SECRETS_EXPOSURE / FRONTEND_SECRETS**: keep CI `DOTENV_PRIVATE_KEY` secret configured; never use
  `deploy/secrets-dev` or `.env.example` credentials outside a loopback dev/test stack; verify
  `extension/build-package.ps1` excludes `test-server.json` and `offscreen/`.
- **DATABASE_ACCESS**: keep Postgres unpublished and loopback-only debug overrides; consider RLS as
  future defense-in-depth.
- **AUTH_MIDDLEWARE / ACCESS_CONTROL**: never enable the `dev` Compose profile in production; run API
  integration tests; add ownership tests for any future resource route.
- **CSRF**: optionally re-run `tests/manual/csrf-browser.mjs`; keep `cross-site.ts` before `mtls.ts`.
- **CORS**: confirm RustFS/OpenSearch/Dashboards ports are not published on shared networks; verify
  a cross-origin browser fetch gets no `Access-Control-Allow-Origin`.
- **RATE_LIMITING**: run live rate-limit API tests (`tests/api/p9-rate-limit*.test.ts`); keep the
  PROXY-protocol listener trusted-list tight; consider per-enrollment limits if abuse pressure.
- **SQL_INJECTION**: review future PRs for `sql.raw` / `client.query` / `${` in SQL strings.
- **XSS**: run viewer/editor e2e tests; try uploading `<script>`/`onerror` documents and confirm
  they are reduced to allowed content; confirm CSP blocks inline scripts.
- **FILE_UPLOADS**: keep RustFS bucket private and console ports unpublished; optional standalone
  image format allowlist; verify chunked uploads return 411.
- **ERROR_HANDLING**: trigger an unhandled 500 and confirm `"message": "Server Error"` with no stack;
  keep `NODE_ENV=production` and no debug flags in production.
- **PASSWORD_HASHING**: use the RUDRM PKI/company CA in production, never testkit `.p12` files.
- **DEPENDENCIES**: run `server` build / test stack once to confirm the `tar` override is build-safe;
  optionally rebuild `docs/presentation`; set up periodic `npm audit` / `cargo audit` /
  `dotnet list package --vulnerable`; regenerate SBOMs if needed.
