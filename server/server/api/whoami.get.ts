// First real route - mostly exists to prove mtls.ts populated event.context
// correctly. Expand into the real /api/auth surface (plan.md §10) later.
import { defineEventHandler } from "h3";

/**
 * @module api/whoami.get
 * GET /api/whoami - diagnostic: echoes the mtls context middleware/mtls.ts
 * established (fingerprint/owner). Needs a cert like every non-public route.
 */
export default defineEventHandler((event) => {
  return event.context.mtls ?? null;
});
