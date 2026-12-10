// POST /api/lease - plan.md §3 step 2, browser side (user mTLS cert).
// All the checks live in utils/lease-core.ts, shared with the agent's
// POST /api/clip/lease - see there.
import { createError, defineEventHandler, readBody } from "h3";
import type { MtlsContext } from "../middleware/mtls";
import { issueLease, validateLeaseFields, type LeaseRequestFields } from "../utils/lease-core";

export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({ statusCode: 401, statusMessage: "a user client certificate is required" });
  }

  const body = await readBody<LeaseRequestFields>(event);
  validateLeaseFields(body);
  return issueLease({ userId: mtls.userId, fingerprint: mtls.fingerprint, channel: "browser" }, body);
});
