# FRONTEND_SECRETS Fix Plan

## Changes

No code changes required (PASS).

- `server/app/**` — verified all API calls are same-origin `/api/...`; no embedded credentials.
- `extension/background.js`, `extension/content-bridge.js` — verified origin gating and no key/token relay.
- `office-addin/**` — verified native add-ins hold ciphertext/licenses only, no secrets.
- `server/app/pages/api-docs.vue` — verified local Swagger UI with external validator disabled.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] No secret keys or credentials in any frontend/extension/add-in file
- [x] All sensitive API calls go through same-origin backend routes
- [x] Only public assets are exposed to the browser; no public env vars exist
- [x] Extension only answers its configured https origin and never relays tokens to pages
- [x] Swagger UI loads locally with no external validator request

## Manual verification (for the human)

- Run `extension/build-package.ps1` and confirm `test-server.json` and `offscreen/` are not packaged.
- Inspect a built `.output/public/_nuxt/*` bundle (optional) to confirm no server env values appear.
