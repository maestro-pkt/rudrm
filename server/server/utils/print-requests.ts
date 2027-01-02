/**
 * @module utils/print-requests
 * Print requests (2026-12-16). A viewer asks the item's creator for ONE print,
 * optionally without visible watermarks ("clean"), giving a justification. Approval is
 * spent by /api/print-requests/:id/use when they press Print (status "used");
 * a clean print then needs the un-watermarked image tiles, which
 * /api/segment/:id?clean=1 serves only inside this short window after use and
 * only to the person who used it.
 */
import { and, eq, gt } from "drizzle-orm";
import { db } from "../db";
import { printRequests } from "../db/schema";

/** How long after a clean print is used its un-watermarked tiles may be fetched (2 minutes). */
export const CLEAN_WINDOW_MS = 2 * 60_000;
/** Maximum justification length (characters); checked by api/print-requests/index.post.ts. */
export const MAX_JUSTIFICATION = 500;

/**
 * Whether `userId` may currently fetch clean tiles for `contentId`: they spent
 * an approved clean-print request within CLEAN_WINDOW_MS (async DB read).
 * Called by: api/segment/[id].get.ts, for ?clean=1.
 * @param contentId - the item.
 * @param userId - the person who used the approval.
 */
export async function cleanPrintOpen(
  contentId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: printRequests.id })
    .from(printRequests)
    .where(
      and(
        eq(printRequests.contentId, contentId),
        eq(printRequests.requestedBy, userId),
        eq(printRequests.clean, true),
        eq(printRequests.status, "used"),
        gt(printRequests.usedAt, new Date(Date.now() - CLEAN_WINDOW_MS)),
      ),
    )
    .limit(1);
  return !!row;
}
