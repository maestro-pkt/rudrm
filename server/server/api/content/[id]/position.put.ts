import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../db";
import { content, readingPositions, segments } from "../../../db/schema";
import { getEffectiveAccess } from "../../../utils/access";
import { requireUser } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";

/**
 * @module api/content/[id]/position.put
 * PUT /api/content/:id/position `{ segmentIndex }` - remember where the caller is in an item, for
 * GET /api/content/:id to hand back. One row per person and item; not audited.
 *
 * Called by: savePlace() in app/pages/viewer/[id].vue.
 * @throws 400 for an index the item doesn't have, 401, 403 without access, 404.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const segmentIndex = (await readBody(event))?.segmentIndex;

  const [item] = await db.select().from(content).where(eq(content.id, id)).limit(1);
  if (!item || item.deletedAt) throw createError({ statusCode: 404, statusMessage: "not found" });
  if (!(await getEffectiveAccess(item, caller.userId))) {
    throw createError({ statusCode: 403, statusMessage: "not addressed on this content" });
  }
  const [segment] = Number.isInteger(segmentIndex) && segmentIndex >= 0 && segmentIndex < 2 ** 31
    ? await db.select({ id: segments.id }).from(segments)
        .where(and(eq(segments.contentId, id), eq(segments.segmentIndex, segmentIndex))).limit(1)
    : [];
  if (!segment) throw createError({ statusCode: 400, statusMessage: "segmentIndex is not one of this item's" });

  await db.insert(readingPositions).values({ contentId: id, userId: caller.userId, segmentIndex })
    .onConflictDoUpdate({
      target: [readingPositions.contentId, readingPositions.userId],
      set: { segmentIndex, updatedAt: new Date() },
    });
  return { segmentIndex };
});
