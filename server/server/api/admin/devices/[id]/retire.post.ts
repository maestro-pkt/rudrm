// POST /api/admin/devices/:id/retire - end a device: it can't attest or lease again,
// and every license it holds is revoked now. Admin only.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { devices, revocations } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { assertUuid } from "../../../../utils/ids";
import { revokeDeviceLicenses } from "../../../../utils/revoke";

/**
 * @module api/admin/devices/[id]/retire.post
 * POST /api/admin/devices/:id/retire - end a device: status revoked (it can
 * no longer attest or lease) and every license it holds is revoked now
 * (utils/revoke.ts revokeDeviceLicenses, with SSE pushes). Admin cert only.
 * 404 unknown id, 409 already retired. Audited ("device.retired").
 *
 * Called by: retire() in app/components/DeviceAdmin.vue.
 * @returns `{ revokedLicenses }`, the ids revoked.
 * @throws 401 without a user certificate, 403 for a non-admin, 404, 409 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const reason = "device retired by admin";
  await db.transaction(async (tx) => {
    const [device] = await tx
      .select()
      .from(devices)
      .where(eq(devices.id, id))
      .limit(1);
    if (!device)
      throw createError({ statusCode: 404, statusMessage: "no such device" });
    if (device.status === "revoked")
      throw createError({
        statusCode: 409,
        statusMessage: "this device is already retired",
      });
    await tx
      .update(devices)
      .set({ status: "revoked" })
      .where(eq(devices.id, id));
    await tx.insert(revocations).values({
      targetType: "device",
      targetId: id,
      revokedBy: caller.userId,
      reason,
    });
    await appendAudit(
      "device.retired",
      caller.userId,
      null,
      { deviceId: id, name: device.name },
      tx,
    );
  });
  // After the commit: the device is already refused, so nothing new can be issued to it meanwhile.
  return {
    revokedLicenses: await revokeDeviceLicenses(id, caller.userId, reason),
  };
});
