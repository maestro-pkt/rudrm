/**
 * @module api/admin/services/index.get
 * GET /api/admin/services - every registered service, its certificates and how many people have
 * connected it (admin).
 */
import { and, asc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../../db";
import { certs, oauthGrants, services } from "../../../db/schema";
import { requireAdmin } from "../../../utils/auth";

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const rows = await db.select().from(services).orderBy(asc(services.name));
  const certRows = await db
    .select()
    .from(certs)
    .where(eq(certs.ownerType, "service"));
  const grants = await db
    .select({ serviceId: oauthGrants.serviceId })
    .from(oauthGrants)
    .where(
      and(
        isNull(oauthGrants.revokedAt),
        gt(oauthGrants.expiresAt, new Date()),
        isNotNull(oauthGrants.lastUsedAt),
      ),
    );
  return rows.map((s) => ({
    ...s,
    certs: certRows
      .filter((c) => c.ownerId === s.id)
      .map((c) => ({
        subject: c.subject,
        fingerprint: c.fingerprintSha256,
        notAfter: c.notAfter,
      })),
    connections: grants.filter((g) => g.serviceId === s.id).length,
  }));
});
