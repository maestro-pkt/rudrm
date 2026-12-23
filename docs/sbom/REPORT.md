# RUDRM SBOM vulnerability report, 2026-12-22

> **Dated snapshot (2026-12-22), not live guidance.** Counts below describe that scan of
> `main@4d2f37a` plus the then-uncommitted tree; there is no regeneration script in this
> repo, so re-scan before acting on any count. The two CycloneDX files beside this report
> are the evidence artifacts. Current security status lives in
> `site/security/threat-model.md`.

Source: `main` at 4d2f37a plus the uncommitted working tree. Scanners: Trivy 0.77.0 (database of 2026-12-21), `npm audit`, `cargo audit`, `dotnet list package --vulnerable`, CISA KEV catalog.

SBOMs (CycloneDX): `rudrm-source.cdx.json` (lockfiles), `rudrm-image-1.0.3.cdx.json` (release image).

## Result

No finding was shown to be exploitable in the running product. This comes from reading versions, dependents and configuration, not from exploit testing.

| Area | Components | Findings |
|---|---|---|
| Rust agent | 218 crates | No vulnerabilities. `serde`, `serde_core`, `serde_derive` 1.0.229 are yanked |
| Office add-ins (.NET) | 3 projects | None (`Rudrm.Word` and `Rudrm.PowerPoint` were not scanned) |
| `server` | 727 packages, 19 direct | 26 after the fix (was 27) |
| `site` | 3 direct | 1 after the fix (was 11) |
| `docs/presentation` | 55 packages, 5 direct | 2 |
| `tests` | 77 packages, 4 direct | None |
| Release image 1.0.3 | 931 packages | 4 critical, 137 high, 228 medium, 118 low |

## Fix first

1. **Fixed: `vite` in `site`, CVE-2026-140097** (critical, known exploited). An override in `site/package.json` moves VitePress from Vite 5.4.21 to 6.4.6. `npm run docs:build` passes; `docs:dev` was not tried. VitePress 1.6.4 declares Vite 5, so remove the override when a VitePress release moves past it.
2. **Fixed: `drizzle-orm`, CVE-2026-39356** (high). Upgraded from 0.44.7 to 0.45.4. Unit tests (125) and API tests (223 passed, 14 skipped for optional profiles) pass.
3. **Open: rebuild the release image** with `docker build --pull` and an `apt-get upgrade` step. 18 of the 30 critical and high Debian findings have fixes. Image 1.0.3 still ships the old `drizzle-orm`.

The findings below and the image SBOM are from the first scan.

## Lower priority

| Finding | Why it is low |
|---|---|
| `tar` 7.5.24, 21 advisories (most high) | Comes from `nuxt` > `nitropack` > `@vercel/nft` > `node-pre-gyp`; used when installing and building, not on uploads. Fix needs an override to 8.x |
| Go standard library in the image's two `esbuild` binaries (65 critical and high) | Build tool; serves no TLS |
| `minimatch` 10.2.6 | Build-time globbing |
| `quill` 2.0.3: CVE-2025-15056, XSS in HTML export | The OpenVue editor does call `getSemanticHTML()`. The server re-parses documents against an allowlist (`server/server/utils/document.ts`). No fixed version |
| `esbuild` 0.18.20 (server) | Dev-server issue only |
| `katex` 0.16.47 | Docs site only |
| `image-size` 1.2.1, two high | Presentation build, on our own images |
| `zlib1g` CVE-2023-45853, critical, Debian will not fix | The flaw is in minizip, which this package does not build |

The release image ships dev dependencies (`npm ci`, and `db:migrate` uses them). Dropping them would remove the `esbuild` findings but needs another way to run migrations.

## Third-party images

Critical/high counts. These are upstream builds, so the fix is a newer tag.

| Image | Critical | High |
|---|---|---|
| opensearch-dashboards 3.10.0 | 2 | 87 |
| nginx 1.29.8-alpine | 1 | 77 |
| opensearch 3.10.1 | 0 | 55 |
| postgres 17-alpine | 1 | 51 |
| openbao 2.7.3 | 0 | 21 |
| aws-cli latest | 0 | 19 |
| rustfs latest | 0 | 13 |
| vector 0.63.0-alpine | 0 | 13 |
| curl latest | 0 | 7 |
| alpine/openssl latest | 0 | 3 |

- **nginx** is the front door. It carries two known-exploited library CVEs: `brotli-libs` (CVE-2026-111497) and `libxslt` (CVE-2026-125350). The repo's proxy config loads neither module. Move to a newer nginx tag anyway.
- The `postgres` critical is in `gosu` (Go `crypto/tls`), which makes no TLS connections. The dashboards critical (`cross-spawn`) is a Windows-only injection in a Linux container.
- `rustfs`, `aws-cli`, `curl` and `alpine/openssl` use `latest`, so this result does not describe the next pull. Pin them.

## Licenses

`node-forge` and `jszip` offer GPL as one of two choices (use BSD or MIT). `sharp`'s libvips is LGPL-3.0 and ships in the server image. `lightningcss` is MPL-2.0 (build tool). `khroma` 2.1.0 declares no license in the lockfile (docs site, dev).

## Not covered

- **Runtimes installed outside a package manager**: Node 24.23.0, the nginx and PostgreSQL servers, and the RustFS and Vector binaries. No advisory check was run for them; compare with each project's security page.
- **Cosmian KMS 5.30.0**: Trivy found no packages, so it is unscanned.
- **Windows components**: WebView2 runtime, .NET Framework, VSTO runtime, and the built MSI.
- No second SBOM scanner (Grype is not installed) and no dependency-centrality risk scores.
