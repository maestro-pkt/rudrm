// GET /api/admin/users - every user with their certs. Admin only.
import { asc, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../../db";
import { certs, users } from "../../../db/schema";
import { requireAdmin } from "../../../utils/auth";
import { certStanding } from "../../../utils/cert-standing";

/**
 * @module api/admin/users/index.get
 * GET /api/admin/users - every person with their certs (state covers both
 * DB revocation and the CRL, utils/cert-standing.ts). Admin cert
 * only. Read-only; includes disabled people.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const rows = await db.select().from(users).orderBy(asc(users.email));
  const certRows = await db.select().from(certs);
  const now = new Date();
  // "revoked" covers both the database (Remove) and the CA's CRL.
  const stateOf = (c: typeof certs.$inferSelect) => {
    const standing = c.revokedAt ? "revoked" : certStanding(c);
    if (standing !== "good") return standing;
    return now > c.notAfter ? "expired" : "valid";
  };
  const certView = (c: typeof certs.$inferSelect) => ({
    hierarchy: c.hierarchy,
    subject: c.subject,
    fingerprint: c.fingerprintSha256,
    notAfter: c.notAfter,
    state: stateOf(c),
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
  }));
});
