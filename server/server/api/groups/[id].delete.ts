/**
 * @module api/groups/[id].delete
 * DELETE /api/groups/:id - forget a group. Items already sent keep their recipients. Owner only.
 * Called by: app/pages/groups.vue.
 * @throws 401, 404.
 */
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../db";
import { recipientGroups } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";

export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  await db.transaction(async (tx) => {
    const gone = await tx
      .delete(recipientGroups)
      .where(
        and(
          eq(recipientGroups.id, id),
          eq(recipientGroups.ownerId, caller.userId),
        ),
      )
      .returning();
    if (!gone.length)
      throw createError({ statusCode: 404, statusMessage: "not found" });
    await appendAudit(
      "group.deleted",
      caller.userId,
      null,
      { groupId: id },
      tx,
    );
  });
  return { id };
});
