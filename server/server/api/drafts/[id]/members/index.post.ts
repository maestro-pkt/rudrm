/**
 * @module api/drafts/[id]/members/index.post
 * `POST /api/drafts/:id/members` `{ email }` - the owner invites a person to co-write.
 */
import { count, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../../db";
import { draftMembers, users } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { DRAFT_LIMITS, draftUser, findDraft } from "../../../../utils/drafts";
import { publish } from "../../../../utils/events";
import { canBeAddressed } from "../../../../utils/recipients";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const row = await findDraft(getRouterParam(event, "id")!, userId, true);
  const email = String((await readBody(event))?.email ?? "");
  const [person] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  // the same bar as being sent the protected item
  if (!person || person.id === userId || !(await canBeAddressed(person)))
    throw createError({
      statusCode: 400,
      statusMessage: `${email || "that"} is not someone you can invite`,
    });
  const [{ n }] = await db
    .select({ n: count() })
    .from(draftMembers)
    .where(eq(draftMembers.draftId, row.id));
  if (Number(n) >= DRAFT_LIMITS.maxMembers)
    throw createError({
      statusCode: 413,
      statusMessage: `a draft has at most ${DRAFT_LIMITS.maxMembers} co-writers`,
    });
  await db.transaction(async (tx) => {
    const added = await tx
      .insert(draftMembers)
      .values({ draftId: row.id, userId: person.id })
      .onConflictDoNothing()
      .returning();
    if (added.length)
      await appendAudit(
        "draft.member_added",
        userId,
        null,
        { draftId: row.id, member: person.id },
        tx,
      );
  });
  publish(person.id, { type: "draft-invite", draftId: row.id });
  return { userId: person.id };
});
