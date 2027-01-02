// GET /api/content - the caller's own items ("My content"), newest first,
// with counts for the list page, in pages (?limit, ?offset; see utils/paging.ts). Metadata only, like GET /api/content/:id.
import { and, count, desc, eq, gt, isNull } from "drizzle-orm";
import { defineEventHandler, getQuery } from "h3";
import { db } from "../../db";
import {
  content,
  contentRecipients,
  licenses,
  segments,
  shares,
} from "../../db/schema";
import { requireUser } from "../../utils/auth";
import { countRows, pageParams } from "../../utils/paging";

/**
 * @module api/content/index.get
 * GET /api/content?limit&offset - the caller's own items ("My content"),
 * newest first, paged {rows,total} (utils/paging.ts). User cert only
 * (requireUser). Metadata only; revoked items included (badged), deleted gone.
 *
 * Called by: usePagedList() in app/pages/content/index.vue.
 * @throws 401 without a user certificate, 400 for a bad limit or offset.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const { limit, offset } = pageParams(event);
  const { externalRef } = getQuery(event);
  // A reference belongs to whoever chose it: a service sees only its own under one.
  const serviceId = caller.viaService?.serviceId;
  const mine = and(
    eq(content.createdBy, caller.userId),
    isNull(content.deletedAt),
    externalRef === undefined
      ? undefined
      : and(
          eq(content.externalRef, String(externalRef)),
          serviceId
            ? eq(content.serviceId, serviceId)
            : isNull(content.serviceId),
        ),
  );
  const items = await db
    .select()
    .from(content)
    .where(mine)
    .orderBy(desc(content.createdAt), desc(content.id))
    .limit(limit)
    .offset(offset);

  const now = new Date();
  /**
   * Rows of `table` belonging to one item. Called by: the row mapping below.
   * @param table - the table to count.
   * @param where - builds the filter from the item id.
   * @param id - the item.
   */
  const countBy = async (table: any, where: (id: string) => any, id: string) =>
    (await db.select({ n: count() }).from(table).where(where(id)))[0].n;

  const rows = await Promise.all(
    items.map(async (c) => ({
      id: c.id,
      title: c.title,
      contentType: c.contentType,
      status: c.status,
      externalRef: c.externalRef,
      notBefore: c.notBefore,
      notAfter: c.notAfter,
      allowedTiers: c.allowedTiers,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      segmentCount: await countBy(
        segments,
        (id) => eq(segments.contentId, id),
        c.id,
      ),
      recipientCount: await countBy(
        contentRecipients,
        (id) => eq(contentRecipients.contentId, id),
        c.id,
      ),
      liveLicenseCount: await countBy(
        licenses,
        (id) =>
          and(
            eq(licenses.contentId, id),
            isNull(licenses.revokedAt),
            gt(licenses.expiresAt, now),
          ),
        c.id,
      ),
      liveShareCount: await countBy(
        shares,
        (id) =>
          and(
            eq(shares.contentId, id),
            isNull(shares.revokedAt),
            gt(shares.notAfter, now),
          ),
        c.id,
      ),
    })),
  );
  return { rows, total: await countRows(content, mine) };
});
