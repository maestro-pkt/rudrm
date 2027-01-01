# Automated tests

| Folder | What | How it runs |
|---|---|---|
| `api/` | **Vitest** API integration tests: the scriptable rows of [manual test plan](/verify/test-plan) phases 0–19 (`p1-*`…`p19-*`, incl. hardening `p9-*` with T-numbers, fleet `p10-*`, print `p12-*`, TPM attestation `p13-*`, Outlook `p14-*`; in phase 4 only the CSP check, P4-10, and the session font map, P4-17; the rest is browser-only), against a self-configured test stack | `npm test` here |
| `unit/` | **Vitest** unit tests of the server's pure logic, the decryption worker and the extension. No stack, no Docker | `npm run test:unit` here |
| `e2e/` | **Playwright** browser specs: viewer, viewer lifecycle, creator, annotations, print, extension requests, device admin, cross-site refusal, landing page | `npm run test:e2e` here |
| `lib/drm.mjs` | Shared client: real mTLS requests with the test PKI identities, plus the same client-side crypto the viewer and rudrm-agent do (ML-KEM-1024, HKDF-SHA-384, AES-256-GCM, ML-DSA device signatures) | imported by `api/` and `manual/drm-client.mjs` |
| `manual/drm-client.mjs` | CLI for exploring the API by hand, and for the rows still done by hand | `node tests/manual/drm-client.mjs help` |
| `manual/viewer-browser.mjs` | Tier D viewer in a real Chrome/Edge (Playwright, client cert); text, image or document items | see [manual test plan](/verify/test-plan) P4-00 |
| `manual/viewer-lifecycle.mjs` | The viewer's lease life in Chrome/Edge: SSE revoke, renewal, expiry, refused renewal (about 2.5 minutes) | see [manual test plan](/verify/test-plan) P9-20 |
| `manual/viewer-tier-e.mjs` | Tier E end to end: Edge with the real extension opening rudrm-agent's protected viewer, then the protected viewer itself over CDP (Tier E license, capture exclusion checked by screen capture against a magenta backdrop, renewal, device revoked, navigation pinned). Headed, about 3 minutes; needs the native host registered, debug and release agent builds, and `EnableTestAutomation` | see [manual test plan](/verify/test-plan) P9-25 |
| `manual/capture-window.ps1` | Helper for the above: the backdrop window and a BitBlt capture of a window's rectangle | |
| `manual/remove-dev-registry.ps1` | Removes the dev machine's HKCU test registrations when testing is done: both native-messaging hosts and `EnableTestAutomation`. `-WhatIf` shows what it would remove | |
| `manual/creator-browser.mjs` | The creator & admin console end to end as alice, bob and carol (Playwright) | see [manual test plan](/verify/test-plan) phase 8 |
| `manual/extension-browser.mjs` | Extension requests: bob asks, alice's badge appears live, alice approves, bob's inbox reopens (Playwright) | see [manual test plan](/verify/test-plan) phase 5, P5-29 to P5-31 |
| `manual/csrf-browser.mjs` | A hostile page on another origin auto-submits a form to `POST /api/share` as bob; expects 403 and no share (threat model T-21) | see [manual test plan](/verify/test-plan) phase 9, P9-51 |
| `manual/word-phase7.ps1`, `manual/ppt-phase7.ps1` | Office add-ins driven over COM | see [manual test plan](/verify/test-plan) phase 7 |
| `manual/word-pictures.ps1`, `manual/ppt-pictures.ps1` | Rich-clip pictures in real Word / PowerPoint | see [manual test plan](/verify/test-plan) phase 7 |
| `manual/print-browser.mjs` | Print requests end to end in Chrome/Edge (request, approve, spend, clean-print refusal) | see [manual test plan](/verify/test-plan) phase 12, P12-20 to P12-24 |
| `vm/linux-browser.ps1` | Disposable Debian + Chromium container (noVNC) with one person's keys installed (`-User bob`, a PEM pair, or a `.p12`) | see `tests/vm/README.md` |
| `vm/windows-vm.ps1` | Disposable Windows 11 VirtualBox VM from your ISO, keys installed at setup, optional `-Msi`. Run end to end 2026-12-10 (MSI not yet) | see `tests/vm/README.md` |

## Running the Vitest suite

Needs Node >= 24.7 (ML-KEM/ML-DSA) and Docker. The suites **provision their own `rudrm-test`
stack and test PKI** (`pki/out-test`), so nothing has to be built or started first:

```sh
cd tests && npm install
npm test            # Vitest API suite against its own stack (see tests/README.md)
npm run test:slow   # + the timed checks P3-13, P3-14, P6-04: ~4 min
npm run test:unit   # pure unit tests, no stack
```

With `DRM_MANAGED=1` the suite uses a stack you started yourself, and `api/global-setup.ts` stops
early with a clear message if its PKI or server is missing. A few
tests call `docker` (openssl chain checks, the S3 at-rest check, psql for the renewal and
audit-tamper checks) and are skipped when docker isn't available. Under heavy memory pressure
`docker ps` itself can fail, and those tests then skip rather than fail: check that a run
skipped only the 3 slow tests. P9-54, P9-63 and P9-64 (`p9-log-shipping.test.ts`) run only when the `opensearch`
compose profile is up, and P9-59 to P9-62
(`p9-kms.test.ts`) only when nuxt-mtls runs with `KMS_PROVIDER=kmip` (profile `kms`) or
`openbao` (profile `openbao`); they test whichever it is.
`licenseSignerKey()` in `lib/drm.mjs` fetches the signing certificate from the server
(`GET /api/license/signer`), because with the KMS it isn't the one in `pki/out`.
`DRM_MANAGED=1 DRM_SERVER=https://localhost:443 npm test` runs the whole suite through the passthrough proxy. The tamper test
always restores the row it changes.

Every test creates its own content from `manual/fixtures/`, so the suite can run repeatedly
against the same database. It does leave that content behind (see the test plan's "Reset and
cleanup").

Test names start with the test-plan row ID (`P3-11 ...`), so a failure points at the row that
explains the expected behavior.
