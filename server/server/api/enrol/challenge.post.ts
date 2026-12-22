// POST /api/enrol/challenge - step 1 of TPM key attestation: the machine shows
// its endorsement certificate and attestation key, and gets a secret only that
// TPM can open (utils/attestation.ts). Unauthenticated, like the rest of /api/enrol.
import { defineEventHandler, readBody } from "h3";
import { createChallenge } from "../../utils/attestation";

/**
 * @module api/enrol/challenge.post
 * POST /api/enrol/challenge - TPM-attestation step 1: the machine shows its
 * EK cert + attestation key and gets a MakeCredential secret only that TPM
 * can open (utils/attestation.ts createChallenge). Unauthenticated (enrol
 * exemption). 400 bad body, 429 at challenge cap; refused EK/AK answers {reason}.
 */
export default defineEventHandler(async (event) => createChallenge(await readBody(event)));
