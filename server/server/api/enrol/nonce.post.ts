// POST /api/enrol/nonce {mlDsaSpki} - step 1 of enrolling a new machine. No
// credentials exist yet (see mtls.ts's exemption); a nonce reveals nothing, and
// is bound to the SHA-256 of the key that will sign it.
import { createError, defineEventHandler, readBody } from "h3";
import { issueNonce, NonceCapacityError } from "../../utils/attestation-nonces";
import { isMlDsa65Spki, keyFingerprint } from "../../utils/device-keys";

export default defineEventHandler(async (event) => {
  const body = await readBody<{ mlDsaSpki?: string }>(event);
  if (!isMlDsa65Spki(body?.mlDsaSpki)) {
    throw createError({ statusCode: 400, statusMessage: "mlDsaSpki must be an ML-DSA-65 public key (base64 SPKI)" });
  }
  try {
    return { nonce: issueNonce(keyFingerprint(body.mlDsaSpki), "enrol") };
  } catch (e) {
    if (e instanceof NonceCapacityError) throw createError({ statusCode: 429, statusMessage: "try again shortly" });
    throw e;
  }
});
