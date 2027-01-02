// POST /api/enroll/challenge - step 1 of TPM key attestation: the machine shows
// its endorsement certificate and attestation key, and gets a secret only that
// TPM can open (utils/attestation.ts). Unauthenticated, like the rest of /api/enroll.
import { defineEventHandler, readBody } from "h3";
import { createChallenge } from "../../utils/attestation";

/**
 * @module api/enroll/challenge.post
 * POST /api/enroll/challenge - TPM-attestation step 1: the machine shows its
 * EK cert + attestation key and gets a MakeCredential secret only that TPM
 * can open (utils/attestation.ts createChallenge). Unauthenticated (enroll
 * exemption). 400 bad body, 429 at challenge cap; refused EK/AK answers {reason}.
 *
 * Called by: attestation() in agent/src/enroll_client.rs, before POST /api/enroll.
 */
export default defineEventHandler(async (event) =>
  createChallenge(await readBody(event)),
);
