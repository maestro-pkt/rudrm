// DELETE /api/admin/users/:id - remove a person. Admin only.
// Their row stays (content, licenses and the audit log point at it), but
// everything that let them in is ended at once: the account is disabled with
// every role off, their user certificates are revoked in the database (so
// mtls.ts refuses them on the next request, no
// CRL or restart needed), and their open licenses are revoked with the SSE
// push. Revoking the certificate at the CA is the admin's other half: disable
// them in the certificate portal (site/configure/people.md).
import { and, eq, isNull } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import { certs, revocations, users } from "../../../db/schema";
import { appendAudit } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { endGrants } from "../../../utils/oauth";
import { reconcileSharesBy, revokeUserLicenses } from "../../../utils/revoke";

/**
 * @module api/admin/users/[id].delete
 * DELETE /api/admin/users/:id - remove a person (admin cert only). The row
 * stays (content/licenses/audit point at it) but is disabled with roles off,
 * certs revoked in the DB (mtls.ts refuses them next request - no CRL/restart
 * needed), and live licenses revoked with SSE pushes (utils/revoke.ts).
 * 400 removing yourself, 404 unknown. CA-side revocation (disabling them in the
 * certificate portal) is the admin's other half. Audited.
 *
 * Called by: remove() in app/pages/admin.vue.
 * @returns `{ id, status, revokedCerts, revokedLicenses, portalUrl }`; portalUrl is where the admin
 *   does the CA half (PKI_PORTAL_URL, null when unset).
 * @throws 401 without a user certificate, 403 for a non-admin, 400, 404 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  if (!/^[0-9a-f-]{36}$/i.test(id))
    throw createError({ statusCode: 404, statusMessage: "not found" });
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!user) throw createError({ statusCode: 404, statusMessage: "not found" });
  if (id === caller.userId)
    throw createError({
      statusCode: 400,
      statusMessage: "you can't remove yourself",
    });

  const now = new Date();
  const reason = "user removed by admin";
  const revokedCerts = await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        status: "disabled",
        canCreate: false,
        canReceive: false,
        isAdmin: false,
      })
      .where(eq(users.id, id));
    await endGrants(tx, { userId: id }, caller.userId, reason);
    const certRows = await tx
      .update(certs)
      .set({ revokedAt: now })
      .where(and(isNull(certs.revokedAt), eq(certs.ownerId, id)))
      .returning({ id: certs.id });
    if (certRows.length) {
      await tx.insert(revocations).values(
        certRows.map((c) => ({
          targetType: "cert" as const,
          targetId: c.id,
          reason,
          revokedBy: caller.userId,
        })),
      );
    }
    await appendAudit(
      "user.removed",
      caller.userId,
      null,
      {
        userId: id,
        email: user.email,
        revokedCerts: certRows.length,
      },
      tx,
    );
    return certRows.length;
  });

  // After the commit, each with its own license.revoked entry and SSE push.
  // The person is already disabled, so mtls.ts refuses them meanwhile.
  const revokedLicenses = await revokeUserLicenses(id, caller.userId, reason);
  const onward = await reconcileSharesBy(
    id,
    caller.userId,
    "the person who shared was disabled",
  );
  revokedLicenses.push(...onward.revokedLicenses);
  return {
    id,
    status: "disabled",
    revokedCerts,
    revokedLicenses,
    portalUrl: process.env.PKI_PORTAL_URL || null,
  };
});
