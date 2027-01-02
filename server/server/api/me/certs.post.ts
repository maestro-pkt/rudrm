// POST /api/me/certs {certificate: PEM} - a person adds their own replacement certificate.
import { and, eq, gt, sql } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { auditLog, certs, users } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { checkUserCertificate } from "../../utils/user-certs";

/**
 * @module api/me/certs.post
 * POST /api/me/certs {certificate: PEM} - the signed-in person enrolls their
 * replacement certificate: the same checks as admin enrollment
 * (utils/user-certs.ts), with their own email, once in 24 hours, audited. A
 * stolen certificate can use this too, which is why it is limited; removing
 * the person revokes all of theirs. 400 unknown fields or a bad certificate,
 * 409 already enrolled or account disabled, 429 a second one within a day.
 *
 * Called by: add() in app/pages/certificate.vue.
 * @returns `{ fingerprint, subject, notAfter }`.
 * @throws 401 without a user certificate, 400, 409, 429 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const body = (await readBody<{ certificate?: unknown }>(event)) ?? {};
  const unknown = Object.keys(body).filter((k) => k !== "certificate");
  if (unknown.length)
    throw createError({
      statusCode: 400,
      statusMessage: `unknown field(s): ${unknown.join(", ")}`,
    });

  const [user] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, caller.userId))
    .limit(1);
  /** The daily-limit refusal. Called by: both checks below. */
  const tooSoon = () =>
    createError({
      statusCode: 429,
      statusMessage: "you added a certificate in the last 24 hours",
    });
  /**
   * The person's own upload in the last 24 hours, if any, read from the audit log.
   * Called by: the cheap check here, and again under the row lock.
   * @param from - `db`, or the transaction holding the lock.
   */
  const recent = (from: Pick<typeof db, "select">) =>
    from
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.eventType, "user.cert_replaced"),
          eq(auditLog.actorUserId, caller.userId),
          gt(auditLog.createdAt, sql`now() - interval '24 hours'`),
        ),
      )
      .limit(1);
  if ((await recent(db)).length) throw tooSoon();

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
    // The person's row is held until commit, so that two uploads can't both pass the daily limit,
    // and a removal happening now is either seen here or revokes this certificate too. "no key
    // update" leaves alone the audit rows other requests write about them.
    const [locked] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, caller.userId))
      .for("no key update");
    if (locked?.status !== "active")
      throw createError({
        statusCode: 409,
        statusMessage: "your account is disabled",
      });
    if ((await recent(tx)).length) throw tooSoon();
    await tx.insert(certs).values({
      ownerType: "user",
      ownerId: caller.userId,
      hierarchy: "classical",
      ...check.info,
    });
    await appendAudit(
      "user.cert_replaced",
      caller.userId,
      null,
      {
        userId: caller.userId,
        fingerprint: check.info.fingerprintSha256,
        serial: check.info.serialNumber,
        issuer: check.info.issuer,
        notAfter: check.info.notAfter.toISOString(),
        signedInWith: caller.fingerprint,
      },
      tx,
    );
  });
  return {
    fingerprint: check.info.fingerprintSha256,
    subject: check.info.subject,
    notAfter: check.info.notAfter,
  };
});
