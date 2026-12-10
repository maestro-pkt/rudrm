// GET /api/admin/users - every user with their certs and devices. Admin only.
import { asc, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../../db";
import { certs, devices, users } from "../../../db/schema";
import { requireAdmin } from "../../../utils/auth";
import { isRevoked } from "../../../utils/crl";
import { revokedSerials } from "../../../middleware/mtls";

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const rows = await db.select().from(users).orderBy(asc(users.email));
  const certRows = await db.select().from(certs);
  const deviceRows = await db.select().from(devices);
  const now = new Date();
  const crl = revokedSerials();
  const certView = (c: typeof certs.$inferSelect) => ({
    hierarchy: c.hierarchy,
    subject: c.subject,
    fingerprint: c.fingerprintSha256,
    notAfter: c.notAfter,
    // "revoked" covers both the database (Remove) and the CRL the server loaded at start.
    state: c.revokedAt || isRevoked(c.serialNumber, crl[c.hierarchy]) ? "revoked" : now > c.notAfter ? "expired" : "valid",
  });
  return rows.map((u) => ({
    id: u.id,
    email: u.email,
    userNumber: u.userNumber,
    displayName: u.displayName,
    status: u.status,
    canCreate: u.canCreate,
    canReceive: u.canReceive,
    isAdmin: u.isAdmin,
    createdAt: u.createdAt,
    certs: certRows.filter((c) => c.ownerType === "user" && c.ownerId === u.id).map(certView),
    devices: deviceRows
      .filter((d) => d.userId === u.id)
      .map((d) => ({
        id: d.id,
        name: d.name,
        status: d.status,
        lastAttestationAt: d.lastAttestationAt,
        certs: certRows.filter((c) => c.ownerType === "device" && c.ownerId === d.id).map(certView),
      })),
  }));
});
