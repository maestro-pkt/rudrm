// GET /api/admin/rekey - who has yet to move off a user CA that is being replaced. Admin only.
import { eq } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { certs, users } from "../../db/schema";
import { requireAdmin } from "../../utils/auth";
import { certState } from "../../utils/cert-standing";
import { movement } from "../../utils/rekey";
import { issuers } from "../../utils/trust";

/**
 * @module api/admin/rekey.get
 * GET /api/admin/rekey - for each retiring user CA, how many active people
 * have enrolled a certificate of the new one, and who hasn't. This is what
 * counts before the old CA is retired: a certificate made in the portal but
 * not added here signs nobody in. Empty when no CA is retiring. Admin cert
 * only. Read-only.
 *
 * Called by: loadUsers() in app/pages/admin.vue.
 * @returns movement()'s per-CA summary (utils/rekey.ts).
 * @throws 401 without a user certificate, 403 for a non-admin.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const people = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.status, "active"));
  const usable = (await db.select().from(certs)).filter(
    (c) => c.ownerType === "user" && certState(c) === "valid",
  );
  return movement(
    people.map((p) => ({
      email: p.email,
      issuers: usable.filter((c) => c.ownerId === p.id).map((c) => c.issuer),
    })),
    issuers(),
  );
});
