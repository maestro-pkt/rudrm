// POST /api/attest - plan.md §6 step 2: verify the device's signature
// over the nonce from POST /api/attest/nonce, proving live possession of
// its ML-DSA private key. No mTLS cert required (see mtls.ts's
// exemption) - this route IS the device authentication.
//
// What this proves: the caller holds the ML-DSA private key matching an
// enrolled, non-revoked device cert, checked fresh (a single-use nonce,
// not a cached/replayed signature). What this does NOT prove: that the
// key is TPM-sealed (this repo's agent reads it from a PEM file - see
// CLAUDE.md), or anything about a TPM quote/boot-state (not implemented
// at all - plan.md's "plus a TPM ECDSA quote" is not built). 
// The returned attestationToken is what makes a browser session Tier E
// (utils/tier-e.ts, threat model T-01).
import { eq } from "drizzle-orm";
import { defineEventHandler, readBody } from "h3";
import { db } from "../db";
import { devices } from "../db/schema";
import { appendAudit } from "../utils/audit";
import { authenticateDevice, type DeviceSignedFields } from "../utils/device-auth";
import { ATTESTATION_TTL_SECONDS, issueAttestationToken } from "../utils/tier-e";

export default defineEventHandler(async (event) => {
  const body = await readBody<DeviceSignedFields>(event);
  // Empty purpose: the signed bytes are just the nonce (milestone 6 wire format).
  const { device, fingerprint } = await authenticateDevice(body, "");

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(devices).set({ lastAttestationAt: now }).where(eq(devices.id, device.id));
    await appendAudit("device.attested", null, null, { deviceId: device.id }, tx);
  });

  const { token, expiresAt } = await issueAttestationToken(device, fingerprint, now);
  return {
    attested: true,
    deviceId: device.id,
    verifiedAt: now,
    attestationToken: token,
    attestationExpiresAt: expiresAt,
    attestationTtlSeconds: ATTESTATION_TTL_SECONDS,
  };
});
