/**
 * @module utils/attestation-nonces
 * Single-use, short-lived nonces proving a device holds its key
 * (api/attest.post.ts, utils/device-auth.ts, utils/enrollment.ts). Issued
 * unauthenticated, so per-device and global caps bound table growth (T-04);
 * enrollment has its own pool/cap so flooding cannot evict attestation nonces.
 * Kept in Postgres, so any server process accepts a nonce another one issued (T-12).
 */
import { randomBytes } from "node:crypto";
import { count, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import { deviceNonces } from "../db/schema.ts";

const TTL_MS = 60_000;

// Caps (threat model T-04): /api/attest/nonce needs no credentials, so
// without them anyone could grow this map without bound. Per device, the
// oldest outstanding nonce is dropped (an agent uses its nonce within
// milliseconds); past the global cap, new requests are refused.
/** Maximum outstanding nonces per device id, in either pool; the oldest is evicted past this. */
export const MAX_PER_DEVICE = 8;
/** Maximum outstanding attestation nonces overall; new requests are refused past this. */
export const MAX_TOTAL = 10_000;
/** Maximum outstanding enrollment nonces overall (separate pool from attestation). */
export const MAX_ENROLL_TOTAL = 2_000;

/** Thrown by issueNonce() when a pool is at its global cap; the nonce routes answer 429 for it. */
export class NonceCapacityError extends Error {}

/**
 * Issues a fresh single-use nonce for `deviceId` (60 s TTL), evicting that
 * device's oldest nonce when it is already at MAX_PER_DEVICE.
 * Called by: api/attest/nonce.post.ts ("attest") and api/enroll/nonce.post.ts ("enroll", with the
 * key fingerprint as the device id).
 * @param deviceId - the device the nonce is bound to; consumption must present the same id.
 * @param pool - "attest" (default) or the separate "enroll" pool with its own cap.
 * @returns the nonce (base64url, 32 random bytes).
 * @throws NonceCapacityError when the pool is at its global cap.
 */
export async function issueNonce(
  deviceId: string,
  pool: "attest" | "enroll" = "attest",
): Promise<string> {
  const nonce = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    // One issue at a time per device, or concurrent ones would all get past its cap.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${deviceId}))`);
    await tx.delete(deviceNonces).where(lt(deviceNonces.expiresAt, new Date()));
    const oldest = tx
      .select({ nonce: deviceNonces.nonce })
      .from(deviceNonces)
      .where(eq(deviceNonces.deviceId, deviceId))
      .orderBy(desc(deviceNonces.expiresAt))
      .offset(MAX_PER_DEVICE - 1);
    await tx.delete(deviceNonces).where(inArray(deviceNonces.nonce, oldest));
    const limit = pool === "enroll" ? MAX_ENROLL_TOTAL : MAX_TOTAL;
    const [{ n }] = await tx
      .select({ n: count() })
      .from(deviceNonces)
      .where(eq(deviceNonces.pool, pool));
    if (n >= limit) throw new NonceCapacityError("too many outstanding nonces");
    await tx.insert(deviceNonces).values({
      nonce,
      deviceId,
      pool,
      expiresAt: new Date(Date.now() + TTL_MS),
    });
  });
  return nonce;
}

/**
 * Consumes `nonce` for `deviceId`: true only if it exists, is unexpired and
 * was issued to that device. The entry is removed first, so even a failing
 * signature check burns the nonce (no retry/replay against it).
 * Called by: authenticateDevice() in utils/device-auth.ts and handleEnroll() in
 * utils/enrollment.ts.
 * @param nonce - the nonce presented by the device.
 * @param deviceId - the device presenting it.
 * @returns whether the nonce was valid for this device.
 */
export async function consumeNonce(
  nonce: string,
  deviceId: string,
): Promise<boolean> {
  // DELETE ... RETURNING, so two processes can't both accept it.
  const [entry] = await db
    .delete(deviceNonces)
    .where(eq(deviceNonces.nonce, nonce))
    .returning();
  if (!entry) return false;
  if (entry.expiresAt.getTime() < Date.now()) return false;
  return entry.deviceId === deviceId;
}
