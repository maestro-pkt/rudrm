import { defineEventHandler, readBody } from "h3";
import { parseChanges, saveChanges } from "../../utils/annotations";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";
import { requireLiveLease } from "../../utils/live-lease";

/** A half-written note is still saved this long after the view ends. The answer holds nothing protected. */
const LATE_SAVE_MS = 2 * 60e3;

/**
 * @module api/annotations/index.post
 * POST /api/annotations { leaseId, put, remove } - saves changes to the
 * caller's own annotations (utils/annotations.ts). The text arrives over TLS
 * and is encrypted here, like POST /api/content. An empty save only answers
 * how long the annotations are kept. 403 when the tier's rules don't allow
 * annotating, 404 once the item is deleted.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const body = await readBody(event);
  const { license, segmentIds } = await requireLiveLease(caller, assertUuid(body?.leaseId, "leaseId"), LATE_SAVE_MS);
  return saveChanges(license.contentId, caller.userId, license.tier, parseChanges(body, segmentIds));
});
