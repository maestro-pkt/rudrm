// Application-layer device authentication (CLAUDE.md "Tier E device
// attestation"): rustls can't present an ML-DSA client cert, so rudrm-agent
// proves possession of its enrolled device key by signing a single-use,
// server-issued nonce (POST /api/attest/nonce) plus a purpose string that
// names exactly what the request is for. Binding the purpose into the
// signed bytes means a signature captured for one action (say, redeeming
// grant A) can't be replayed as another (redeeming grant B, or leasing),
// on top of the nonce itself being single-use.
//
// Signed bytes: UTF-8 of `${nonce}` when purpose is empty (plain
// attestation - unchanged from milestone 6's wire format), otherwise
// `${nonce}\n${purpose}`.
//
// A device enrolled with a TPM key (devices.tpm_public_key_spki_der) also
// signs the same bytes with it (ECDSA P-256, SHA-256, r||s): ML-DSA-65 for
// the post-quantum half, the TPM for a key that can't leave the machine.
// DEVICE_REQUIRE_TPM=1 refuses devices without one.
import { createHash, createPublicKey, verify } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { certs, devices, users } from "../db/schema.ts";
import { consumeNonce } from "./attestation-nonces.ts";
import { assertUuid } from "./ids.ts";
import { importMlDsa65PublicKeySpki, verifyMlDsa65 } from "./pqc.ts";

export interface DeviceSignedFields {
  deviceId: string;
  nonce: string;
  signature: string; // base64
  tpmSignature?: string; // base64, 64 bytes
}

export type KeyStorage = "tpm" | "software";

export interface AuthenticatedDevice {
  device: typeof devices.$inferSelect;
  // The device cert's SHA-256 fingerprint - the channel-binding value
  // (cnf.x5t#S256) for anything issued to this device, mirroring how
  // browser licenses bind to the user cert's fingerprint.
  fingerprint: string;
  keyStorage: KeyStorage;
}

function tpmSignatureVerifies(spkiDerBase64: string, data: Buffer, signature: unknown): boolean {
  if (typeof signature !== "string") return false;
  const key = createPublicKey({ key: Buffer.from(spkiDerBase64, "base64"), format: "der", type: "spki" });
  return verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64"));
}

export function deviceSigningInput(nonce: string, purpose: string): Buffer {
  return Buffer.from(purpose ? `${nonce}\n${purpose}` : nonce, "utf8");
}

// Hash of a value too large/structured to put in the purpose line
// verbatim (e.g. a KEM public key + segment list).
export function purposeDigest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

/** What a lease is for: the key it's wrapped to, the segments, the lease it renews. */
export function leaseRequestDigest(b: { clientKemPub: { pub: string }; segmentIds: string[]; previousLeaseId?: string }): string {
  return purposeDigest(`${b.clientKemPub.pub}\n${b.segmentIds.join(",")}\n${b.previousLeaseId ?? ""}`);
}

// What a device signs for one browser Tier E lease. rudrm-agent builds the
// identical string (agent/src/device_api.rs) - change both together.
export function tierELeasePurpose(b: Parameters<typeof leaseRequestDigest>[0] & { licenseId: string }): string {
  return `tier-e-lease\n${b.licenseId}\n${leaseRequestDigest(b)}`;
}

export async function authenticateDevice(
  fields: Partial<DeviceSignedFields> | undefined,
  purpose: string,
): Promise<AuthenticatedDevice> {
  if (!fields?.deviceId || !fields?.nonce || !fields?.signature) {
    throw createError({ statusCode: 400, statusMessage: "deviceId, nonce and signature are required" });
  }
  assertUuid(fields.deviceId, "deviceId");

  const [certRow] = await db
    .select()
    .from(certs)
    .where(
      and(
        eq(certs.ownerType, "device"),
        eq(certs.ownerId, fields.deviceId),
        eq(certs.hierarchy, "pq"),
        isNull(certs.revokedAt),
      ),
    )
    .limit(1);
  if (!certRow || !certRow.publicKeySpkiDer) {
    throw createError({ statusCode: 404, statusMessage: "device not enrolled" });
  }

  const [deviceRow] = await db.select().from(devices).where(eq(devices.id, fields.deviceId)).limit(1);
  if (!deviceRow || deviceRow.status !== "active") {
    throw createError({ statusCode: 401, statusMessage: "device is not active" });
  }
  // A disabled person's device can't act for them (threat model T-05): before
  // this it could still redeem a clip grant issued before they were disabled.
  const [owner] = await db.select({ status: users.status }).from(users).where(eq(users.id, deviceRow.userId)).limit(1);
  if (owner?.status !== "active") {
    throw createError({ statusCode: 401, statusMessage: "device owner is not active" });
  }

  // Consumed before verifying, so a bad signature still burns the nonce.
  if (!consumeNonce(fields.nonce, fields.deviceId)) {
    throw createError({ statusCode: 401, statusMessage: "invalid, expired, or reused nonce" });
  }

  const verified = verifyMlDsa65(
    importMlDsa65PublicKeySpki(certRow.publicKeySpkiDer),
    deviceSigningInput(fields.nonce, purpose),
    Buffer.from(fields.signature, "base64"),
  );
  if (!verified) {
    throw createError({ statusCode: 401, statusMessage: "signature does not verify" });
  }

  // After the ML-DSA check, so the nonce is spent either way.
  const tpmKey = deviceRow.tpmPublicKeySpkiDer;
  if (tpmKey) {
    if (!fields.tpmSignature) throw createError({ statusCode: 401, statusMessage: "TPM signature required" });
    if (!tpmSignatureVerifies(tpmKey, deviceSigningInput(fields.nonce, purpose), fields.tpmSignature)) {
      throw createError({ statusCode: 401, statusMessage: "TPM signature does not verify" });
    }
  } else if (process.env.DEVICE_REQUIRE_TPM === "1") {
    throw createError({ statusCode: 401, statusMessage: "device has no TPM key" });
  }

  return { device: deviceRow, fingerprint: certRow.fingerprintSha256, keyStorage: tpmKey ? "tpm" : "software" };
}
