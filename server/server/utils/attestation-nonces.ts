import { randomBytes } from "node:crypto";

// In-memory, single-use, short-lived nonces for device attestation
// (plan.md §6). Same single-process caveat as events.ts's pub/sub - fine
// for this skeleton, not multi-instance-safe.
const TTL_MS = 60_000;

interface NonceEntry {
  deviceId: string;
  // "enrol" nonces (unauthenticated callers, utils/enrolment.ts) have their own
  // cap, so flooding them can't use up the attestation nonces' room.
  pool: "attest" | "enrol";
  expiresAt: number;
}

const nonces = new Map<string, NonceEntry>();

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
export const MAX_PER_DEVICE = 8;
export const MAX_TOTAL = 10_000;
export const MAX_ENROL_TOTAL = 2_000;

export class NonceCapacityError extends Error {}

export function issueNonce(deviceId: string, pool: "attest" | "enrol" = "attest"): string {
  sweep();
  const mine = [...nonces].filter(([, e]) => e.deviceId === deviceId);
  if (mine.length >= MAX_PER_DEVICE) {
    mine.sort((x, y) => x[1].expiresAt - y[1].expiresAt);
    for (const [n] of mine.slice(0, mine.length - MAX_PER_DEVICE + 1)) nonces.delete(n);
  }
  const limit = pool === "enrol" ? MAX_ENROL_TOTAL : MAX_TOTAL;
  if ([...nonces.values()].filter((e) => e.pool === pool).length >= limit) throw new NonceCapacityError("too many outstanding nonces");
  const nonce = randomBytes(32).toString("base64url");
  nonces.set(nonce, { deviceId, pool, expiresAt: Date.now() + TTL_MS });
  return nonce;
}

// Single-use: consuming a nonce removes it, whether or not the signature
// over it later checks out.
export function consumeNonce(nonce: string, deviceId: string): boolean {
  const entry = nonces.get(nonce);
  nonces.delete(nonce);
  if (!entry) return false;
  if (entry.expiresAt < Date.now()) return false;
  return entry.deviceId === deviceId;
}
