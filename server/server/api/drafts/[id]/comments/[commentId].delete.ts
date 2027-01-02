/**
 * @module api/drafts/[id]/comments/[commentId].delete
 * `DELETE /api/drafts/:id/comments/:commentId` - its author or the draft's owner removes a remark.
 */
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { draftComments } from "../../../../db/schema";
import {
  commentsChanged,
  draftUser,
  findDraft,
} from "../../../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const draft = await findDraft(getRouterParam(event, "id")!, userId);
  const id = getRouterParam(event, "commentId")!;
  const mine = and(
    eq(draftComments.draftId, draft.id),
    eq(draftComments.id, id),
  );
  const [row] = /^[0-9a-f-]{36}$/i.test(id)
    ? await db.select().from(draftComments).where(mine)
    : [];
  if (!row)
    throw createError({ statusCode: 404, statusMessage: "no such comment" });
  if (row.userId !== userId && draft.ownerId !== userId)
    throw createError({
      statusCode: 403,
      statusMessage:
        "only its author or the draft's owner can delete a comment",
    });
  await db.delete(draftComments).where(mine);
  await commentsChanged(draft);
  return { deleted: true };
});
