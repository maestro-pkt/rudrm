// Tier E is proven, not declared (threat model T-01; plan.md §6: "A Tier D
// user cannot fake Tier E without an enrolled device key").
//
// POST /api/attest, after rudrm-agent signs a single-use nonce with its device
// key, returns an attestation token: ML-DSA-signed with the license key,
// naming the device and its owner, valid for ATTESTATION_TTL_SECONDS. In the
// browser the extension gets it from the agent and hands it to the viewer.
// A Tier E license needs one whose device belongs to the caller; every Tier E
// lease to a browser needs a fresh one from that same device, so a Tier E
// license can't outlive the device's presence by more than the token TTL.
//
// What this still doesn't prove: that the browser making the request runs on
// that device (the token is a bearer token for its owner, and the owner's cert
// is the other half), or that a TPM-enrolled device's TPM is genuine or its
// boot state good: no key attestation or PCR quote (threat model T-15).
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { certs, devices, users } from "../db/schema.ts";
import type { AuthenticatedDevice } from "./device-auth.ts";
import { signAttestation, verifyCompact, type AttestationPayload } from "./license-token.ts";

export const ATTESTATION_TTL_SECONDS = 300;

export async function issueAttestationToken(
  { device, fingerprint, keyStorage }: AuthenticatedDevice,
  now = new Date(),
) {
  const exp = new Date(now.getTime() + ATTESTATION_TTL_SECONDS * 1000);
  const token = await signAttestation({
    jti: randomUUID(),
    deviceId: device.id,
    userId: device.userId,
    cnf: { "x5t#S256": fingerprint },
    keyStorage,
    iat: now.toISOString(),
    exp: exp.toISOString(),
  });
  return { token, expiresAt: exp };
}

function refuse(message: string): never {
  throw createError({ statusCode: 403, statusMessage: message });
}

/** The caller's attested device, or a 403 saying why not. */
export async function requireDeviceAttestation(token: unknown, userId: string, deviceId?: string | null) {
  if (!token || typeof token !== "string") {
    refuse("tier E needs a managed device: attest with rudrm-agent and send its attestation token");
  }
  let p: AttestationPayload;
  try {
    p = verifyCompact<AttestationPayload>(token, "DRM-ATTESTATION");
  } catch {
    refuse("attestation token is not valid");
  }
  if (!(new Date(p.exp).getTime() > Date.now())) refuse("attestation token has expired; attest again");
  if (p.userId !== userId) refuse("attestation token is for someone else's device");
  if (deviceId && p.deviceId !== deviceId) refuse("this license was issued to a different device");

  // Still enrolled, active, owned by the caller, and the same cert.
  const [device] = await db.select().from(devices).where(eq(devices.id, p.deviceId)).limit(1);
  if (!device || device.status !== "active" || device.userId !== userId) refuse("attested device is not active");
  const [cert] = await db
    .select({ fp: certs.fingerprintSha256 })
    .from(certs)
    .where(and(eq(certs.ownerType, "device"), eq(certs.ownerId, device.id), isNull(certs.revokedAt)))
    .limit(1);
  if (!cert || cert.fp !== p.cnf["x5t#S256"]) refuse("attested device's certificate is no longer enrolled");
  const [owner] = await db.select({ status: users.status }).from(users).where(eq(users.id, userId)).limit(1);
  if (owner?.status !== "active") refuse("not active");
  return { deviceId: device.id, jti: p.jti };
}
