// POST /api/enroll- step 2: the new machine's signed request (utils/enrollment.ts).
import { defineEventHandler, readBody } from 'h3';
import { handleEnroll } from '../../utils/enrollment';

/**
 * @module api/enroll/index.post
 * POST /api/enroll - step 2: the new machine's signed enrollment request
 * (utils/enrollment.ts handleEnroll). Unauthenticated (enroll exemption): both
 * key halves sign; a valid company machine cert enrolls at once, else the
 * request queues for admin approval. Answers enrolled/pending/rejected.
 *
 * Called by: run_once() in agent/src/enroll_client.rs, from the device service.
 * @returns an EnrollReply (utils/enrollment.ts): `status`, with deviceId, or code and reason.
 * @throws 400/401/404 from handleEnroll() for malformed input, a bad signature or a spent nonce.
 */
export default defineEventHandler(async (event) =>
  handleEnroll(await readBody(event)),
);
