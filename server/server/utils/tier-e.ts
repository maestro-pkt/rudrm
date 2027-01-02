/**
 * @module utils/tier-e
 * Tier E is proven, not declared (threat model T-01; plan.md §6: "A Tier D
 * user cannot fake Tier E without an enrolled device key").
 *
 * POST /api/attest, after rudrm-agent signs a single-use nonce with its device
 * key, returns an attestation token: ML-DSA-signed with the license key,
 * naming the device, valid for ATTESTATION_TTL_SECONDS. In the
 * browser the extension gets it from the agent and hands it to the viewer.
 * A Tier E license needs one. Any enrolled person may use any enrolled device,
 * so the token says which machine, and the caller's certificate says who. The token
 * gets no keys: every Tier E lease to a browser needs that same device's
 * signature over the lease request, its KEM key included
 * (utils/device-auth.ts tierELeasePurpose, checked in utils/lease-core.ts).
 *
 * What the token itself doesn't say: that the device's TPM is genuine or its
 * boot state good (threat model T-15). authenticateDevice() (utils/device-auth.ts)
 * requires those, before a token is issued and at every lease, only of devices an
 * administrator hasn't exempted, and only under
 * DEVICE_ATTESTATION=require.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { devices } from "../db/schema.ts";
import type { AuthenticatedDevice } from "./device-auth.ts";
import {
  signAttestation,
  verifyCompact,
  type AttestationPayload,
} from "./license-token.ts";

/** Attestation token lifetime (5 minutes). */
export const ATTESTATION_TTL_SECONDS = 300;

/**
 * Mints a signed attestation token for an authenticated device (async signing).
 * Called by: api/attest.post.ts.
 * @param auth - the authenticated device (+ fingerprint, key storage) from utils/device-auth.ts.
 * @param now - issuance time (injectable for tests).
 * @returns the token and its expiry.
 */
export async function issueAttestationToken(
  { device, fingerprint, keyStorage }: AuthenticatedDevice,
  now = new Date(),
) {
  const exp = new Date(now.getTime() + ATTESTATION_TTL_SECONDS * 1000);
  const token = await signAttestation({
    jti: randomUUID(),
    deviceId: device.id,
    cnf: { "x5t#S256": fingerprint },
    keyStorage,
    iat: now.toISOString(),
    exp: exp.toISOString(),
  });
  return { token, expiresAt: exp };
}

/**
 * Throws the standard 403 for a Tier E refusal.
 * Called by: requireDeviceAttestation().
 */
function refuse(message: string): never {
  throw createError({ statusCode: 403, statusMessage: message });
}

/**
 * The attested device, or a 403 saying why not.
 * Verifies the token, its expiry, the expected device (if given), and that the
 * device is still enrolled/active with the same key (async DB read).
 * Called by: api/license.post.ts, for a Tier E license.
 * @param token - the attestation token from POST /api/attest.
 * @param deviceId - when set, the token must name this device.
 * @returns the device's id and the token's id (jti).
 * @throws 403 (h3) for a missing/invalid/expired token or a device that no longer qualifies.
 */
export async function requireDeviceAttestation(
  token: unknown,
  deviceId?: string | null,
) {
  if (!token || typeof token !== "string") {
    refuse(
      "tier E needs a managed device: attest with rudrm-agent and send its attestation token",
    );
  }
  let p: AttestationPayload;
  try {
    p = verifyCompact<AttestationPayload>(token, "DRM-ATTESTATION");
  } catch {
    refuse("attestation token is not valid");
  }
  // Negated so that an unreadable date (NaN) counts as expired.
  if (!(new Date(p.exp).getTime() > Date.now()))
    refuse("attestation token has expired; attest again");
  if (deviceId && p.deviceId !== deviceId)
    refuse("this license was issued to a different device");

  // Still enrolled, active, and the same key.
  const [device] = await db
    .select()
    .from(devices)
    .where(eq(devices.id, p.deviceId))
    .limit(1);
  if (!device || device.status !== "active")
    refuse("attested device is not active");
  if (device.keyFingerprint !== p.cnf["x5t#S256"])
    refuse("attested device's key is no longer enrolled");
  return { deviceId: device.id, jti: p.jti };
}
