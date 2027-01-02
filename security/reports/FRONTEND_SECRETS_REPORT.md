# FRONTEND_SECRETS Security Report

## Status: PASS

## Findings

**Web frontend (`server/app/`)**

- The app is a Nuxt 4 / Vue 3 client. Every network call goes to the **same-origin** `/api/...`
  endpoints via `fetch` or `EventSource` (`/api/session`, `/api/events`, `/api/content`, `/api/lease`,
  `/api/segment`, `/api/annotations`, `/api/print-requests`, `/api/share`, `/api/clip`,
  `/api/license`, `/api/lease/:id/font`, etc.). No browser code calls a third-party service with
  credentials.
- No `NEXT_PUBLIC_`, `VITE_`, or `REACT_APP_` variables exist anywhere in the repo. No `runtimeConfig`
  or `useRuntimeConfig` is used for secrets. `nuxt.config.ts` contains only public UI assets
  (favicon data URL, theme script, OpenVue module).
- `pages/api-docs.vue` loads Swagger UI from the locally installed `swagger-ui-dist` package (no CDN),
  and disables the external validator (`validatorUrl: null`). The spec is static.
- `server/plugins/analytics.ts` injects an optional `ANALYTICS_SCRIPT` configured server-side by an
  administrator; CSP origins are separately configured (`ANALYTICS_ORIGINS`). Not a credential.
- The decrypt worker (`app/workers/decrypt-worker.ts`) and key-holder (`app/utils/key-holder.ts`) keep
  transient keys in memory only; no key material is persisted or bundled.
- Tier E attestation tokens are never relayed into page JS; the browser extension only asks
  `rudrm-agent` to open its protected viewer (`app/utils/drm-extension.ts`).

**Browser extension (`extension/`)**

- `manifest.json` requests only `nativeMessaging` and `storage`, and the content script matches
  `https://*/viewer/*`.
- `background.js` answers only `ping`, `device-status`, and `open-viewer`; it never relays
  attestation tokens or keys to pages. It accepts requests only from this extension's own content
  script on the server origin configured by browser managed policy (or a development-only
  `test-server.json` that `build-package.ps1` excludes). Only `https:` origins accepted.
- `content-bridge.js` validates `event.source === window`, `event.origin === location.origin`, and
  message source/type before relaying; unknown origins get silence.
- `offscreen/` contains only an unused AES-GCM decrypt primitive; not packaged.
- No API keys, tokens, passwords, or certificates are embedded in extension code.

**Office add-ins (`office-addin/`)**

- Native .NET VSTO add-ins, not web add-ins. No client-side HTML/JS with credentials. `ClipStore.cs`
  stores only segment ciphertext and a license; comments explicitly note no keys are present.

**Build outputs**

- Built client bundles under `server/.output` / `.nuxt` / `site/.vitepress/dist` are generated; no
  secret env vars are referenced by client code (none exist).

## What's at risk

No frontend secret exposure found. Residual operational notes:

- If `ANALYTICS_SCRIPT` is configured maliciously it runs in every page; only trusted administrators
  control server environment variables.
- A developer build of the extension may use `test-server.json`; `build-package.ps1` keeps it out of
  packaged builds.

## What's already secure

- All sensitive operations proxy through same-origin server routes; no browser-held secret keys.
- No public env vars at all; server settings remain server-side.
- Extension origin-gated via managed policy and sender checks; tokens kept out of page JS.
- Swagger UI bundled locally with external validator disabled.

## Recommendations

1. (Manual) Keep `test-server.json` out of packaged extension builds (verify `build-package.ps1`
   excludes it) and never set `ANALYTICS_SCRIPT` to untrusted URLs.
2. (Informational) If analytics is ever enabled, ensure `ANALYTICS_ORIGINS` is tightly scoped in the CSP.
