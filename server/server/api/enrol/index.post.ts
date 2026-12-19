// POST /api/enroll- step 2: the new machine's signed request (utils/enrolment.ts).
import { defineEventHandler, readBody } from 'h3';
import { handleEnroll } from '../../utils/enrolment';

export default defineEventHandler(async (event) =>
  handleEnrol(await readBody(event)),
);
