// GET /api/admin/devices - machines waiting for approval, and enrolled devices. Admin only.
import { asc, desc, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { deviceEnrolments, devices } from "../../db/schema";
import { attestationMode } from "../../utils/attestation";
import { requireAdmin } from "../../utils/auth";
import { shortCode } from "../../utils/enrolment";

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const pending = await db.select().from(deviceEnrolments)
    .where(eq(deviceEnrolments.status, "pending")).orderBy(asc(deviceEnrolments.createdAt));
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
      machineIdentity: d.machineIdentity,
      enrolledAt: d.enrolledAt,
      verifiedAt: d.verifiedAt,
      lastAttestationAt: d.lastAttestationAt,
    })),
  };
});
