/**
 * @module api/admin/services/[id]/certs.post
 * POST /api/admin/services/:id/certs - pin a certificate to a service (admin). It comes from a
 * users CA like a person's, is nobody else's, and isn't named as a person. A service may have
 * several, to change one without a gap.
 */
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../../db";
import { certs, services, users } from "../../../../db/schema";
import { appendAudit } from "../../../../utils/audit";
import { requireAdmin } from "../../../../utils/auth";
import { assertUuid } from "../../../../utils/ids";
import { checkClientCertificate } from "../../../../utils/user-certs";

export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body = (await readBody<{ certificate?: unknown }>(event)) ?? {};
  const [service] = await db
    .select({ id: services.id })
    .from(services)
    .where(eq(services.id, id));
  if (!service)
    throw createError({ statusCode: 404, statusMessage: "not found" });

  let name = "";
  const check = await checkClientCertificate(
    body.certificate as string,
    (cn) => {
      name = (cn ?? "").toLowerCase();
      return cn ? undefined : "the certificate has no name";
    },
  );
  if (!check.ok)
    throw createError({
      statusCode: check.status,
      statusMessage: check.reason,
    });
  const [person] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, name));
  if (person)
    throw createError({
      statusCode: 409,
      statusMessage: "that certificate is named as a person here",
    });

  await db.transaction(async (tx) => {
    await tx.insert(certs).values({
      ownerType: "service",
      ownerId: id,
      hierarchy: "classical",
      ...check.info,
    });
    await appendAudit(
      "service.cert_added",
      caller.userId,
      null,
      {
        serviceId: id,
        fingerprint: check.info.fingerprintSha256,
        serial: check.info.serialNumber,
        notAfter: check.info.notAfter.toISOString(),
      },
      tx,
    );
  });
  return {
    serviceId: id,
    fingerprint: check.info.fingerprintSha256,
    subject: check.info.subject,
    notAfter: check.info.notAfter,
  };
});
