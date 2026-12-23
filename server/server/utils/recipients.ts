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
import { isRevoked } from "./crl.ts";
import { revokedSerials } from "../middleware/mtls.ts";

// Who content can be sent to (threat model T-06): the one rule behind the
// recipient picker (GET /api/users/directory), addressing at creation and on
// edit, and shares. Before this the directory listed mallory, whose only cert
// is on the CRL, and POST /api/content checked neither status nor canReceive.
// A person counts only if they're active, allowed to receive, and hold a
// user cert that's enrolled, unexpired, and not revoked (DB or CRL), i.e.
// one they could actually sign in with.
/**
 * Whether `userId` holds a user cert they could actually sign in with:
 * enrolled, unexpired, not revoked in the DB or on the CRL (async DB+CRL read).
 * @param userId - the person to check.
 */
export async function hasUsableCert(userId: string, reader: Pick<typeof db, "select"> = db): Promise<boolean> {
  const now = new Date();
  const rows = await reader
    .select({ hierarchy: certs.hierarchy, serial: certs.serialNumber })
    .from(certs)
    .where(and(eq(certs.ownerType, "user"), eq(certs.ownerId, userId), isNull(certs.revokedAt), gt(certs.notAfter, now)));
  const crl = revokedSerials();
  return rows.some((r) => !isRevoked(r.serial, crl[r.hierarchy]));
}

/**
 * Whether `user` may be addressed/shared to at all: active, canReceive, and a usable cert (async).
 * @param user - the user row (already loaded by the caller).
 * @param reader - `db`, or the caller's transaction.
 */
export async function canBeAddressed(user: typeof users.$inferSelect, reader: Pick<typeof db, "select"> = db): Promise<boolean> {
  return user.status === "active" && user.canReceive && (await hasUsableCert(user.id, reader));
}
