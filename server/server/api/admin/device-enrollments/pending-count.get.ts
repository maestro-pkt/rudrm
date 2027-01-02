// GET /api/admin/device-enrollments/pending-count - the badge on Admin: machines waiting. Admin only.
import { count, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../../db";
import { deviceEnrollments } from "../../../db/schema";
import { requireAdmin } from "../../../utils/auth";

/**
 * @module api/admin/device-enrollments/pending-count.get
 * GET /api/admin/device-enrollments/pending-count - machines waiting for an
 * admin's approval, for the Admin nav and Devices tab badges.
 *
 * Called by: refreshPendingDevices() in app/composables/useDrmEvents.ts.
 * @returns `{ pending }`.
 * @throws 401 without a user certificate, 403 for a non-admin.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const [row] = await db
    .select({ n: count() })
    .from(deviceEnrollments)
    .where(eq(deviceEnrollments.status, "pending"));
  return { pending: Number(row?.n ?? 0) };
});
