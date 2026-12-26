// GET /api/admin/revocations - the newest 200 revocations, with who did
// them and what they hit. Admin only.
import { desc, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { revocations, users } from "../../db/schema";
import { requireAdmin } from "../../utils/auth";

/**
 * @module api/admin/revocations.get
 * GET /api/admin/revocations - the newest 200 revocations rows with who did
 * them and what they hit. Admin cert only. Read-only.
 *
 * Called by: loadRevs() in app/pages/admin.vue.
 * @returns the rows, newest first; `revokedBy` is an email, or null when the system did it.
 * @throws 401 without a user certificate, 403 for a non-admin.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return db
    .select({
      id: revocations.id,
      targetType: revocations.targetType,
      targetId: revocations.targetId,
      reason: revocations.reason,
      revokedBy: users.email,
      createdAt: revocations.createdAt,
    })
    .from(revocations)
    .leftJoin(users, eq(users.id, revocations.revokedBy))
    .orderBy(desc(revocations.createdAt))
    .limit(200);
});
