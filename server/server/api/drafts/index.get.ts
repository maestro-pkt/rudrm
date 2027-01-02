/**
 * @module api/drafts/index.get
 * `GET /api/drafts` - the drafts the caller owns or was invited to, newest change first.
 * Called by: pages/content/index.vue.
 */
import { and, desc, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { draftMembers, drafts, users } from "../../db/schema";
import { canSee, draftUser } from "../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const rows = await db
    .select({
      id: drafts.id,
      title: drafts.title,
      updatedAt: drafts.updatedAt,
      ownerId: drafts.ownerId,
      owner: users.displayName,
      member: draftMembers.userId,
      openedAt: draftMembers.openedAt,
    })
    .from(drafts)
    .innerJoin(users, eq(users.id, drafts.ownerId))
    .leftJoin(
      draftMembers,
      and(eq(draftMembers.draftId, drafts.id), eq(draftMembers.userId, userId)),
    )
    .where(canSee(userId))
    .orderBy(desc(drafts.updatedAt));
  return rows.map(({ ownerId, member, openedAt, ...r }) => ({
    ...r,
    isOwner: ownerId === userId,
    unopened: !!member && !openedAt,
  }));
});
