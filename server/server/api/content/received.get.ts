// GET /api/content/received - items their creators addressed to the caller
// ("Sent to you" in the inbox), newest first. Addressing is the creator's own
// grant, distinct from shares (GET /api/shares/inbox); before this route an
// addressed item could only be opened from its ID. Metadata only. Like the
// share inbox, ended items stay listed with their state rather than
// vanishing. Creator-deleted items are the exception: they're gone.
import { and, count, desc, eq, isNull, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { content, contentRecipients, users } from "../../db/schema";
import { layersKeptUntil } from "../../utils/annotations";
import { requireUser } from "../../utils/auth";
import { pageParams } from "../../utils/paging";
import {
  approvedExtensionsFor,
  latestRequestsBy,
} from "../../utils/extensions";
import { unopenedContentIds } from "../../utils/unopened";

/**
 * @module api/content/received.get
 * GET /api/content/received?limit&offset - items addressed to the caller
 * ("Sent to you"), newest first, paged. User cert only. Addressing is the
 * creator's grant, distinct from shares (GET /api/shares/inbox). Ended items
 * stay listed with state (and approved extensions move their end); deleted gone.
 *
 * Called by: usePagedList() in app/pages/inbox.vue.
 * @returns `{ rows, total }`; each row has `status`, `canRequestExtension` and the latest
 *   `extensionRequest`.
 * @throws 401 without a user certificate, 400 for a bad limit or offset.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const { limit, offset } = pageParams(event);
  // A held item isn't theirs to see until it is released.
  const mine = and(
    eq(contentRecipients.userId, caller.userId),
    ne(content.status, "draft"),
  );
  const creator = alias(users, "creator");
  const rows = await db
    .select({
      contentId: content.id,
      title: content.title,
      contentType: content.contentType,
      contentStatus: content.status,
      notBefore: content.notBefore,
      notAfter: content.notAfter,
      allowedTiers: contentRecipients.allowedTiers,
      addressedAt: contentRecipients.createdAt,
      fromName: creator.displayName,
      fromEmail: creator.email,
    })
    .from(contentRecipients)
    .innerJoin(content, eq(content.id, contentRecipients.contentId))
    .innerJoin(creator, eq(creator.id, content.createdBy))
    .where(and(mine, isNull(content.deletedAt)))
    .orderBy(desc(contentRecipients.createdAt), desc(content.id))
    .limit(limit)
    .offset(offset);

  // An approved extension request moves this person's end past the item's
  // (utils/extensions.ts); the latest request lets the inbox show "asked".
  const ext = await approvedExtensionsFor(
    caller.userId,
    rows.map((r) => r.contentId),
  );
  const { byContent } = await latestRequestsBy(caller.userId);
  const kept = await layersKeptUntil(
    caller.userId,
    rows.map((r) => r.contentId),
  );
  const unopened = await unopenedContentIds(caller.userId);
  const now = new Date();
  const page = rows.map(({ contentStatus, ...r }) => {
    const extendedUntil = ext.get(r.contentId);
    const end =
      extendedUntil && extendedUntil > r.notAfter ? extendedUntil : r.notAfter;
    const req = byContent.get(r.contentId);
    const closed = contentStatus === "active" && now > end;
    return {
      ...r,
      unopened: unopened.has(r.contentId),
      canRequestExtension: closed && req?.status !== "pending",
      extendedUntil:
        extendedUntil && extendedUntil > r.notAfter ? extendedUntil : null,
      annotationsKeptUntil: kept.get(r.contentId) ?? null,
      extensionRequest: req
        ? { id: req.id, status: req.status, createdAt: req.createdAt }
        : null,
      status:
        contentStatus === "revoked"
          ? "revoked"
          : contentStatus !== "active"
            ? "draft"
            : now < r.notBefore
              ? "not yet"
              : now > end
                ? "closed"
                : "active",
    };
  });
  const total = (
    await db
      .select({ n: count() })
      .from(contentRecipients)
      .innerJoin(content, eq(content.id, contentRecipients.contentId))
      .where(and(mine, isNull(content.deletedAt)))
  )[0].n;
  return { rows: page, total };
});
