# tests

The suites **preconfigure themselves** (TODO #103): `cd tests && npm test` (or
`npm run test:e2e`) needs nothing pre-started — no running stack, no built PKI, no seeded
database and no edit to `deploy/.env`. `tests/lib/test-stack.mjs` brings up a dedicated
`rudrm-test` Compose project (`deploy/docker-compose.test.yml` + `deploy/test.env`: own
data directory in `deploy/data-test`, baked `prod` nuxt-mtls, loopback ports `18443` app /
`14443` front door) with its own PKI in `pki/out-test`, migrates and seeds it, then points
the suite at it (`DRM_SERVER=https://localhost:18443`, `PKI_OUT=…/pki/out-test`,
`PKI_USER_DOMAIN`, `rudrm-test-*` container names). Sample people's emails are derived from
their certificate CNs (`emails.*()` in `lib/drm.mjs`), never hardcoded, so a test PKI on
another domain needs no test edits.

To reuse an external stack instead (a KMS/OpenBao/OpenSearch stack for the profile-gated
rows, or the dev front door), set `DRM_MANAGED=1` with `DRM_SERVER`/`PKI_OUT` pointing at
it — nothing is provisioned then:

```sh
DRM_MANAGED=1 DRM_SERVER=https://localhost:443 npm test   # through the dev front door
```

Manage the test stack by hand (same implementation the suites use):

```sh
npm run test:stack   # build PKI if needed, up, migrate, seed
node lib/test-stack.mjs --rebuild   # after changing server/: its image holds the source
npm run test:down    # stop it (data kept; delete deploy/data-test and pki/out-test for a fresh stack)
.\test-stack.ps1 -Down -Volumes   # stop and delete the test data directory (PowerShell)
```

| Folder | What | How it runs |
|---|---|---|
| `api/` | **Vitest** API integration tests: the scriptable rows of `site/verify/test-plan.md` phases 0–19 (`p1-*`…`p19-*`; in phase 4 only the CSP check, P4-10, and the session font map, P4-17; the rest is browser-only), against the test stack | `npm test` here |
| `unit/` | **Vitest unit tests** (no stack, no Docker) of `server/server/utils/**`: who may open and share (with extensions), leases and revocation, device authentication, enrollment and TPM attestation (software TPM, `lib/tpm.mjs`), certificates, clips, drafts, annotations, audit chain, hidden marks and leak tracing, documents, tokens, rate limits, the browser extension. KMS and object store are stubbed; `unit/pg.ts` gives a test file a real Postgres in its own process (PGlite, running the migrations in `server/drizzle`), so the rules in a query are checked too. Needs Node 24.7 or later. `npm run test:unit:cov` reports coverage of the utils | `npm run test:unit` here |
| `app/` | **Browser app tests** (no stack, no browser): `server/app` and `server/shared` in happy-dom - form logic, lease key holders, the extension and agent bridges, annotation saving, drafts, the key worker, the console pages mounted with their children stubbed, and the editor with a real Tiptap. happy-dom lays nothing out: `layout.test.ts` says where things are and checks what is worked out from that; real layout belongs in `e2e/`. Four tests of the app's files in `unit/` run here too, so that they count. `npm run test:app:cov` reports coverage. `BROWSER_COVERAGE=1 npm run test:e2e` records what the browser specs run, into `coverage/app-e2e/` | `npm run test:app` here (needs `npm ci` in `server/` too) |
| `e2e/` | **Playwright Test** browser specs (client certificate presented by the browser): `viewer`, `viewer-lifecycle` (`@slow`), `creator`, `annotations`, `csrf`, `print`, `device-admin`, `extension-requests`, `landing`. They replace the `manual/*-browser.mjs` scripts of the same names, which stay until the specs have been seen passing | `npm run test:e2e` (and `test:e2e:slow`) here |
| `lib/drm.mjs` | Shared client: real mTLS requests with the test PKI identities, plus the same client-side crypto the viewer and rudrm-agent do (ML-KEM-1024, HKDF-SHA-384, AES-256-GCM, ML-DSA device signatures) | imported by `api/` and `manual/drm-client.mjs` |
| `lib/test-stack.mjs` | Self-configuring test stack (TODO #103): builds `pki/out-test`, brings up the `rudrm-test` Compose project, migrates + seeds, exports the env the suites read | called by `api/global-setup.ts`, `playwright.config.ts`; CLI: `npm run test:stack` / `test:down` |
| `manual/drm-client.mjs` | CLI for exploring the API by hand, and for the rows still done by hand | `node tests/manual/drm-client.mjs help` |
| `manual/viewer-browser.mjs` | Tier D viewer in a real Chrome/Edge (Playwright, client cert); text, image or document items | see `site/verify/test-plan.md` P4-00 |
| `manual/viewer-lifecycle.mjs` | The viewer's lease life in Chrome/Edge: SSE revoke, renewal, expiry, refused renewal (about 2.5 minutes) | see `site/verify/test-plan.md` P9-20 |
| `manual/viewer-tier-e.mjs` | Tier E end to end: Edge with the real extension opening rudrm-agent's protected viewer, then the protected viewer itself over CDP (Tier E license, capture exclusion checked by screen capture against a magenta backdrop, renewal, device revoked, navigation pinned). Headed, about 3 minutes; needs the native host registered, debug and release agent builds, and `EnableTestAutomation` | see `site/verify/test-plan.md` P9-25 |
| `manual/capture-window.ps1` | Helper for the above: the backdrop window and a BitBlt capture of a window's rectangle | |
| `manual/remove-dev-registry.ps1` | Removes the dev machine's HKCU test registrations when testing is done: both native-messaging hosts and `EnableTestAutomation`. `-WhatIf` shows what it would remove | |
| `manual/creator-browser.mjs` | The creator & admin console end to end as alice, bob and carol (Playwright) | see `site/verify/test-plan.md` phase 8 |
| `manual/extension-browser.mjs` | Extension requests: bob asks, alice's badge appears live, alice approves, bob's inbox reopens (Playwright) | see `site/verify/test-plan.md` phase 5, P5-29 to P5-31 |
| `manual/csrf-browser.mjs` | A hostile page on another origin auto-submits a form to `POST /api/share` as bob; expects 403 and no share (threat model T-21) | see `site/verify/test-plan.md` phase 9, P9-51 |
| `manual/word-phase7.ps1`, `manual/ppt-phase7.ps1` | Office add-ins driven over COM | see `site/verify/test-plan.md` phase 7 |
| `manual/word-pictures.ps1`, `manual/ppt-pictures.ps1` | Rich-clip pictures in real Word / PowerPoint | see `site/verify/test-plan.md` phase 7 |
| `manual/print-browser.mjs` | Print-request flow in a real browser (request, approve, spend; clean-print refusal) | see `site/verify/test-plan.md` phase 12, P12-20 to P12-24 |
| `manual/device-admin-browser.mjs` | Admin → Devices enrollment queue in a real browser | see `site/verify/test-plan.md` phase 10 |
| `manual/landing-browser.mjs`, `manual/theme-browser.mjs` | Landing page and console theme checks in a real browser | — |
| `manual/agent-service.ps1` | Device-service harness for the agent service tests | see `agent/README.md` history in `site/history/agent-hardening.md` |
| `vm/linux-browser.ps1` | Disposable Debian + Chromium container (noVNC) with one person's keys installed (`-User bob`, a PEM pair, or a `.p12`) | see `tests/vm/README.md` |
| `vm/windows-vm.ps1` | Disposable Windows 11 VirtualBox VM from your ISO, keys installed at setup, optional `-Msi`. Run end to end 2026-12-10 (MSI not yet) | see `tests/vm/README.md` |

## Running the browser specs

Same self-configuring stack as above, plus Chrome or Edge. First time: `npm install` (it
adds `@playwright/test`).

```sh
npm run test:e2e                      # everything but the lease-lifecycle waits
npm run test:e2e:slow                 # viewer-lifecycle: about 4 minutes
npx playwright test e2e/csrf.spec.ts  # one spec
DRM_CHANNEL=msedge npm run test:e2e   # Edge instead of Chrome
npx playwright show-report e2e-report # after a run: traces and screenshots of failures
```

`DRM_MANAGED=1` + `DRM_SERVER`/`PKI_OUT` work as for the Vitest suite. `viewer-tier-e.mjs` (Edge with the
extension and the protected viewer) stays outside it: it needs a desktop session, the registered
native host and the agent builds.

## Running the Vitest suite

Needs Node >= 24.7 (ML-KEM/ML-DSA) and Docker:

```sh
(cd server && npm ci)     # some suites load the server's own packages and types
cd tests && npm install
npm test            # ~2-3 min first run (PKI build + image build), ~90 s after (test count deliberately not restated here)
npm run test:slow   # + the timed checks P3-13, P3-14, P6-04: ~4 min
```

`api/global-setup.ts` provisions the test stack (via `lib/test-stack.mjs`) and re-invokes
Vitest with its env, then stops early with a clear message if the server, the PKI or the seed
is missing. A few tests call `docker` fine-print (openssl chain checks, the S3 at-rest check,
psql for the renewal and audit-tamper checks) and are skipped when docker isn't available.
Under heavy memory pressure `docker ps` itself can fail, and those tests then skip rather
than fail: check that a run skipped only the expected slow/profile-gated rows. P9-54, P9-63
and P9-64 (`p9-log-shipping.test.ts`) run only when the `opensearch` compose profile is up,
P9-56/P9-57 (`p9-proxy.test.ts`) only when the `proxy` profile is (the test stack includes a
proxy, so they run there), and P9-59 to P9-62 (`p9-kms.test.ts`) only when nuxt-mtls runs with
`KMS_PROVIDER=kmip` (profile `kms`) or `openbao` (profile `openbao`); they test whichever it
is — use `DRM_MANAGED=1` against such a stack for those.
`licenseSignerKey()` in `lib/drm.mjs` fetches the signing certificate from the server
(`GET /api/license/signer`), because with the KMS it isn't the one in `pki/out`.
`DRM_MANAGED=1 DRM_SERVER=https://localhost:443 npm test` runs the whole suite through the
dev passthrough proxy. The tamper test always restores the row it changes.

Every test creates its own content from `manual/fixtures/`, so the suite can run repeatedly
against the same database. It does leave that content behind (see the test plan's "Reset and
cleanup"). Rebuilding the test PKI while keeping the test database leaves stale serials
enrolled — `test-stack.ps1 -Down -Volumes` (or deleting `deploy/data-test` plus deleting
`pki/out-test`) resets both together.

Test names start with the test-plan row ID (`P3-11 ...`), so a failure points at the row that
explains the expected behavior.
