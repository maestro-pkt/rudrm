/**
 * @module api/drafts/[id]/comments/index.get
 * `GET /api/drafts/:id/comments` - every remark on the draft, oldest first. Owner and members.
 */
import { asc, eq } from "drizzle-orm";
import { defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { draftComments, users } from "../../../../db/schema";
import { draftUser, findDraft, openText } from "../../../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const draft = await findDraft(getRouterParam(event, "id")!, userId);
  const rows = await db
    .select({
      id: draftComments.id,
      threadId: draftComments.threadId,
      userId: draftComments.userId,
      author: users.displayName,
      body: draftComments.body,
      resolvedAt: draftComments.resolvedAt,
      createdAt: draftComments.createdAt,
    })
    .from(draftComments)
    .innerJoin(users, eq(users.id, draftComments.userId))
    .where(eq(draftComments.draftId, draft.id))
    .orderBy(asc(draftComments.createdAt));
  return Promise.all(
    rows.map(async ({ body, resolvedAt, userId: by, ...r }) => ({
      ...r,
      text: await openText(draft, body),
      resolved: !!resolvedAt,
      mine: by === userId,
    })),
  );
});
