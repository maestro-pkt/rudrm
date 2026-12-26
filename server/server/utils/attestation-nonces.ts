import { randomBytes } from "node:crypto";

/**
 * @module utils/attestation-nonces
 * In-memory, single-use, short-lived nonces proving a device holds its key
 * (api/attest.post.ts, utils/device-auth.ts, utils/enrollment.ts). Issued
 * unauthenticated, so per-device and global caps bound memory growth (T-04);
 * enrollment has its own pool/cap so flooding cannot evict attestation nonces.
 * Single-process only, like utils/events.ts - not multi-instance-safe.
 */
const TTL_MS = 60_000;

/** One outstanding nonce: device it was issued to, which pool it belongs to, when it stops being valid. */
interface NonceEntry {
  deviceId: string;
  // "enroll" nonces (unauthenticated callers, utils/enrollment.ts) have their own
  // cap, so flooding them can't use up the attestation nonces' room.
  pool: "attest" | "enroll";
  expiresAt: number;
}

const nonces = new Map<string, NonceEntry>();

/**
 * Drops every entry past its expiry. Called on each issue so the map stays bounded without a timer.
 * Called by: issueNonce().
 */
function sweep() {
  const now = Date.now();
  for (const [nonce, entry] of nonces) {
    if (entry.expiresAt < now) nonces.delete(nonce);
  }
}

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
export function issueNonce(deviceId: string, pool: "attest" | "enroll" = "attest"): string {
  sweep();
  const mine = [...nonces].filter(([, e]) => e.deviceId === deviceId);
  if (mine.length >= MAX_PER_DEVICE) {
    mine.sort((x, y) => x[1].expiresAt - y[1].expiresAt);
    for (const [n] of mine.slice(0, mine.length - MAX_PER_DEVICE + 1)) nonces.delete(n);
  }
  const limit = pool === "enroll" ? MAX_ENROLL_TOTAL : MAX_TOTAL;
  if ([...nonces.values()].filter((e) => e.pool === pool).length >= limit) throw new NonceCapacityError("too many outstanding nonces");
  const nonce = randomBytes(32).toString("base64url");
  nonces.set(nonce, { deviceId, pool, expiresAt: Date.now() + TTL_MS });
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
export function consumeNonce(nonce: string, deviceId: string): boolean {
  const entry = nonces.get(nonce);
  nonces.delete(nonce);
  if (!entry) return false;
  if (entry.expiresAt < Date.now()) return false;
  return entry.deviceId === deviceId;
}
