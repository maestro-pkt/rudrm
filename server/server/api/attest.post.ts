// POST /api/attest - plan.md §6 step 2: verify the device's signature
// over the nonce from POST /api/attest/nonce, proving live possession of
// its ML-DSA private key. No mTLS cert required (see mtls.ts's
// exemption) - this route IS the device authentication.
//
// What this proves: the caller holds the ML-DSA private key matching an
// enrolled, non-revoked device cert, checked fresh (a single-use nonce,
// not a cached/replayed signature). A device enrolled with a TPM key also
// signs with it (utils/device-auth.ts). Whether it also proves a genuine TPM
// and a good boot depends on DEVICE_ATTESTATION: under "require",
// authenticateDevice() refuses a device whose TPM wasn't verified when it
// enrolled, or whose reported boot was rejected or isn't the current one
// (devices an admin exempted aside). Under "off" or "report" it proves neither.
// The returned attestationToken is what makes a browser session Tier E
// (utils/tier-e.ts, threat model T-01).
import { eq } from "drizzle-orm";
import { defineEventHandler, readBody } from "h3";
import { db } from "../db";
import { devices } from "../db/schema";
import { appendAudit } from "../utils/audit";
import {
  authenticateDevice,
  type DeviceSignedFields,
} from "../utils/device-auth";
import {
  ATTESTATION_TTL_SECONDS,
  issueAttestationToken,
} from "../utils/tier-e";

/**
 * @module api/attest.post
 * POST /api/attest - step 2 of device attestation: verifies the device's
 * signature over a single-use nonce (utils/device-auth.ts; ML-DSA plus TPM
 * when enrolled) and returns a 5-minute attestation token
 * (utils/tier-e.ts issueAttestationToken) bound to that device. No mTLS cert
 * (middleware/mtls.ts exact-path exemption) - this route IS the device auth.
 * Proves live key possession; a genuine TPM and good boot only under
 * DEVICE_ATTESTATION=require (see above). Audited ("device.attested").
 *
 * Called by: attest() in agent/src/attest.rs, when the extension asks rudrm-agent for a token to
 * hand to the viewer, or for the agent's `attest` command.
 * @returns `{ attested, deviceId, verifiedAt, attestationToken, attestationExpiresAt,
 *   attestationTtlSeconds }`.
 * @throws 400/401/404 from authenticateDevice() for any failed check.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<DeviceSignedFields>(event);
  // Empty purpose: the signed bytes are just the nonce (milestone 6 wire format).
  const authenticated = await authenticateDevice(body, "");
  const { device, keyStorage } = authenticated;

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(devices)
      .set({ lastAttestationAt: now })
      .where(eq(devices.id, device.id));
    await appendAudit(
      "device.attested",
      null,
      null,
      { deviceId: device.id, keyStorage },
      tx,
    );
  });

  const { token, expiresAt } = await issueAttestationToken(authenticated, now);
  return {
    attested: true,
    deviceId: device.id,
    verifiedAt: now,
    attestationToken: token,
    attestationExpiresAt: expiresAt,
    attestationTtlSeconds: ATTESTATION_TTL_SECONDS,
  };
});
