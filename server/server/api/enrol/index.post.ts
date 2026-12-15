// POST /api/enrol - step 2: the new machine's signed request (utils/enrolment.ts).
import { defineEventHandler, readBody } from "h3";
import { handleEnrol } from "../../utils/enrolment";

export default defineEventHandler(async (event) => handleEnrol(await readBody(event)));
