// DELETE /api/admin/users/:id - remove a person. Admin only.
// Their row stays (content, licenses and the audit log point at it), but
// everything that let them in is ended at once: the account is disabled with
// every role off, their user certificates and devices are revoked in the
// database (so mtls.ts and attestation refuse them on the next request, no
// CRL or restart needed), and their open licenses are revoked with the SSE
// push. Revoking the certificate at the CA is the admin's other half:
// pki/user-pki.sh remove <email> (docs/user-management.md).
import { and, eq, inArray, isNull } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import { certs, devices, revocations, users } from "../../../db/schema";
import { appendAudit } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { revokeUserLicenses } from "../../../utils/revoke";

export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 404, statusMessage: "not found" });
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!user) throw createError({ statusCode: 404, statusMessage: "not found" });
  if (id === caller.userId) throw createError({ statusCode: 400, statusMessage: "you can't remove yourself" });

  const now = new Date();
  const reason = "user removed by admin";
  const { revokedCerts, revokedDevices } = await db.transaction(async (tx) => {
    await tx.update(users)
      .set({ status: "disabled", canCreate: false, canReceive: false, isAdmin: false })
      .where(eq(users.id, id));
    const deviceRows = await tx.select({ id: devices.id }).from(devices)
      .where(and(eq(devices.userId, id), eq(devices.status, "active")));
    const deviceIds = deviceRows.map((d) => d.id);
    if (deviceIds.length) {
      await tx.update(devices).set({ status: "revoked" }).where(inArray(devices.id, deviceIds));
    }
    const certRows = await tx.update(certs).set({ revokedAt: now })
      .where(and(
        isNull(certs.revokedAt),
        deviceIds.length
          ? inArray(certs.ownerId, [id, ...deviceIds])
          : eq(certs.ownerId, id),
      ))
      .returning({ id: certs.id });
    const rows = [
      ...certRows.map((c) => ({ targetType: "cert" as const, targetId: c.id, reason, revokedBy: caller.userId })),
      ...deviceIds.map((d) => ({ targetType: "device" as const, targetId: d, reason, revokedBy: caller.userId })),
    ];
    if (rows.length) await tx.insert(revocations).values(rows);
    await appendAudit("user.removed", caller.userId, null, {
      userId: id,
      email: user.email,
      revokedCerts: certRows.length,
      revokedDevices: deviceIds.length,
    }, tx);
    return { revokedCerts: certRows.length, revokedDevices: deviceIds.length };
  });

  // After the commit, each with its own license.revoked entry and SSE push.
  // The person is already disabled, so mtls.ts refuses them meanwhile.
  const revokedLicenses = await revokeUserLicenses(id, caller.userId, reason);
  return {
    id,
    status: "disabled",
    revokedCerts,
    revokedDevices,
    revokedLicenses,
    pkiCommand: `.\\pki\\user-pki.ps1 remove ${user.email}`,
  };
});
