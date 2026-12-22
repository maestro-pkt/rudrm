// Public (see PUBLIC_PATHS in middleware/mtls.ts): tells the landing page
// whether this connection presented a usable client cert, and whose. Never
// returns content or anything beyond the caller's own identity.
import { defineEventHandler } from "h3";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { users } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";

/**
 * @module api/session.get
 * GET /api/session (public, middleware/mtls.ts PUBLIC_PATHS) - who this
 * connection's cert says we are, and why not if it failed; reports only the
 * caller's own identity, never content. The landing page's sign-in state.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls) {
    return { signedIn: false, reason: (event.context.mtlsFailure as string | undefined) ?? "client certificate required" };
  }
  if (mtls.ownerType !== "user") {
    return { signedIn: false, reason: "this is a device certificate, not a user certificate" };
  }
  const [user] = await db
    .select({ email: users.email, userNumber: users.userNumber, displayName: users.displayName, isAdmin: users.isAdmin, canCreate: users.canCreate })
    .from(users)
    .where(eq(users.id, mtls.userId))
    .limit(1);
  return { signedIn: true, email: user?.email, userNumber: user?.userNumber, displayName: user?.displayName, isAdmin: user?.isAdmin === true, canCreate: user?.canCreate === true };
});
