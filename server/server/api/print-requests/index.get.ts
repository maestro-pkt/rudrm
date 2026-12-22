// GET /api/print-requests[?contentId=...] - incoming: print requests on items
// the caller made; outgoing: the caller's own (optionally for one item, which
// the viewer uses to show where each stands). Metadata and the justification
// only, never content.
import { and, desc, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { defineEventHandler, getQuery } from "h3";
import { db } from "../../db";
import { content, printRequests, users } from "../../db/schema";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";

const LIMIT = 200;

/**
 * @module api/print-requests/index.get
 * GET /api/print-requests[?contentId=...] - incoming (on the caller's items)
 * and outgoing (the caller's own; one item when contentId given, for the
 * viewer's status). User cert. Metadata + justification only, never content.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const q = getQuery(event).contentId;
  const contentId = typeof q === "string" ? assertUuid(q, "contentId") : undefined;
  const requester = alias(users, "requester");
  const base = () =>
    db
      .select({
        id: printRequests.id,
        contentId: printRequests.contentId,
        title: content.title,
        clean: printRequests.clean,
        justification: printRequests.justification,
        status: printRequests.status,
        decidedAt: printRequests.decidedAt,
        usedAt: printRequests.usedAt,
        createdAt: printRequests.createdAt,
        requesterName: requester.displayName,
        requesterEmail: requester.email,
      })
      .from(printRequests)
      .innerJoin(content, eq(content.id, printRequests.contentId))
      .innerJoin(requester, eq(requester.id, printRequests.requestedBy));
  const forItem = contentId ? eq(printRequests.contentId, contentId) : undefined;
  const [incoming, outgoing] = await Promise.all([
    base().where(and(eq(content.createdBy, caller.userId), isNull(content.deletedAt), forItem)).orderBy(desc(printRequests.createdAt)).limit(LIMIT),
    base().where(and(eq(printRequests.requestedBy, caller.userId), isNull(content.deletedAt), forItem)).orderBy(desc(printRequests.createdAt)).limit(LIMIT),
  ]);
  return { incoming, outgoing };
});
