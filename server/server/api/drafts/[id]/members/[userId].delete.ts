/**
 * @module api/drafts/[id]/members/[userId].delete
 * `DELETE /api/drafts/:id/members/:userId` - the owner removes a co-writer, who is out at once.
 */
import { and, eq } from "drizzle-orm";
import { defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { draftMembers } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { draftUser, findDraft } from "../../../../utils/drafts";
import { publish } from "../../../../utils/events";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const row = await findDraft(getRouterParam(event, "id")!, userId, true);
  const member = getRouterParam(event, "userId")!;
  await db.transaction(async (tx) => {
    const gone = await tx
      .delete(draftMembers)
      .where(
        and(eq(draftMembers.draftId, row.id), eq(draftMembers.userId, member)),
      )
      .returning();
    if (gone.length)
      await appendAudit(
        "draft.member_removed",
        userId,
        null,
        { draftId: row.id, member },
        tx,
      );
  });
  publish(member, { type: "draft", draftId: row.id, gone: true });
  return { removed: true };
});
