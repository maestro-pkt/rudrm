/**
 * @module api/drafts/index.get
 * `GET /api/drafts` - the drafts the caller owns or was invited to, newest change first.
 * Called by: pages/content/index.vue.
 */
import { desc, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { drafts, users } from "../../db/schema";
import { canSee, draftUser } from "../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const rows = await db.select({ id: drafts.id, title: drafts.title, updatedAt: drafts.updatedAt, ownerId: drafts.ownerId, owner: users.displayName })
    .from(drafts).innerJoin(users, eq(users.id, drafts.ownerId)).where(canSee(userId)).orderBy(desc(drafts.updatedAt));
  return rows.map(({ ownerId, ...r }) => ({ ...r, isOwner: ownerId === userId }));
});
