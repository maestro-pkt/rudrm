# XSS Security Report

## Status: PASS

## Findings

**No raw HTML rendering of user content**

- `grep` for `v-html`, `innerHTML`, `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `srcdoc`,
  `document.write` in `server/app` finds only:
  - `EditorRibbon.vue` → `v-html="ICONS[...]"` with static, locally defined SVG icon strings.
  - `DocumentEditor.vue` → `useHead` static `PAGE_STYLE`.
  - `DraftComments.vue` → `useHead` generated CSS selector; the only dynamic part is the comment
    `threadId`, which the server validates to `/^[0-9a-f-]{36}$/i` on creation (no quotes or CSS
    metacharacters possible), so it cannot break out or inject styles/HTML.
  - `viewer/[id].vue`, `script-tools.ts`, `annotator.ts` → `innerHTML = ""` only clears containers.
- All other rendering uses Vue interpolation (`{{ }}`, autoescaped), `textContent`, `value`, or
  DOM APIs (`createElement`, `createElementNS`).

**Document pipeline (`server/server/utils/document.ts` + viewer)**

- Creator HTML is never stored or served. On upload, `segmentDocument()` parses it with `parse5`
  against an allowlist: block/inline tags map to a fixed set of block types and mark flags; `script`,
  `style`, `template`, `iframe`, `object`, `embed`, `svg`, etc. are dropped with their contents;
  inline styles are parsed only for validated values:
  - colors normalized to `#rrggbb` (`color()` accepts only hex or `rgb(n,n,n)` ≤ 255),
  - font size 8–96 px integer,
  - font family only `mono` / `serif` flags,
  - alignment/line-height/indent from a fixed range,
  - links become a bare `"a"` mark (URL/href dropped and never followed by the viewer).
- Linked images are rejected ("images must be uploaded into the document, not linked"); embedded
  `data:` images are decoded, re-encoded to PNG by sharp (drops metadata), tiled and encrypted. The
  server never fetches a creator-named URL.
- The viewer re-creates blocks with `document.createElement`/`textContent` inside closed shadow roots;
  `applyMark()` only uses validated values (`k:`/`h:` hex, `z:` finite number, `f:` mono/serif).
  Footnotes are rendered with `textContent` (`utils/footnotes.ts`).
- Annotations render through DOM APIs and `textContent`; `render.ts` documents that all text is set
  with `textContent` or textarea value.

**Draft editor**

- TipTap/ProseMirror parses content into its schema (no script execution; `injectCSS: false`).
- The `@docs.plus/extension-hyperlink` package includes an XSS/URI gate blocking
  `javascript:`, `vbscript:`, `data:`, `file:`, `blob:` and gates `window.open` before navigation.
- Mermaid diagrams are rendered to SVG, rasterized via `<img>`/canvas to PNG, then uploaded as an
  image (re-encoded server-side); no HTML/SVG is injected into the page as live markup.

**Other client surfaces**

- Extension content script validates `event.source`, `event.origin`, and message fields; it posts
  replies with `location.origin`. It does not render HTML.
- `pages/api-docs.vue` uses locally bundled Swagger UI; the spec is a static JSON file.
- `server/app/utils/score.ts` parses MusicXML with `DOMParser("application/xml")` (no script
  execution) and renders text via `textContent`; score images are rasterized like mermaid.

**CSP**

`server/server/utils/csp.ts` sets `default-src 'self'`, `script-src 'self'` + per-page sha256 hashes
(never `unsafe-inline`), `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'none'`,
`form-action 'none'`; `style-src` allows inline only because the viewer injects a scoped session-font
style. Combined with Vue escaping, this blocks injected scripts as defense-in-depth.

## What's at risk

No XSS vector found. Residual hardening notes:

- `DraftComments.vue` interpolates `threadId` into a `<style>` string; currently safe due to the
  server's UUID regex. Keep that validation if the schema/ID format ever changes.
- Inline `style-src 'unsafe-inline'` is required for the viewer's dynamic session font; scripts remain
  strictly hash-gated.

## What's already secure

- Allowlist HTML parser and no raw HTML storage/serving; links never followed in the viewer.
- Server-side image re-encoding removes active/metadata payloads; linked images refused.
- Viewer renders with `createElement`/`textContent` in closed shadow roots.
- TipTap schema + hyperlink XSS gate in the editor; Vue autoescaping everywhere else.
- Strict CSP with script hashes, no `unsafe-inline` for scripts, object/frame/base/form restrictions.

## Recommendations

1. (Informational) Keep `DraftComments.vue`'s CSS `threadId` interpolation aligned with the server's
   UUID regex; or use `CSS.escape()` for defense-in-depth.
2. (Informational) Keep `document.ts`'s allowlist and mark value validation in sync with any new
   editor feature; any new HTML-producing feature must feed into the viewer's safe renderer.
