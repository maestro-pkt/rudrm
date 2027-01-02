# FILE_UPLOADS Security Report

## Status: PASS

## Findings

RUDRM has no multipart/form-data upload endpoint. Files enter through JSON content routes and
certificate enrollment, plus an admin leak-trace image. Each path validates content server-side.

**Content uploads (`POST /api/content`, `PUT /api/content/:id/body`)**

- Request bodies are JSON only (enforced by `middleware/cross-site.ts` for browser requests;
  `middleware/body-limit.ts` enforces `Content-Length` and route limits: 48 MB for content create,
  1 MB default, 48 MB for large draft updates, 28 MB for leak trace; chunked/unknown-length bodies
  are refused 411).
- Image type is **decoded by content with `sharp`** (`utils/segmenting.ts` `sharp(image).metadata()`
  - `extract().toBuffer()`), not by filename/extension. Unreadable/unsupported data is rejected with
  400. Embedded document images (`utils/document.ts`) are decoded and **re-encoded to PNG** by sharp
       (dropping metadata) before tiling.
- Linked images (`http:`, `https:`, etc.) are explicitly rejected: "images must be uploaded into the
  document, not linked"; the server never fetches a creator-named URL.
- Sizes are capped server-side: `DOC_LIMITS.maxHtmlBytes` 40 MB, `maxImageBytes` 15 MB,
  `maxImages` 500, pixel caps (`CONTENT_IMAGE_MAX_PIXELS` default 40,000,000), tile caps
  (`CONTENT_IMAGE_MAX_TILES` default 1000), total pixels/tiles, plus per-creator item/byte quotas
  (`CONTENT_QUOTA_MAX_ITEMS`, `CONTENT_QUOTA_MAX_BYTES`).
- Blobs are encrypted (AES-256-GCM per segment DEK, wrapped by KMS) before storage.
- Object keys are server-generated UUIDs: `content/<randomUUID>/segments/<index>` (create) or
  `content/<contentId>/<randomUUID>/<index>` (new version). No user-supplied filename or path is
  used. Content type is stored from parsed content, not from a filename.
- Storage is a separate internal S3-compatible service (RustFS bucket `drm-content`), not served on
  the app origin; blobs are only fetched through authenticated lease-checked API routes
  (`GET /api/segment/:id`, `GET /api/clip/redeem`), never as static files.

**Document HTML upload**

- `utils/document.ts` parses HTML with `parse5` under a strict allowlist (see XSS report): block and
  inline tags mapped to fixed types, script/style/iframe/svg/etc. dropped with contents, styles
  validated, links stripped of URLs, images re-encoded. The original HTML is never stored or served.

**Leak-trace picture (`POST /api/admin/leaks/trace`)**

- Admin-only; body limit 28 MB; `TRACE_LIMITS.imageBytes` (20 MB) enforced after base64 decode;
  magic bytes checked explicitly for PNG (`89 50 4E 47...`), JPEG (`FF D8 FF`), or WebP
  (`RIFF....WEBP`); pixel cap 40,000,000; one trace at a time (429). Image is processed in-process
  and not stored.

**Certificate uploads (`/api/me/certs`, `/api/admin/users/:id/certs`, service certs)**

- PEM text, exactly one `CERTIFICATE` block, rejects any upload containing `PRIVATE KEY`, parses
  with `X509Certificate`, requires a user/service CA issuer, non-CA cert, `clientAuth` EKU, valid
  dates, not revoked (CRL), CN matching the person/service, and rejects duplicates. Private keys
  are never stored.

**MCP file submission helper (`mcp/files.mjs`)**

- Only files inside `RUDRM_SUBMIT_DIR` (realpath resolved, symlink-escape checked via `relative`),
  allowlisted extensions, max 30 MB. Runs on the operator's machine, not server-side.

## What's at risk

No upload weakness found. Residual notes:

- Standalone image uploads accept any raster/vector format `sharp` can decode (not just PNG/JPEG/
  WebP/GIF); output is encrypted tiles drawn to canvas/`img`, never executed as HTML/SVG, and
  document images are re-encoded to PNG. Consider an explicit format allowlist for defense-in-depth.
- Body-size limits rely on `Content-Length` (chunked uploads are refused 411, so streams cannot
  bypass the cap).

## What's already secure

- Server-side type detection by decoding/magic bytes, not extensions; HTML allowlist parsing.
- Server-generated UUID object keys; ciphertext stored in a private internal object store.
- Multiple layered size limits (body, document, image bytes/pixels/tiles, quotas).
- Private keys refused in certificate uploads; CA/CRL/EKU checks enforced.

## Recommendations

1. (Low, optional) Add an explicit `metadata.format` allowlist (`png`, `jpeg`, `webp`, `gif`) in
   `segmentImage()` for standalone images and reject SVG/TIFF inputs.
2. (Manual) Keep RustFS and its console port (`9001`) unpublished on untrusted networks; keep the
   bucket private.
3. (Informational) Keep `RUDRM_SUBMIT_DIR` restricted to a dedicated folder when using the MCP server.
