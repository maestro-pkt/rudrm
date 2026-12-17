// Print requests (2026-12-16). A viewer asks the item's creator for ONE print,
// optionally without watermarks ("clean"), giving a justification. Approval is
// spent by /api/print-requests/:id/use when they press Print (status "used");
// a clean print then needs the un-watermarked image tiles, which
// /api/segment/:id?clean=1 serves only inside this short window after use and
// only to the person who used it.
import { and, eq, gt } from "drizzle-orm";
import { db } from "../db";
import { printRequests } from "../db/schema";

export const CLEAN_WINDOW_MS = 2 * 60_000;
export const MAX_JUSTIFICATION = 500;

export async function cleanPrintOpen(contentId: string, userId: string): Promise<boolean> {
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
