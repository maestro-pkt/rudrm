// POST /api/admin/device-enrolments/:id/approve - admit a waiting machine. Admin only.
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../../db";
import { deviceEnrolments, devices } from "../../../../db/schema";
import { attestationMode } from "../../../../utils/attestation";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { assertUuid } from "../../../../utils/ids";

/**
 * @module api/admin/device-enrolments/[id]/approve.post
 * POST /api/admin/device-enrolments/:id/approve - admit a queued machine
 * (utils/enrolment.ts admitDevice logic; under TPM "require" this approval
 * is the exemption). Admin cert only. 404 unknown id, 409 already decided
 * or a device with that key exists. Writes the device + audit row in one tx.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  return db.transaction(async (tx) => {
    const [req] = await tx.select().from(deviceEnrolments).where(eq(deviceEnrolments.id, id)).limit(1);
    if (!req) throw createError({ statusCode: 404, statusMessage: "no such request" });
    if (req.status !== "pending") throw createError({ statusCode: 409, statusMessage: `this request was already ${req.status}` });
    // Under `require`, approving a machine whose TPM wasn't verified is the exemption.
    const hardware = req.hardware === "unverified" && attestationMode() === "require" ? "exempt" : req.hardware;
    const [device] = await tx.insert(devices).values({
      hardware, akPublic: req.akPublic, ekHash: req.ekHash, ekMaker: req.ekMaker,
      name: req.name, mldsaSpkiDer: req.mldsaSpkiDer, keyFingerprint: req.keyFingerprint,
      tpmPublicKeySpkiDer: req.tpmSpkiDer, method: "approval", approvedBy: caller.userId,
    }).onConflictDoNothing().returning({ id: devices.id });
    if (!device) throw createError({ statusCode: 409, statusMessage: "a device with this key already exists" });
    await tx.update(deviceEnrolments)
      .set({ status: "approved", deviceId: device.id, decidedAt: new Date(), decidedBy: caller.userId })
      .where(and(eq(deviceEnrolments.id, id), eq(deviceEnrolments.status, "pending")));
    await appendAudit("device.enrolled", caller.userId, null, {
      deviceId: device.id, enrolmentId: id, name: req.name, method: "approval",
    }, tx);
    if (hardware === "exempt") {
      await appendAudit("device.hardware_exempted", caller.userId, null, { deviceId: device.id, name: req.name }, tx);
    }
    return { deviceId: device.id };
  });
});
