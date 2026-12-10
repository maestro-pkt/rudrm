// First real route - mostly exists to prove mtls.ts populated event.context
// correctly. Expand into the real /api/auth surface (plan.md §10) later.
import { defineEventHandler } from "h3";

export default defineEventHandler((event) => {
  return event.context.mtls ?? null;
});
