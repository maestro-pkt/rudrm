// GET /api/admin/audit?before=<id>&limit=<n> - audit log rows, newest
// first, in pages (default 50, at most 200). Admin only. The chain check
// itself is GET /api/admin/audit/verify.
import { desc, eq, lt } from "drizzle-orm";
import { createError, defineEventHandler, getQuery } from "h3";
import { db } from "../../../db";
import { auditLog, content, users } from "../../../db/schema";
import { requireAdmin } from "../../../utils/auth";

/**
 * @module api/admin/audit/index.get
 * GET /api/admin/audit?before=<id>&limit=<n> - audit rows newest-first in
 * pages (default 50, max 200; keyset via before). Admin cert only
 * (utils/auth.ts requireAdmin). No side effects. 400 for a bad limit/before.
 * The chain check is GET /api/admin/audit/verify.
 *
 * Called by: loadAudit() in app/pages/admin.vue, for the first page and for "more".
 * @returns `{ rows, nextBefore }`; pass nextBefore as ?before for the next page (null: no more).
 * @throws 401 without a user certificate, 403 for a non-admin, 400 for a bad limit or before.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const q = getQuery(event);
  const limit = q.limit === undefined ? 50 : Number(q.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw createError({
      statusCode: 400,
      statusMessage: "limit must be 1-200",
    });
  }
  const before = q.before === undefined ? undefined : Number(q.before);
  if (before !== undefined && !Number.isInteger(before)) {
    throw createError({
      statusCode: 400,
      statusMessage: "before must be an audit row id",
    });
  }
  const rows = await db
    .select({
      id: auditLog.id,
      eventType: auditLog.eventType,
      actor: users.email,
      contentId: auditLog.contentId,
      contentTitle: content.title,
      detail: auditLog.detail,
      hash: auditLog.hash,
      createdAt: auditLog.createdAt,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorUserId))
    .leftJoin(content, eq(content.id, auditLog.contentId))
    .where(before === undefined ? undefined : lt(auditLog.id, before))
    .orderBy(desc(auditLog.id))
    .limit(limit);
  return {
    rows,
    nextBefore: rows.length === limit ? rows[rows.length - 1].id : null,
  };
});
