// POST /api/admin/device-enrolments/:id/reject - keep a waiting machine out. Admin only.
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { deviceEnrolments } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { assertUuid } from "../../../../utils/ids";

/**
 * @module api/admin/device-enrolments/[id]/reject.post
 * POST /api/admin/device-enrolments/:id/reject - refuse a queued machine.
 * Admin cert only. 404 unknown id, 409 already decided. Marks the row
 * rejected and audits it; the machine gets no device row.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  return db.transaction(async (tx) => {
    const [req] = await tx.select().from(deviceEnrolments).where(eq(deviceEnrolments.id, id)).limit(1);
    if (!req) throw createError({ statusCode: 404, statusMessage: "no such request" });
    if (req.status !== "pending") throw createError({ statusCode: 409, statusMessage: `this request was already ${req.status}` });
    await tx.update(deviceEnrolments)
      .set({ status: "rejected", decidedAt: new Date(), decidedBy: caller.userId })
      .where(and(eq(deviceEnrolments.id, id), eq(deviceEnrolments.status, "pending")));
    await appendAudit("device.rejected", caller.userId, null, { enrolmentId: id, name: req.name }, tx);
    return { ok: true };
  });
});
