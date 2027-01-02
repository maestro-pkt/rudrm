# XSS Fix Plan

## Changes

No code changes required (PASS).

- `server/server/utils/document.ts` — verified allowlist parsing, validated mark/style values, rejected linked images, sharp re-encode.
- `server/app/pages/viewer/[id].vue` — verified DOM creation with `textContent` and validated mark application.
- `server/app/components/EditorRibbon.vue` — verified `v-html` only uses static `ICONS`.
- `server/app/components/DraftComments.vue` — verified CSS interpolation only uses server-validated UUID thread IDs.
- `server/server/utils/csp.ts` — verified strict CSP with per-page script hashes.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] No `v-html`/`innerHTML` with unsanitized user content (only static icons/styles/clearing)
- [x] User HTML is parsed server-side against an allowlist and never served raw
- [x] Viewer renders decrypted content via `createElement`/`textContent` with validated styles
- [x] Footnote and annotation text set with `textContent`
- [x] Editor hyperlink gate blocks `javascript:`/`data:`/`vbscript:`/`file:`/`blob:` URLs
- [x] Images are re-encoded server-side; linked images are rejected
- [x] CSP has no `unsafe-inline` for scripts; uses per-page sha256 hashes

## Manual verification (for the human)

- Run the browser e2e tests for the viewer/editor (`tests/e2e/`) against a test stack.
- Try uploading a document containing `<script>`/`onerror` attributes and confirm only text/allowed blocks survive.
- Confirm the CSP blocks inline script injection in DevTools console.
