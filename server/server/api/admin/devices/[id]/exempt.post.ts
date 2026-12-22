// POST /api/admin/devices/:id/exempt - let a device work without a verified TPM
// (only matters under DEVICE_ATTESTATION=require). Admin only, audited.
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { devices } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { assertUuid } from "../../../../utils/ids";

export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  return db.transaction(async (tx) => {
    const [device] = await tx.update(devices).set({ hardware: "exempt" })
      .where(and(eq(devices.id, id), eq(devices.status, "active"), eq(devices.hardware, "unverified")))
      .returning({ id: devices.id, name: devices.name });
    if (!device) throw createError({ statusCode: 409, statusMessage: "no active unverified device with this id" });
    await appendAudit("device.hardware_exempted", caller.userId, null, { deviceId: device.id, name: device.name }, tx);
    return { deviceId: device.id };
  });
});
