/**
 * @module utils/recipients
 * Who content can be sent to (threat model T-06): the one rule behind the
 * recipient picker (GET /api/users/directory), addressing at creation and on
 * edit, and shares. Before this the directory listed mallory, whose only cert
 * is on the CRL, and POST /api/content checked neither status nor canReceive.
 * A person counts only if they're active, allowed to receive, and hold a
 * user cert that's enrolled, unexpired, and not revoked (DB or CRL), i.e.
 * one they could actually sign in with.
 */
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "../db/index.ts";
import { certs, users } from "../db/schema.ts";
import { certStanding } from "./cert-standing.ts";

/** An address as accounts hold it: trimmed and lowercased. */
export const normalizeEmail = (email: unknown): string =>
  typeof email === "string" ? email.trim().toLowerCase() : "";

/** What a sender may learn about an address or user number. */
export type RecipientStatus = "ok" | "unknown" | "cannot_receive";

/**
 * Whether content could be addressed to the person with this address or user number. Names them only
 * when it could, which is what the directory already lists.
 * Called by: api/recipients/check.post.ts.
 * @param by - which field `query` is.
 * @param query - a normalized email, or a user number.
 */
export async function checkRecipient(
  by: "email" | "userNumber",
  query: string,
) {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(by === "email" ? users.email : users.userNumber, query))
    .limit(1);
  const status: RecipientStatus = !user
    ? "unknown"
    : (await canBeAddressed(user))
      ? "ok"
      : "cannot_receive";
  return status === "ok"
    ? {
        query,
        status,
        email: user!.email,
        displayName: user!.displayName,
        userNumber: user!.userNumber,
      }
    : { query, status };
}

/**
 * Whether `userId` holds a user cert they could actually sign in with:
 * enrolled, unexpired, not revoked in the DB or on the CRL (async DB+CRL read).
 * Called by: canBeAddressed() here and api/users/directory.get.ts.
 * @param userId - the person to check.
 * @param reader - `db`, or the caller's transaction.
 */
export async function hasUsableCert(
  userId: string,
  reader: Pick<typeof db, "select"> = db,
): Promise<boolean> {
  const now = new Date();
  const rows = await reader
    .select({
      hierarchy: certs.hierarchy,
      issuer: certs.issuer,
      serialNumber: certs.serialNumber,
    })
    .from(certs)
    .where(
      and(
        eq(certs.ownerType, "user"),
        eq(certs.ownerId, userId),
        isNull(certs.revokedAt),
        gt(certs.notAfter, now),
      ),
    );
  return rows.some((r) => certStanding(r) === "good");
}

/**
 * Whether `user` may be addressed/shared to at all: active, canReceive, and a usable cert (async).
 * Called by: api/content.post.ts, api/content/[id].patch.ts and api/share.post.ts.
 * @param user - the user row (already loaded by the caller).
 * @param reader - `db`, or the caller's transaction.
 */
export async function canBeAddressed(
  user: typeof users.$inferSelect,
  reader: Pick<typeof db, "select"> = db,
): Promise<boolean> {
  return (
    user.status === "active" &&
    user.canReceive &&
    (await hasUsableCert(user.id, reader))
  );
}
