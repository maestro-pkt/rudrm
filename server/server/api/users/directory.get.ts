// GET /api/users/directory - plan.md §8: "a recipient picker (directory
// of enrolled mTLS identities, filtered by canReceive)". Backend for a
// picker UI - just
// enough to drive Share with… and the content-creation recipient list
// without hand-typing emails.
import { and, eq, ne } from "drizzle-orm";
import { createError, defineEventHandler } from "h3";
import { db } from "../../db";
import { users } from "../../db/schema";
import type { MtlsContext } from "../../middleware/mtls";
import { hasUsableCert } from "../../utils/recipients";

/**
 * @module api/users/directory.get
 * GET /api/users/directory - recipient-picker backend: enrolled, active,
 * canReceive people with a usable cert (utils/recipients.ts), excluding the
 * caller. User cert only. Email/display only - no keys or content.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({ statusCode: 401, statusMessage: "a user client certificate is required" });
  }

  const rows = await db
    .select({ id: users.id, email: users.email, displayName: users.displayName, userNumber: users.userNumber })
    .from(users)
    .where(and(eq(users.canReceive, true), eq(users.status, "active"), ne(users.id, mtls.userId)));

  // Only people who could sign in to open it (recipients.ts).
  const usable = await Promise.all(rows.map((r) => hasUsableCert(r.id)));
  return rows.filter((_, i) => usable[i]);
});
