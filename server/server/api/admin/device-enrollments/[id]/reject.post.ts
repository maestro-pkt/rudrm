// POST /api/admin/device-enrollments/:id/reject - keep a waiting machine out. Admin only.
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { deviceEnrollments } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { announceDeviceQueue } from "../../../../utils/enrollment";
import { assertUuid } from "../../../../utils/ids";

/**
 * @module api/admin/device-enrollments/[id]/reject.post
 * POST /api/admin/device-enrollments/:id/reject - refuse a queued machine.
 * Admin cert only. 404 unknown id, 409 already decided. Marks the row
 * rejected and audits it; the machine gets no device row.
 *
 * Called by: decide() in app/components/DeviceAdmin.vue.
 * @returns `{ ok: true }`.
 * @throws 401 without a user certificate, 403 for a non-admin, 404, 409 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const result = await db.transaction(async (tx) => {
    const [req] = await tx
      .select()
      .from(deviceEnrollments)
      .where(eq(deviceEnrollments.id, id))
      .limit(1);
    if (!req)
      throw createError({ statusCode: 404, statusMessage: "no such request" });
    if (req.status !== "pending")
      throw createError({
        statusCode: 409,
        statusMessage: `this request was already ${req.status}`,
      });
    await tx
      .update(deviceEnrollments)
      .set({
        status: "rejected",
        decidedAt: new Date(),
        decidedBy: caller.userId,
      })
      .where(
        and(
          eq(deviceEnrollments.id, id),
          eq(deviceEnrollments.status, "pending"),
        ),
      );
    await appendAudit(
      "device.rejected",
      caller.userId,
      null,
      { enrollmentId: id, name: req.name },
      tx,
    );
    return { ok: true };
  });
  await announceDeviceQueue();
  return result;
});
