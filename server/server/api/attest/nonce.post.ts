// POST /api/attest/nonce - plan.md §6 step 1 of device attestation. No
// mTLS cert required here (see server/middleware/mtls.ts's exemption) -
// a nonce reveals nothing sensitive, so handing one out to any caller
// who names a real deviceId is fine; the actual proof-of-possession
// check happens in POST /api/attest.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { devices } from "../../db/schema";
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

  const [device] = await db.select().from(devices).where(eq(devices.id, body.deviceId)).limit(1);
  if (!device?.mldsaSpkiDer) {
    throw createError({ statusCode: 404, statusMessage: "device not enrolled" });
  }

  try {
    return { nonce: issueNonce(body.deviceId) };
  } catch (e) {
    if (e instanceof NonceCapacityError) throw createError({ statusCode: 429, statusMessage: "try again shortly" });
    throw e;
  }
});
