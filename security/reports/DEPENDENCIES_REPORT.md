# DEPENDENCIES Security Report

## Status: MEDIUM (fixed) — 2 high + 2 high vulnerabilities remediated; no critical/high remain

## Findings

**Manifests and lock files**

- Lock files are committed for every JS package: root `package-lock.json`, `server/`, `tests/`,
  `mcp/`, `site/`, `docs/presentation/`; Rust `agent/Cargo.lock`; .NET test packages
  `office-addin/Rudrm.Office.AddIns.Tests/packages.lock.json`. All use lockfile v3 / Cargo.lock.
- **All package.json dependency specifiers used `^` ranges (not exact pins)** and
  `server/package.json` had `"overrides": { "vite": "npm:rolldown-vite@latest" }` — a moving
  `@latest` tag. `site/package.json` override used `"vite": "^6.4.6"`. `@typescript/native` used
  `npm:typescript@^7.1.2`.
- `server/Dockerfile` / `deploy` build via `npm ci` from the lock; but unpinned `package.json`
  allows resolution drift on fresh installs and `@latest` is a supply-chain risk.

**Known vulnerabilities (npm audit before fix)**

- `server/`: **2 high**, 15 moderate (all transitive):
  - `node-forge` 1.4.4 (high advisories incl. certificate verification bypass) via
    `nuxt → @nuxt/nitro-server → nitropack → listhen → node-forge`.
  - `tar` 7.5.24 (high advisories: symlink/path containment bypass, DoS) via
    `nuxt → @nuxt/nitro-server → nitropack → @vercel/nft → @mapbox/node-pre-gyp → tar`.
- `docs/presentation/`: **2 high** — `pptxgenjs` 4.0.1 → `image-size` 1.2.1 DoS advisories.
- `tests/`: 4 moderate; `site/`: 2 low; `mcp/`, root: 0.

**Dependency legitimacy**

All direct packages were checked against the npm registry for existence, history, repository, and
download counts. No typosquat/suspicious package found; packages are established or documented
project packages (`@openvue/*`, `@openuxkit/*` are the project's OpenVue fork with 5k–65k
monthly downloads and GitHub repos; `@docs.plus/extension-*` 7k–11k/month since 2023; `pele` 13M;
`tsrs` 69M; `tiptap-track-changes` 19k/month; `wawoff2` 10M; `verovio` 184k; `sharp`, `nuxt`,
`@tiptap/*`, `@modelcontextprotocol/sdk`, etc. are well-established).

**Fixed**

- `server/`:
  - Ran `npm audit fix` → `node-forge` 1.4.4 → 1.7.0.
  - Added exact override `"tar": "8.2.5"` (fixes all tar high advisories); verified `tar` loads and
    exports `x`/`c`/`t`, and `npm ci --dry-run` passes.
  - Pinned override `"vite": "8.4.1"` (replaces `npm:rolldown-vite@latest`).
- `docs/presentation/`:
  - Added override `"image-size": "2.4.0"`; verified `pptxgenjs` 4.0.1 still creates a slide and
    embeds a sharp-generated PNG (`writeFile` succeeded).
- **Pinned every dependency/devDependency/optionalDependency in all six package.json files to the
  exact version in its lock file** (no `^`/`~`/`latest` remain), updated each lock's root entry to
  match, and verified `npm ci --dry-run` succeeds in root, `server`, `tests`, `mcp`, `site`, and
  `docs/presentation`.
- Final `npm audit`:
  - `server`: 15 moderate, **0 high, 0 critical** (11 moderate with `--omit=dev`)
  - `tests`: 4 moderate, 0 high/critical
  - `mcp`: 0; `site`: 2 low, 0 high/critical; `docs/presentation`: 0; root: 0.

**Remaining moderate/low advisories (informational)**

- `server`: transitive dev/build-time packages under `nuxt`/`nitropack`/`drizzle-kit`
  (`minimatch`, `esbuild`, `archiver`, `readdir-glob`); audit's suggested fix is a breaking
  downgrade of `nuxt` (4.1.3), not appropriate. Not runtime-exposed to untrusted input in the
  deployed server.
- `tests`: test-only dev dependencies (`happy-dom`/`vitest` transitive moderates).
- `site`: low advisories in VitePress/mermaid docs toolchain only.

## What's at risk

Before the fix: `node-forge` 1.4.4 in the Nuxt/Nitro toolchain had high certificate-verification
bypass advisories; `tar` 7.5.24 had high symlink/path-containment and DoS advisories (build-time
dependency of `@mapbox/node-pre-gyp` via `@vercel/nft`); `image-size` 1.2.1 in the docs presentation
builder had high infinite-loop DoS advisories; unpinned `^`/`@latest` deps could resolve to future
unreviewed versions on fresh installs.

## What's already secure

- Lock files committed for all ecosystems; `npm ci` used in builds.
- No critical/high vulnerabilities remain after upgrades/overrides; remaining advisories are
  moderate/low in build/test/doc tooling.
- All dependencies verified legitimate on the official npm registry with real history/downloads.
- `server/.dockerignore`/`Dockerfile` build from committed lock; `scarfSettings.enabled=false`
  disables Scarf telemetry install script.

## Recommendations

1. (Manual) Re-run `npm audit` in `server`, `tests`, `site`, `docs/presentation` periodically (CI
   job optional) and update when Nuxt/drizzle-kit release fixes for the remaining moderates.
2. (Manual) Re-run `cargo audit` / `dotnet list package --vulnerable` in environments with those
   toolchains (Cargo.lock and NuGet lock are committed; no JS tooling for those).
3. (Informational) Regenerate `docs/sbom/*` after dependency version changes if SBOM accuracy is
   required for a release.
