// First real route - mostly exists to prove mtls.ts populated event.context
// correctly. Pages use /api/session instead.
import { defineEventHandler } from "h3";

/**
 * @module api/whoami.get
 * GET /api/whoami - diagnostic: echoes the mtls context middleware/mtls.ts
 * established (fingerprint/owner). Needs a cert like every non-public route.
 *
 * Called by: the API tests and tests/manual/drm-client.mjs; no page uses it.
 * @returns the MtlsContext, for a person or a device.
 */
export default defineEventHandler((event) => {
  return event.context.mtls ?? null;
});
