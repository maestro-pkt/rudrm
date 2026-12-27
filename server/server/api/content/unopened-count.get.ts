// GET /api/content/unopened-count - the badge on "Shared with me".
import { defineEventHandler } from "h3";
import { requireUser } from "../../utils/auth";
import { unopenedContentIds } from "../../utils/unopened";

/**
 * @module api/content/unopened-count.get
 * Called by: refreshUnopened() in app/composables/useDrmEvents.ts.
 * @returns `{ count }`, items the caller can open and never has.
 * @throws 401 without a user certificate.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  return { count: (await unopenedContentIds(caller.userId)).size };
});
