/**
 * @module api/drafts/[id]/comments/[commentId].patch
 * `PATCH /api/drafts/:id/comments/:threadId` `{ resolved }` - resolves or reopens a thread.
 * Owner and members. (The parameter is a thread id here.)
 */
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../../db";
import { draftComments } from "../../../../db/schema";
import {
  commentsChanged,
  draftUser,
  findDraft,
} from "../../../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const body = await readBody(event);
  const draft = await findDraft(getRouterParam(event, "id")!, userId);
  const threadId = getRouterParam(event, "commentId")!;
  const rows = /^[0-9a-f-]{36}$/i.test(threadId)
    ? await db
        .update(draftComments)
        .set({ resolvedAt: body?.resolved ? new Date() : null })
        .where(
          and(
            eq(draftComments.draftId, draft.id),
            eq(draftComments.threadId, threadId),
          ),
        )
        .returning()
    : [];
  if (!rows.length)
    throw createError({ statusCode: 404, statusMessage: "no such comment" });
  await commentsChanged(draft);
  return { resolved: !!body?.resolved };
});
