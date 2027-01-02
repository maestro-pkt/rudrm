// POST /api/admin/users/:id/certs - {certificate: "<PEM>"}. Admin only.
// Enrolls a user certificate issued by the PKI, so the person can sign
// in and, if they can receive, appears in the recipient picker. The upload is
// checked (utils/user-certs.ts): a user CA, this person's email, client
// auth, in date, not on the CRL, not already enrolled. Never a private key.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../../db";
import { certs, users } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { assertUuid } from "../../../../utils/ids";
import { checkUserCertificate } from "../../../../utils/user-certs";

/**
 * @module api/admin/users/[id]/certs.post
 * POST /api/admin/users/:id/certs {certificate: PEM} - enroll a user cert
 * issued by the PKI (admin cert only; checked by utils/user-certs.ts:
 * a user CA, this email, clientAuth, in date, not on the CRL, not enrolled,
 * never a private key). 400 unknown fields/shape, 404 unknown user, 409
 * disabled user or duplicate. Audited.
 *
 * Called by: submitEnroll() in app/pages/admin.vue.
 * @returns `{ userId, fingerprint, serial, subject, notAfter }` of the enrolled certificate.
 * @throws 401 without a user certificate, 403 for a non-admin, 400, 404, 409 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body = (await readBody<{ certificate?: unknown }>(event)) ?? {};
  const unknown = Object.keys(body).filter((k) => k !== "certificate");
  if (unknown.length)
    throw createError({
      statusCode: 400,
      statusMessage: `unknown field(s): ${unknown.join(", ")}`,
    });

  if (!/^[0-9a-f-]{36}$/i.test(id))
    throw createError({ statusCode: 404, statusMessage: "not found" });
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!user) throw createError({ statusCode: 404, statusMessage: "not found" });
  if (user.status !== "active") {
    throw createError({
      statusCode: 409,
      statusMessage: `${user.email} is disabled; enable them before enrolling a certificate`,
    });
  }

  const check = await checkUserCertificate(
    body.certificate as string,
    user.email,
  );
  if (!check.ok)
    throw createError({
      statusCode: check.status,
      statusMessage: check.reason,
    });

  await db.transaction(async (tx) => {
    await tx.insert(certs).values({
      ownerType: "user",
      ownerId: user.id,
      hierarchy: "classical",
      ...check.info,
    });
    await appendAudit(
      "user.cert_enrolled",
      caller.userId,
      null,
      {
        userId: user.id,
        fingerprint: check.info.fingerprintSha256,
        serial: check.info.serialNumber,
        notAfter: check.info.notAfter.toISOString(),
      },
      tx,
    );
  });
  return {
    userId: user.id,
    fingerprint: check.info.fingerprintSha256,
    serial: check.info.serialNumber,
    subject: check.info.subject,
    notAfter: check.info.notAfter,
  };
});
