// GET /api/extension-requests/pending-count - the badge on the Requests link:
// open requests on items the caller made.
import { and, count, eq, isNull } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { content, extensionRequests, printRequests } from "../../db/schema";
import { requireUser } from "../../utils/auth";

/**
 * @module api/extension-requests/pending-count.get
 * GET /api/extension-requests/pending-count - open extension + print
 * requests on items the caller made, for the Requests nav badge. User cert.
 *
 * Called by: refreshPendingRequests() in app/composables/useDrmEvents.ts.
 * @returns `{ pending }`.
 * @throws 401 without a user certificate.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const [row] = await db
    .select({ n: count() })
    .from(extensionRequests)
    .innerJoin(content, eq(content.id, extensionRequests.contentId))
    .where(
      and(
        eq(content.createdBy, caller.userId),
        eq(extensionRequests.status, "pending"),
        isNull(content.deletedAt),
      ),
    );
  const [prints] = await db
    .select({ n: count() })
    .from(printRequests)
    .innerJoin(content, eq(content.id, printRequests.contentId))
    .where(
      and(
        eq(content.createdBy, caller.userId),
        eq(printRequests.status, "pending"),
        isNull(content.deletedAt),
      ),
    );
  return { pending: Number(row?.n ?? 0) + Number(prints?.n ?? 0) };
});
