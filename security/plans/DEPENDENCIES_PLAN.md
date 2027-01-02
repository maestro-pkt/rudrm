# DEPENDENCIES Fix Plan

## Changes

- `server/package.json` — pin every dependency/devDependency to the exact locked version; pin
  overrides to exact versions (`vite: 8.4.1`, `tar: 8.2.5`).
- `server/package-lock.json` — updated by `npm audit fix` (node-forge 1.7.0) and override install
  (tar 8.2.5); root dependency entries synced to exact pins.
- `docs/presentation/package.json` — pin all deps exact; add override `image-size: 2.4.0`.
- `docs/presentation/package-lock.json` — regenerated with override; image-size 2.4.0.
- `package.json`, `tests/package.json`, `mcp/package.json`, `site/package.json` — pin all
  dependencies/devDependencies to exact locked versions (and `site` override vite 6.4.6).
- `package-lock.json`, `tests/package-lock.json`, `mcp/package-lock.json`, `site/package-lock.json`
  — root dependency entries synced to the exact pins.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] Exact versions pinned in every package.json (no `^`, `~`, or `@latest`)
- [x] Overrides pinned to exact versions (`vite`, `tar`, `image-size`)
- [x] Lock files committed for all packages and synced with package.json
- [x] `npm ci --dry-run` succeeds in root, server, tests, mcp, site, docs/presentation
- [x] `npm audit` shows no critical or high vulnerabilities (server: 0 high/critical, 15 moderate;
      tests: 4 moderate; site: 2 low; mcp/root/presentation: 0)
- [x] `server` uses `node-forge` 1.7.0 and `tar` 8.2.5; `docs/presentation` uses `image-size` 2.4.0
- [x] `tar` loads and `pptxgenjs` image embedding works with the overrides
- [x] Every direct dependency exists on the npm registry with normal history/downloads

## Manual verification (for the human)

- Run `npm run build` in `server/` (or the Docker build) once in CI to confirm the `tar` override
  does not affect the Nuxt/Nitro build; run the test stack.
- Optionally run `npm run build` in `docs/presentation/` to regenerate the deck and confirm output.
- Set up a periodic `npm audit` / `cargo audit` check; update `nuxt`/`drizzle-kit` when fixes for the
  remaining moderate advisories are available.
- Regenerate SBOMs under `docs/sbom/` if needed for release documentation.
