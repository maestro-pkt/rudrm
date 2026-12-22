// POST /api/enroll- step 2: the new machine's signed request (utils/enrollment.ts).
import { defineEventHandler, readBody } from 'h3';
import { handleEnroll } from '../../utils/enrollment';

/**
 * @module api/enroll/index.post
 * POST /api/enroll - step 2: the new machine's signed enrollment request
 * (utils/enrollment.ts handleEnroll). Unauthenticated (enroll exemption): both
 * key halves sign; a valid company machine cert enrolls at once, else the
 * request queues for admin approval. Answers enrolled/pending/rejected.
 */
export default defineEventHandler(async (event) =>
  handleEnroll(await readBody(event)),
);
