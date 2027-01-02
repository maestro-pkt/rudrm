# ERROR_HANDLING Fix Plan

## Changes

- `server/server/utils/document.ts` — replace `an image couldn't be read: ${e.message}` with a
  generic `an image couldn't be read`.
- `server/server/utils/segmenting.ts` — wrap sharp `metadata()` and tile `extract()` errors in a
  generic `the image couldn't be read` error, keeping only app-owned cap messages.

## New files

None. (Global error handling is provided by h3/Nitro's default handler; no custom handler needed.)

## Verification goals

After implementation, ALL of these must be true:

- [x] Global h3/Nitro error handler catches all unhandled exceptions and returns `"Server Error"`
      (no stack) for sensitive errors
- [x] No stack traces, SQL errors, or file paths returned to clients
- [x] Image decode errors return generic app messages, not raw sharp/libvips errors
- [x] Production image runs with `NODE_ENV=production`; Nitro debug is not enabled
- [x] Full error details are logged server-side only (`console.error`)

## Manual verification (for the human)

- Trigger an unhandled 500 (e.g. duplicate-policy test) and confirm the response body has
  `"message": "Server Error"` with no stack, while logs show details.
- Upload a corrupt image and confirm the 400 message is generic ("couldn't be read").
- Confirm production Compose does not enable the `dev` profile or debug flags.
