/**
 * @module utils/live-lease
 * The check behind everything served under a browser lease: it exists, is the
 * caller's, is bound to the certificate they present, and hasn't ended.
 */
import { eq } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { leases, licenses } from "../db/schema.ts";
import type { UserContext } from "./auth.ts";

/**
 * The caller's lease and its license (async DB reads).
 * Called by: api/segment/[id].get.ts, api/lease/[id]/font.get.ts, and api/annotations/index.get.ts
 * and index.post.ts.
 * @param caller - the signed-in user.
 * @param leaseId - an id already checked to be a UUID.
 * @param graceMs - how long after its end the lease still counts. Only for requests that
 *   answer with nothing protected (saving annotations).
 * @returns the lease row, its license row, and the lease's segment ids.
 * @throws 404 unknown lease, 403 someone else's, 401 ended or revoked.
 */
export async function requireLiveLease(
  caller: UserContext,
  leaseId: string,
  graceMs = 0,
) {
  const [lease] = await db
    .select()
    .from(leases)
    .where(eq(leases.id, leaseId))
    .limit(1);
  if (!lease)
    throw createError({ statusCode: 404, statusMessage: "lease not found" });
  const [license] = await db
    .select()
    .from(licenses)
    .where(eq(licenses.id, lease.licenseId))
    .limit(1);
  // Same channel binding as /api/lease: its key material was encapsulated for a specific cert.
  if (
    license &&
    (license.userId !== caller.userId ||
      license.certFingerprint !== caller.fingerprint)
  ) {
    throw createError({
      statusCode: 403,
      statusMessage: "lease does not belong to you",
    });
  }
  const now = Date.now();
  /** Whether this end has passed, grace included; false when there is none. */
  const over = (end: Date | null) => !!end && now > end.getTime() + graceMs;
  if (over(lease.revokedAt))
    throw createError({ statusCode: 401, statusMessage: "lease revoked" });
  if (over(lease.expiresAt))
    throw createError({ statusCode: 401, statusMessage: "lease expired" });
  if (!license || over(license.revokedAt))
    throw createError({ statusCode: 401, statusMessage: "license revoked" });
  return { lease, license, segmentIds: lease.segmentIds as string[] };
}
