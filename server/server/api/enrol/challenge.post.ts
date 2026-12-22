// POST /api/enrol/challenge - step 1 of TPM key attestation: the machine shows
// its endorsement certificate and attestation key, and gets a secret only that
// TPM can open (utils/attestation.ts). Unauthenticated, like the rest of /api/enrol.
import { defineEventHandler, readBody } from "h3";
import { createChallenge } from "../../utils/attestation";

export default defineEventHandler(async (event) => createChallenge(await readBody(event)));
