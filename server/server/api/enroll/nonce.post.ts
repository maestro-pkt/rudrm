// POST /api/enroll/nonce {mlDsaSpki} - step 1 of enrolling a new machine. No
// credentials exist yet (see mtls.ts's exemption); a nonce reveals nothing, and
// is bound to the SHA-256 of the key that will sign it.
import { createError, defineEventHandler, readBody } from "h3";
import { issueNonce, NonceCapacityError } from "../../utils/attestation-nonces";
import { isMlDsa87Spki, keyFingerprint } from "../../utils/device-keys";

/**
 * @module api/enroll/nonce.post
 * POST /api/enroll/nonce {mlDsaSpki} - step 1 of enrolling a new machine: a
 * single-use 60 s nonce bound to the SHA-256 of the key that will sign it
 * (utils/attestation-nonces.ts enroll pool). No credentials yet (mtls.ts
 * exemption); a nonce reveals nothing. 400 bad key, 429 at pool cap.
 *
 * Called by: run_once() in agent/src/enroll_client.rs.
 * @returns `{ nonce }`.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<{ mlDsaSpki?: string }>(event);
  if (!isMlDsa87Spki(body?.mlDsaSpki)) {
    throw createError({
      statusCode: 400,
      statusMessage: "mlDsaSpki must be an ML-DSA-87 public key (base64 SPKI)",
    });
  }
  try {
    return {
      nonce: await issueNonce(keyFingerprint(body.mlDsaSpki), "enroll"),
    };
  } catch (e) {
    if (e instanceof NonceCapacityError)
      throw createError({
        statusCode: 429,
        statusMessage: "try again shortly",
      });
    throw e;
  }
});
