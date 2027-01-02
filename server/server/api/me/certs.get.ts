import { and, desc, eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { certs } from "../../db/schema";
import { requireUser } from "../../utils/auth";
import { certState } from "../../utils/cert-standing";

/**
 * @module api/me/certs.get
 * GET /api/me/certs - the signed-in person's enrolled certificates, saying
 * which one this request came in with. Nobody else's.
 *
 * Called by: load() in app/pages/certificate.vue.
 * @returns the certificates, latest expiry first; `current` marks this request's.
 * @throws 401 without a user certificate.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const rows = await db
    .select()
    .from(certs)
    .where(and(eq(certs.ownerType, "user"), eq(certs.ownerId, caller.userId)))
    .orderBy(desc(certs.notAfter));
  return rows.map((c) => ({
    subject: c.subject,
    fingerprint: c.fingerprintSha256,
    notAfter: c.notAfter,
    state: certState(c),
    current: c.fingerprintSha256 === caller.fingerprint,
  }));
});
