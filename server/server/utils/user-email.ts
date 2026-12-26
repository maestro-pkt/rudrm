// Finding a person by the address someone typed.
import { sql } from "drizzle-orm";
import { users } from "../db/schema";

/**
 * @module utils/user-email
 * The condition that matches a user by email, ignoring case and surrounding
 * spaces. Addresses are stored as they were first given (the seeded
 * administrator's is the certificate's name), so both sides are lowered.
 * Called by: api/content.post.ts, api/content/[id].patch.ts, api/share.post.ts
 * and api/admin/users/index.post.ts.
 * @param email - the address as typed.
 */
export const emailIs = (email: unknown) => sql`lower(${users.email}) = ${String(email ?? "").trim().toLowerCase()}`;
