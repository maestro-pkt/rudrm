/**
 * @module utils/auth
 * Caller checks shared by user-facing routes. middleware/mtls.ts has already
 * verified the cert and mapped it to an active user or device; this module
 * only decides whether that caller may use a given route (user only, admin).
 * Admin status is read from the DB on every request so removing the flag
 * takes effect at once.
 */
import { eq } from "drizzle-orm";
import { createError, type H3Event } from "h3";
import { db } from "../db";
import { users } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";

/** The mtls context narrowed to a user owner (device certs excluded). */
export type UserContext = Extract<MtlsContext, { ownerType: "user" }>;

/**
 * The calling user, or a 401 for no cert / a device cert.
 * Called by: requireAdmin() here and most user-facing routes (content, annotations, requests,
 * revocation, segments, api/me).
 * @param event - the current request.
 * @throws 401 without a user identity.
 */
export function requireUser(event: H3Event): UserContext {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required",
    });
  }
  return mtls;
}

/**
 * Whether `userId` currently has the admin flag (async DB read).
 * Called by: requireAdmin(), api/content/[id]/access.get.ts, and the license and share revoke
 * routes.
 * @param userId - the user to check.
 * @returns true only if the row exists and isAdmin is set.
 */
export async function isAdmin(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.isAdmin === true;
}

/**
 * The calling user if they're an admin, else 403. Read from the DB on every
 * request, like everything else mtls.ts maps, so removing the flag takes
 * effect at once.
 * Called by: every /api/admin route.
 * @param event - the current request.
 * @throws 401 without a user certificate, 403 for a user who is not an admin.
 */
export async function requireAdmin(event: H3Event): Promise<UserContext> {
  const caller = requireUser(event);
  if (!(await isAdmin(caller.userId))) {
    throw createError({
      statusCode: 403,
      statusMessage: "admin role required",
    });
  }
  return caller;
}
