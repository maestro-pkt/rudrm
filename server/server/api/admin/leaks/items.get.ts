/**
 * @module api/admin/leaks/items.get
 * GET /api/admin/leaks/items?q=&limit=&offset= - items by title, newest first, for the item box of
 * Admin -> Trace a leak. Admin cert only. Titles only, which admins already see in the audit log.
 * Deleted items are left out: their originals are gone, so there is nothing to compare with.
 *
 * Called by: LeakTrace.vue.
 * @returns `{ rows: { id, title, createdAt, creator }[] }`.
 * @throws 401 without a user certificate, 403 for a non-admin, 400 for bad paging.
 */
import { and, desc, eq, ilike, isNull } from "drizzle-orm";
import { defineEventHandler, getQuery } from "h3";
import { db } from "../../../db";
import { content, users } from "../../../db/schema";
import { requireAdmin } from "../../../utils/auth";
import { pageParams } from "../../../utils/paging";

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const { limit, offset } = pageParams(event);
  const q = String(getQuery(event).q ?? "")
    .slice(0, 200)
    .replace(/[\\%_]/g, "\\$&");
  const rows = await db
    .select({
      id: content.id,
      title: content.title,
      createdAt: content.createdAt,
      creator: users.email,
    })
    .from(content)
    .innerJoin(users, eq(users.id, content.createdBy))
    .where(
      and(
        isNull(content.deletedAt),
        q ? ilike(content.title, `%${q}%`) : undefined,
      ),
    )
    .orderBy(desc(content.createdAt))
    .limit(limit)
    .offset(offset);
  return { rows };
});
