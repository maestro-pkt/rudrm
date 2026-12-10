// POST /api/attest/nonce - plan.md §6 step 1 of device attestation. No
// mTLS cert required here (see server/middleware/mtls.ts's exemption) -
// a nonce reveals nothing sensitive, so handing one out to any caller
// who names a real deviceId is fine; the actual proof-of-possession
// check happens in POST /api/attest.
import { and, eq, isNull } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { certs } from "../../db/schema";
import { issueNonce, NonceCapacityError } from "../../utils/attestation-nonces";
import { assertUuid } from "../../utils/ids";

interface NonceRequest {
  deviceId: string;
}

export default defineEventHandler(async (event) => {
  const body = await readBody<NonceRequest>(event);
  if (!body?.deviceId) {
    throw createError({ statusCode: 400, statusMessage: "deviceId is required" });
  }
  assertUuid(body.deviceId, "deviceId");

  const [certRow] = await db
    .select()
    .from(certs)
    .where(
      and(
        eq(certs.ownerType, "device"),
        eq(certs.ownerId, body.deviceId),
        eq(certs.hierarchy, "pq"),
        isNull(certs.revokedAt),
      ),
    )
    .limit(1);
  if (!certRow) {
    throw createError({ statusCode: 404, statusMessage: "device not enrolled" });
  }

  try {
    return { nonce: issueNonce(body.deviceId) };
  } catch (e) {
    if (e instanceof NonceCapacityError) throw createError({ statusCode: 429, statusMessage: "try again shortly" });
    throw e;
  }
});
