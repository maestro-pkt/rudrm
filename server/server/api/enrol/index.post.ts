// POST /api/enroll- step 2: the new machine's signed request (utils/enrolment.ts).
import { defineEventHandler, readBody } from 'h3';
import { handleEnroll } from '../../utils/enrolment';

/**
 * @module api/enrol/index.post
 * POST /api/enrol - step 2: the new machine's signed enrolment request
 * (utils/enrolment.ts handleEnrol). Unauthenticated (enrol exemption): both
 * key halves sign; a valid company machine cert enrols at once, else the
 * request queues for admin approval. Answers enrolled/pending/rejected.
 */
export default defineEventHandler(async (event) =>
  handleEnrol(await readBody(event)),
);
