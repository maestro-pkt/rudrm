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
import { reconcileSharesBy, revokeUserLicenses } from "../../../utils/revoke";

/** The PATCH body: every field optional, at least one required. */
interface Body {
  status?: "active" | "disabled";
  canCreate?: boolean;
  canReceive?: boolean;
  isAdmin?: boolean;
}

/**
 * Refuses the request with a 400.
 * Called by: the handler below.
 * @param message - what is wrong, shown to the admin.
 */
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
 *
 * Called by: setUser() in app/pages/admin.vue.
 * @returns the person's new status and roles, and `revokedLicenses` (ids; empty unless this
 *   disabled them).
 * @throws 401 without a user certificate, 403 for a non-admin, 400, 404 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body = (await readBody<Body>(event)) ?? {};
  const unknown = Object.keys(body).filter(
    (k) => !["status", "canCreate", "canReceive", "isAdmin"].includes(k),
  );
  if (unknown.length) bad(`unknown field(s): ${unknown.join(", ")}`);
  if (
    body.status !== undefined &&
    body.status !== "active" &&
    body.status !== "disabled"
  )
    bad("status must be 'active' or 'disabled'");
  if (body.canCreate !== undefined && typeof body.canCreate !== "boolean")
    bad("canCreate must be a boolean");
  if (body.canReceive !== undefined && typeof body.canReceive !== "boolean")
    bad("canReceive must be a boolean");
  if (body.isAdmin !== undefined && typeof body.isAdmin !== "boolean")
    bad("isAdmin must be a boolean");
  if (Object.keys(body).length === 0) bad("nothing to change");

  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!user) throw createError({ statusCode: 404, statusMessage: "not found" });
  if (
    id === caller.userId &&
    (body.status === "disabled" || body.isAdmin === false)
  ) {
    bad("you can't disable or demote yourself");
  }

  // Before enabling someone again, while they still count as disabled: anything of theirs that an
  // earlier disabling left unrevoked ends now rather than coming back.
  if (body.status === "active" && user.status === "disabled") {
    await reconcileSharesBy(
      id,
      caller.userId,
      "the person who shared was disabled",
    );
  }

  const updated = await db.transaction(async (tx) => {
    // Safe to pass the body straight in: unknown fields were refused above.
    const [row] = await tx
      .update(users)
      .set(body)
      .where(eq(users.id, id))
      .returning();
    await appendAudit(
      "user.updated",
      caller.userId,
      null,
      { userId: id, ...body },
      tx,
    );
    return row;
  });
  // After the commit, each with its own license.revoked entry and SSE push.
  let revokedLicenses: string[] = [];
  if (body.status === "disabled" && user.status !== "disabled") {
    revokedLicenses = await revokeUserLicenses(
      id,
      caller.userId,
      "user disabled by admin",
    );
    const onward = await reconcileSharesBy(
      id,
      caller.userId,
      "the person who shared was disabled",
    );
    revokedLicenses.push(...onward.revokedLicenses);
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
