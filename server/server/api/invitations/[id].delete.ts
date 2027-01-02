/**
 * @module api/invitations/[id].delete
 * DELETE /api/invitations/:id - cancel a waiting invitation. Its sender or an administrator; anyone
 * else gets 404.
 * Called by: app/pages/content/[id].vue, app/components/InvitationsAdmin.vue.
 * @throws 401, 404, 409 (already accepted).
 */
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../db";
import { invitations, users } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";

export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const [row] = await db
    .select()
    .from(invitations)
    .where(eq(invitations.id, id))
    .limit(1);
  const [me] = await db
    .select({ isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, caller.userId))
    .limit(1);
  if (!row || (row.invitedBy !== caller.userId && !me?.isAdmin))
    throw createError({ statusCode: 404, statusMessage: "not found" });
  if (row.acceptedAt)
    throw createError({
      statusCode: 409,
      statusMessage: "they already accepted it",
    });
  if (!row.cancelledAt) {
    await db.transaction(async (tx) => {
      await tx
        .update(invitations)
        .set({ cancelledAt: new Date() })
        .where(eq(invitations.id, id));
      await appendAudit(
        "invitation.cancelled",
        caller.userId,
        null,
        { invitationId: id, email: row.email },
        tx,
      );
    });
  }
  return { id };
});
