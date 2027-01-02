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

/** The body: which enrolled device is about to sign. */
interface NonceRequest {
  deviceId: string;
}

/**
 * @module api/attest/nonce.post
 * POST /api/attest/nonce {deviceId} - step 1 of device attestation: hands
 * out a single-use 60 s nonce (utils/attestation-nonces.ts, capped). No
 * credentials (mtls.ts exemption); a nonce reveals nothing - proof happens
 * in POST /api/attest. 400 missing deviceId, 404 not enrolled, 429 at cap.
 *
 * Called by: attest() in agent/src/attest.rs and DeviceApi::proof() in agent/src/device_api.rs, before
 * every device-signed request.
 * @returns `{ nonce }`.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<NonceRequest>(event);
  if (!body?.deviceId) {
    throw createError({
      statusCode: 400,
      statusMessage: "deviceId is required",
    });
  }
  assertUuid(body.deviceId, "deviceId");

  const [device] = await db
    .select()
    .from(devices)
    .where(eq(devices.id, body.deviceId))
    .limit(1);
  if (!device?.mldsaSpkiDer) {
    throw createError({
      statusCode: 404,
      statusMessage: "device not enrolled",
    });
  }

  try {
    return { nonce: await issueNonce(body.deviceId) };
  } catch (e) {
    if (e instanceof NonceCapacityError)
      throw createError({
        statusCode: 429,
        statusMessage: "try again shortly",
      });
    throw e;
  }
});
