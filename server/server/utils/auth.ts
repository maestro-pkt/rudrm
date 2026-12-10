// Caller checks shared by the user-facing routes. mtls.ts has already
// verified the cert and mapped it to an active user or device; these only
// decide whether that caller may use a given route.
import { eq } from "drizzle-orm";
import { createError, type H3Event } from "h3";
import { db } from "../db";
import { users } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";

export type UserContext = Extract<MtlsContext, { ownerType: "user" }>;

/** The calling user, or a 401 for no cert / a device cert. */
export function requireUser(event: H3Event): UserContext {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({ statusCode: 401, statusMessage: "a user client certificate is required" });
  }
  return mtls;
}

export async function isAdmin(userId: string): Promise<boolean> {
  const [row] = await db.select({ isAdmin: users.isAdmin }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.isAdmin === true;
}

/**
 * The calling user if they're an admin, else 403. Read from the DB on every
 * request, like everything else mtls.ts maps, so removing the flag takes
 * effect at once.
 */
export async function requireAdmin(event: H3Event): Promise<UserContext> {
  const caller = requireUser(event);
  if (!(await isAdmin(caller.userId))) {
    throw createError({ statusCode: 403, statusMessage: "admin role required" });
  }
  return caller;
}
