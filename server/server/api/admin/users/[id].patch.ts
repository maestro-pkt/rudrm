// PATCH /api/admin/users/:id - {status?, canCreate?, canReceive?, isAdmin?}. Admin only.
// Disabling a user takes effect at once: mtls.ts refuses their cert on the
// next request, and their live licenses are revoked (with the SSE push) so
// open viewers wipe now rather than at lease expiry. An admin can't disable
// or demote themselves, so the last admin can't lock everyone out.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../db";
import { users } from "../../../db/schema";
import { appendAudit } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { revokeUserLicenses } from "../../../utils/revoke";

interface Body {
  status?: "active" | "disabled";
  canCreate?: boolean;
  canReceive?: boolean;
  isAdmin?: boolean;
}

function bad(message: string): never {
  throw createError({ statusCode: 400, statusMessage: message });
}

/**
 * @module api/admin/users/[id].patch
 * PATCH /api/admin/users/:id {status?, canCreate?, canReceive?, isAdmin?} -
 * admin cert only. Disabling takes effect at once (mtls.ts refuses next
 * request; live licenses revoked with SSE pushes). An admin cannot disable
 * or demote themselves, so the last admin can't lock everyone out. 400 for
 * an unknown/invalid field, 404 unknown id. Audited.
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body = (await readBody<Body>(event)) ?? {};
  const unknown = Object.keys(body).filter((k) => !["status", "canCreate", "canReceive", "isAdmin"].includes(k));
  if (unknown.length) bad(`unknown field(s): ${unknown.join(", ")}`);
  if (body.status !== undefined && body.status !== "active" && body.status !== "disabled") bad("status must be 'active' or 'disabled'");
  if (body.canCreate !== undefined && typeof body.canCreate !== "boolean") bad("canCreate must be a boolean");
  if (body.canReceive !== undefined && typeof body.canReceive !== "boolean") bad("canReceive must be a boolean");
  if (body.isAdmin !== undefined && typeof body.isAdmin !== "boolean") bad("isAdmin must be a boolean");
  if (Object.keys(body).length === 0) bad("nothing to change");

  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!user) throw createError({ statusCode: 404, statusMessage: "not found" });
  if (id === caller.userId && (body.status === "disabled" || body.isAdmin === false)) {
    bad("you can't disable or demote yourself");
  }

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(users).set(body).where(eq(users.id, id)).returning();
    await appendAudit("user.updated", caller.userId, null, { userId: id, ...body }, tx);
    return row;
  });
  // After the commit, each with its own license.revoked entry and SSE push.
  let revokedLicenses: string[] = [];
  if (body.status === "disabled" && user.status !== "disabled") {
    revokedLicenses = await revokeUserLicenses(id, caller.userId, "user disabled by admin");
  }
  return {
    id,
    status: updated.status,
    canCreate: updated.canCreate,
    canReceive: updated.canReceive,
    isAdmin: updated.isAdmin,
    revokedLicenses,
  };
});
