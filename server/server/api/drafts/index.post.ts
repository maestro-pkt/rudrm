/**
 * @module api/drafts/index.post
 * `POST /api/drafts` `{ title }` - a new, empty draft owned by the caller. Needs the right to
 * create content (403). Called by: pages/content/new.vue.
 */
import { count, eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { drafts, users } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { DRAFT_LIMITS, draftUser, newDraftKey } from "../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const [me] = await db
    .select({ canCreate: users.canCreate })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!me?.canCreate)
    throw createError({
      statusCode: 403,
      statusMessage: "you don't have permission to create content",
    });
  const title =
    String((await readBody(event))?.title ?? "")
      .trim()
      .slice(0, 200) || "Untitled draft";
  const [{ n }] = await db
    .select({ n: count() })
    .from(drafts)
    .where(eq(drafts.ownerId, userId));
  if (Number(n) >= DRAFT_LIMITS.maxPerOwner)
    throw createError({
      statusCode: 413,
      statusMessage: `you already have ${DRAFT_LIMITS.maxPerOwner} drafts; delete one first`,
    });
  const wrappedDek = await newDraftKey();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(drafts)
      .values({ ownerId: userId, title, wrappedDek, state: "" })
      .returning({ id: drafts.id });
    await appendAudit("draft.created", userId, null, { draftId: row!.id }, tx);
    return { id: row!.id };
  });
});
