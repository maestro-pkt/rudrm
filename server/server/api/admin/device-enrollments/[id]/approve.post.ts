// POST /api/admin/device-enrollments/:id/approve - admit a waiting machine. Admin only.
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { deviceEnrollments, devices } from "../../../../db/schema";
import { attestationMode } from "../../../../utils/attestation";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { announceDeviceQueue } from "../../../../utils/enrollment";
import { assertUuid } from "../../../../utils/ids";

/**
 * @module api/admin/device-enrollments/[id]/approve.post
 * POST /api/admin/device-enrollments/:id/approve - admit a queued machine
 * (utils/enrollment.ts admitDevice logic; under TPM "require" this approval
 * is the exemption). Admin cert only. 404 unknown id, 409 already decided
 * or a device with that key exists. Writes the device + audit row in one tx.
 *
 * Called by: decide() in app/components/DeviceAdmin.vue.
 * @returns `{ deviceId }`, the new devices row.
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
    // Approving a machine without a TPM is the exemption; so is, under `require`, one whose TPM wasn't verified.
    const exempt =
      !req.tpmSpkiDer ||
      (req.hardware === "unverified" && attestationMode() === "require");
    const hardware = exempt ? "exempt" : req.hardware;
    const [device] = await tx
      .insert(devices)
      .values({
        hardware,
        akPublic: req.akPublic,
        ekHash: req.ekHash,
        ekMaker: req.ekMaker,
        name: req.name,
        mldsaSpkiDer: req.mldsaSpkiDer,
        keyFingerprint: req.keyFingerprint,
        tpmPublicKeySpkiDer: req.tpmSpkiDer,
        method: "approval",
        approvedBy: caller.userId,
      })
      .onConflictDoNothing()
      .returning({ id: devices.id });
    if (!device)
      throw createError({
        statusCode: 409,
        statusMessage: "a device with this key already exists",
      });
    await tx
      .update(deviceEnrollments)
      .set({
        status: "approved",
        deviceId: device.id,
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
      "device.enrolled",
      caller.userId,
      null,
      {
        deviceId: device.id,
        enrollmentId: id,
        name: req.name,
        method: "approval",
      },
      tx,
    );
    if (hardware === "exempt") {
      await appendAudit(
        "device.hardware_exempted",
        caller.userId,
        null,
        { deviceId: device.id, name: req.name },
        tx,
      );
    }
    return { deviceId: device.id };
  });
  await announceDeviceQueue();
  return result;
});
