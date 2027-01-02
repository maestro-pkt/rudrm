// POST /api/admin/devices/:id/exempt - let a device work without a verified TPM,
// or with a boot the server rejected (only matters under
// DEVICE_ATTESTATION=require). Admin only, audited.
import { and, eq, isNotNull, or } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { devices } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { assertUuid } from "../../../../utils/ids";

/**
 * @module api/admin/devices/[id]/exempt.post
 * POST /api/admin/devices/:id/exempt — mark an active device's hardware
 * "exempt" so it works without a verified TPM (only matters under
 * DEVICE_ATTESTATION=require). Admin cert only.
 *
 * Side effects: one tx — the hardware column set to "exempt" (guarded so a
 * racing approve/retire can't be overwritten) plus an audit row
 * ("device.hardware_exempted", with the boot problems overridden).
 * Errors: 401/403 from requireAdmin; 400 from assertUuid for a malformed
 * :id; 409 unless the device is active and either unverified or on a
 * rejected boot (an empty update means the guard didn't match).
 *
 * Called by: exempt() in app/components/DeviceAdmin.vue.
 * @returns `{ deviceId }`.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  return db.transaction(async (tx) => {
    const [device] = await tx
      .update(devices)
      .set({ hardware: "exempt" })
      .where(
        and(
          eq(devices.id, id),
          eq(devices.status, "active"),
          or(
            eq(devices.hardware, "unverified"),
            and(
              eq(devices.hardware, "verified"),
              isNotNull(devices.bootProblems),
            ),
          ),
        ),
      )
      .returning({
        id: devices.id,
        name: devices.name,
        bootProblems: devices.bootProblems,
      });
    if (!device)
      throw createError({
        statusCode: 409,
        statusMessage:
          "no active unverified or boot-rejected device with this id",
      });
    await appendAudit(
      "device.hardware_exempted",
      caller.userId,
      null,
      {
        deviceId: device.id,
        name: device.name,
        ...(device.bootProblems ? { bootProblems: device.bootProblems } : {}),
      },
      tx,
    );
    return { deviceId: device.id };
  });
});
