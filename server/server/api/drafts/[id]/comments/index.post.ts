/**
 * @module api/drafts/[id]/comments/index.post
 * `POST /api/drafts/:id/comments` `{ threadId, text }` - starts or answers a thread. The server
 * sets who and when. Owner and members.
 */
import { count, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../../db";
import { draftComments } from "../../../../db/schema";
import {
  commentsChanged,
  DRAFT_LIMITS,
  draftUser,
  findDraft,
  sealText,
} from "../../../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const body = await readBody(event);
  const draft = await findDraft(getRouterParam(event, "id")!, userId);
  const threadId = String(body?.threadId ?? "");
  const text = String(body?.text ?? "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(threadId))
    throw createError({
      statusCode: 400,
      statusMessage: "threadId must be a UUID",
    });
  if (!text || text.length > DRAFT_LIMITS.maxCommentChars) {
    throw createError({
      statusCode: 400,
      statusMessage: `a comment has 1 to ${DRAFT_LIMITS.maxCommentChars} characters`,
    });
  }
  const [{ n }] = await db
    .select({ n: count() })
    .from(draftComments)
    .where(eq(draftComments.draftId, draft.id));
  if (Number(n) >= DRAFT_LIMITS.maxComments)
    throw createError({
      statusCode: 413,
      statusMessage: `a draft holds at most ${DRAFT_LIMITS.maxComments} comments`,
    });
  const [row] = await db
    .insert(draftComments)
    .values({
      draftId: draft.id,
      threadId,
      userId,
      body: await sealText(draft, text),
    })
    .returning({ id: draftComments.id });
  await commentsChanged(draft);
  return { id: row!.id };
});
