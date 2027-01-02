// POST /api/lease - plan.md §3 step 2, browser side (user mTLS cert).
// All the checks live in utils/lease-core.ts, shared with the agent's
// POST /api/clip/lease - see there.
import { createError, defineEventHandler, readBody } from "h3";
import type { MtlsContext } from "../middleware/mtls";
import {
  issueLease,
  validateLeaseFields,
  type LeaseRequestFields,
} from "../utils/lease-core";

/**
 * @module api/lease.post
 * POST /api/lease - browser lease: user cert required (401 otherwise), all
 * checks in utils/lease-core.ts issueLease (shared with POST /api/clip/lease).
 * Renewal is just calling again (optionally with previousLeaseId).
 *
 * Called by: requestLease() in app/pages/viewer/[id].vue, at opening and before each lease ends.
 * @returns issueLease()'s answer: the lease and its segment keys, encrypted to the caller's KEM key.
 * @throws 401 as above, 400 from validateLeaseFields(), and issueLease()'s refusals.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required",
    });
  }

  const body = await readBody<LeaseRequestFields>(event);
  validateLeaseFields(body);
  return issueLease(
    { userId: mtls.userId, fingerprint: mtls.fingerprint, channel: "browser" },
    body,
  );
});
