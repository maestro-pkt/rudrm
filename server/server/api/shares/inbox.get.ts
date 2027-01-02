// GET /api/shares/inbox - plan.md §8: "The recipient sees the share in an
// inbox ... and sees the context note next to the snippet." Status is
// reported rather than silently filtered (an expired/revoked share still
// shows up, just flagged) so a recipient isn't left wondering where a
// share went.
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { createError, defineEventHandler } from "h3";
import { db } from "../../db";
import { content, shares, users } from "../../db/schema";
import type { MtlsContext } from "../../middleware/mtls";
import { layersKeptUntil } from "../../utils/annotations";
import { pageParams } from "../../utils/paging";
import { latestRequestsBy } from "../../utils/extensions";
import { unopenedContentIds } from "../../utils/unopened";

/**
 * @module api/shares/inbox.get
 * GET /api/shares/inbox - shares made TO the caller (paged), with context
 * notes and live/expired/revoked status reported rather than hidden.
 * User cert only. Only a share that timed out on an active item can be
 * asked to be extended (latest extension request shown).
 *
 * Called by: usePagedList() in app/pages/inbox.vue.
 * @returns `{ rows, total }`, newest first; shares of deleted items are left out.
 * @throws 401 without a user certificate, 400 for a bad limit or offset.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required",
    });
  }

  const { limit, offset } = pageParams(event);
  const mine = eq(shares.sharedTo, mtls.userId);
  const owner = alias(users, "owner");
  const rows = await db
    .select({
      shareId: shares.id,
      contentId: shares.contentId,
      title: content.title,
      contentType: content.contentType,
      tier: shares.tier,
      sourceRangeKind: shares.sourceRangeKind,
      sourceRangeStart: shares.sourceRangeStart,
      sourceRangeEnd: shares.sourceRangeEnd,
      contextNote: shares.contextNote,
      sharedBy: shares.sharedBy,
      notAfter: shares.notAfter,
      revokedAt: shares.revokedAt,
      createdAt: shares.createdAt,
      ownerName: owner.displayName,
      ownerEmail: owner.email,
      contentStatus: content.status,
    })
    .from(shares)
    .innerJoin(content, eq(shares.contentId, content.id))
    .innerJoin(owner, eq(owner.id, content.createdBy))
    .where(and(mine, isNull(content.deletedAt)))
    .orderBy(desc(shares.createdAt), desc(shares.id))
    .limit(limit)
    .offset(offset);

  // The latest extension request per share, so the inbox can say "asked".
  const { byShare } = await latestRequestsBy(mtls.userId);
  const unopened = await unopenedContentIds(mtls.userId);
  const kept = await layersKeptUntil(
    mtls.userId,
    rows.map((r) => r.contentId),
  );
  const now = new Date();
  const page = rows.map(({ contentStatus, ...r }) => {
    const req = byShare.get(r.shareId);
    return {
      ...r,
      annotationsKeptUntil: kept.get(r.contentId) ?? null,
      extensionRequest: req
        ? { id: req.id, status: req.status, createdAt: req.createdAt }
        : null,
      // Only a share that ran out on an active item can be asked to be extended.
      unopened: unopened.has(r.contentId),
      canRequestExtension:
        !r.revokedAt &&
        now > r.notAfter &&
        contentStatus === "active" &&
        req?.status !== "pending",
      status: r.revokedAt ? "revoked" : now > r.notAfter ? "expired" : "active",
    };
  });
  const total = (
    await db
      .select({ n: count() })
      .from(shares)
      .innerJoin(content, eq(content.id, shares.contentId))
      .where(and(mine, isNull(content.deletedAt)))
  )[0].n;
  return { rows: page, total };
});
