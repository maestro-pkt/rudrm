// GET /api/admin/devices - machines waiting for approval, and enrolled devices. Admin only.
import { asc, desc, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { deviceEnrollments, devices } from "../../db/schema";
import { attestationMode } from "../../utils/attestation";
import { requireAdmin } from "../../utils/auth";
import { shortCode } from "../../utils/enrollment";

/**
 * @module api/admin/devices.get
 * GET /api/admin/devices — queued enrollment requests (with read-out codes)
 * (oldest first) plus enrolled devices (newest first). Admin cert only. Read-only; shows
 * full key fingerprints beside the short code (the code is for reading aloud).
 *
 * Auth & errors: requireAdmin() (utils/auth.ts) 401/403s a non-admin, the
 * mTLS middleware having already resolved an enrolled user cert. No body,
 * no side effects — neither table is written.
 *
 * Called by: load() in app/components/DeviceAdmin.vue.
 * @returns `{ attestation, pending, devices }`: the DEVICE_ATTESTATION mode and the two lists.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const pending = await db
    .select()
    .from(deviceEnrollments)
    .where(eq(deviceEnrollments.status, "pending"))
    .orderBy(asc(deviceEnrollments.createdAt));
  const all = await db.select().from(devices).orderBy(desc(devices.enrolledAt));
  return {
    attestation: attestationMode(),
    pending: pending.map((p) => ({
      id: p.id,
      name: p.name,
      code: shortCode(p.keyFingerprint),
      // The whole fingerprint, shown beside the code: the code alone is for reading out loud.
      fingerprint: p.keyFingerprint,
      reason: p.reason,
      keyStorage: p.tpmSpkiDer ? "tpm" : "software",
      hardware: p.hardware,
      ekMaker: p.ekMaker,
      machineIdentity: p.machineIdentity,
      createdAt: p.createdAt,
    })),
    devices: all.map((d) => ({
      id: d.id,
      name: d.name,
      method: d.method,
      status: d.status,
      keyStorage: d.tpmPublicKeySpkiDer ? "tpm" : "software",
      hardware: d.hardware,
      ekMaker: d.ekMaker,
      bootProblems: d.bootProblems,
      bootReportedAt: d.bootReportedAt,
      machineIdentity: d.machineIdentity,
      enrolledAt: d.enrolledAt,
      verifiedAt: d.verifiedAt,
      lastAttestationAt: d.lastAttestationAt,
    })),
  };
});
