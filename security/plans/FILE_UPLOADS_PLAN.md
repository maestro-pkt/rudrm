# FILE_UPLOADS Fix Plan

## Changes

No mandatory code changes (PASS). Optional defense-in-depth:

- `server/server/utils/segmenting.ts` — optional format allowlist in `segmentImage()` so standalone
  images must report `metadata.format` in `png`/`jpeg`/`webp`/`gif`.

## New files

None.

## Verification goals

After implementation, ALL of these must be true:

- [x] File type validated by decoding/magic bytes, not filename extension (sharp for images,
      parse5 allowlist for HTML, explicit magic bytes for leak trace)
- [x] Object keys/names are server-generated UUIDs; no client-controlled filenames
- [x] Encrypted blobs stored in a separate internal S3-compatible bucket, not the app origin
- [x] Server-side size limits enforced (Content-Length/body limit, image bytes/pixels/tiles,
      document limits, quotas)
- [x] Certificate uploads reject private keys and verify issuer/EKU/CRL/CN
- [x] Leak-trace upload verified by magic bytes and capped at 20 MB / 40M pixels

## Manual verification (for the human)

- Confirm RustFS bucket `drm-content` is private and RustFS port 9001/9000 are not exposed publicly.
- Optionally add the format allowlist test and reject SVG/TIFF standalone images.
- Verify a chunked (no Content-Length) upload is refused with 411.
