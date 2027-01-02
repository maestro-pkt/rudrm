// GET /api/extension-requests - the Requests page (2026-12-12).
// incoming: requests on items the caller made, pending first, then newest.
// outgoing: the caller's own requests. Metadata only, never content.
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { content, extensionRequests, shares, users } from "../../db/schema";
import { requireUser } from "../../utils/auth";

/** Most rows returned per list. */
const LIMIT = 200;

/**
 * @module api/extension-requests/index.get
 * GET /api/extension-requests - the Requests page lists: incoming (on the
 * caller's items, pending first) and outgoing (the caller's own). User cert.
 * Metadata only; for share requests the creator sees sharer + range + end.
 *
 * Called by: load() in app/pages/requests.vue.
 * @returns `{ incoming, outgoing }`.
 * @throws 401 without a user certificate.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const requester = alias(users, "requester");
  const owner = alias(users, "owner");

  const cols = {
    id: extensionRequests.id,
    contentId: extensionRequests.contentId,
    title: content.title,
    kind: extensionRequests.kind,
    shareId: extensionRequests.shareId,
    message: extensionRequests.message,
    status: extensionRequests.status,
    extendedUntil: extensionRequests.extendedUntil,
    decidedAt: extensionRequests.decidedAt,
    createdAt: extensionRequests.createdAt,
    itemNotAfter: content.notAfter,
    requesterName: requester.displayName,
    requesterEmail: requester.email,
    ownerName: owner.displayName,
    ownerEmail: owner.email,
  };
  /**
   * The shared select and joins, as a new query for each list to filter.
   * Called by: the two lists below.
   */
  const base = () =>
    db
      .select(cols)
      .from(extensionRequests)
      .innerJoin(content, eq(content.id, extensionRequests.contentId))
      .innerJoin(requester, eq(requester.id, extensionRequests.requestedBy))
      .innerJoin(owner, eq(owner.id, content.createdBy));

  const [incoming, outgoing] = await Promise.all([
    base()
      .where(
        and(eq(content.createdBy, caller.userId), isNull(content.deletedAt)),
      )
      .orderBy(desc(extensionRequests.createdAt))
      .limit(LIMIT),
    base()
      .where(
        and(
          eq(extensionRequests.requestedBy, caller.userId),
          isNull(content.deletedAt),
        ),
      )
      .orderBy(desc(extensionRequests.createdAt))
      .limit(LIMIT),
  ]);

  // For share requests the creator wants to know who passed it on, and how
  // much: the share's own range and its end date.
  const shareIds = [
    ...new Set(incoming.map((r) => r.shareId).filter((x): x is string => !!x)),
  ];
  const shareInfo = new Map<
    string,
    {
      sharedByEmail: string;
      notAfter: Date;
      rangeKind: string;
      start: number | null;
      end: number | null;
    }
  >();
  if (shareIds.length) {
    const sharer = alias(users, "sharer");
    const rows = await db
      .select({
        id: shares.id,
        notAfter: shares.notAfter,
        rangeKind: shares.sourceRangeKind,
        start: shares.sourceRangeStart,
        end: shares.sourceRangeEnd,
        sharedByEmail: sharer.email,
      })
      .from(shares)
      .innerJoin(sharer, eq(sharer.id, shares.sharedBy))
      .where(inArray(shares.id, shareIds));
    for (const r of rows) shareInfo.set(r.id, r);
  }

  /** Sort order: pending first. Array.sort is stable, so newest-first is kept within each half. */
  const pendingFirst = (a: { status: string }, b: { status: string }) =>
    (a.status === "pending" ? 0 : 1) - (b.status === "pending" ? 0 : 1);
  return {
    incoming: incoming
      .map((r) => {
        const s = r.shareId ? shareInfo.get(r.shareId) : undefined;
        return {
          ...r,
          share: s
            ? {
                sharedByEmail: s.sharedByEmail,
                notAfter: s.notAfter,
                range:
                  s.rangeKind === "whole"
                    ? null
                    : { start: s.start, end: s.end },
              }
            : null,
        };
      })
      .sort(pendingFirst),
    outgoing,
  };
});
