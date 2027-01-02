/**
 * @module utils/device-auth
 * Application-layer device authentication (CLAUDE.md "Tier E device
 * attestation"): rustls can't present an ML-DSA client cert, so rudrm-agent
 * proves possession of its enrolled device key by signing a single-use,
 * server-issued nonce (POST /api/attest/nonce) plus a purpose string that
 * names exactly what the request is for. Binding the purpose into the
 * signed bytes means a signature captured for one action (say, redeeming
 * grant A) can't be replayed as another (redeeming grant B, or leasing),
 * on top of the nonce itself being single-use.
 *
 * Signed bytes: UTF-8 of `${nonce}` when purpose is empty (plain
 * attestation - unchanged from milestone 6's wire format), otherwise
 * `${nonce}\n${purpose}`.
 *
 * A device enrolled with a TPM key (devices.tpm_public_key_spki_der) also
 * signs the same bytes with it (ECDSA P-256, SHA-256, r||s): ML-DSA-87 for
 * the post-quantum half, the TPM for a key that can't leave the machine.
 * Devices without one are refused unless DEVICE_REQUIRE_TPM=0.
 *
 * Used by api/attest.post.ts, api/attest/boot.post.ts, utils/clip-caller.ts,
 * utils/lease-core.ts (browser Tier E leases) and utils/enrollment.ts (the
 * signing input and digests). The nonce is consumed before verifying, so a bad
 * signature still burns it.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { eq } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db/index.ts";
import { devices } from "../db/schema.ts";
import { consumeNonce } from "./attestation-nonces.ts";
import { assertUuid } from "./ids.ts";
import { attestationMode, hardwareAllowed } from "./attestation.ts";
import { importMlDsa87PublicKeySpki, verifyMlDsa87 } from "./pqc.ts";
import { verifyQuote } from "./tpm.ts";

/** The device-signed fields a client sends: device id, single-use nonce, ML-DSA signature, optional TPM signature (all base64 except ids). */
export interface DeviceSignedFields {
  deviceId: string;
  nonce: string;
  signature: string; // base64
  tpmSignature?: string; // base64, 64 bytes
  /** TPM2_Quote by the attestation key over this request, both base64. */
  quote?: { attest: string; signature: string };
}

/** Where the device key lives: sealed in a TPM, or a software key. */
export type KeyStorage = "tpm" | "software";

/** A verified device: its row, the key fingerprint licenses bind to, and where its key is held. */
export interface AuthenticatedDevice {
  device: typeof devices.$inferSelect;
  // SHA-256 of the device's ML-DSA public key - the binding value (cnf) for
  // anything issued to this device, as browser licenses bind to the user
  // cert's fingerprint.
  fingerprint: string;
  keyStorage: KeyStorage;
}

/**
 * Verifies a TPM ECDSA P-256 signature (IEEE P1363 r||s over SHA-256).
 * Called by: authenticateDevice().
 * @param spkiDerBase64 - the device's enrolled TPM public key (base64 SPKI DER).
 * @param data - the bytes that were signed.
 * @param signature - the claimed signature (non-strings are refused).
 * @returns whether it verifies; false for a missing or malformed signature.
 */
function tpmSignatureVerifies(
  spkiDerBase64: string,
  data: Buffer,
  signature: unknown,
): boolean {
  if (typeof signature !== "string") return false;
  const key = createPublicKey({
    key: Buffer.from(spkiDerBase64, "base64"),
    format: "der",
    type: "spki",
  });
  return verify(
    "sha256",
    data,
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64"),
  );
}

/**
 * The bytes a device signs: the nonce alone, or nonce + purpose (see module note).
 * Called by: authenticateDevice() and checkQuote() here, and handleEnroll() in utils/enrollment.ts.
 * @param nonce - the single-use server-issued nonce.
 * @param purpose - the action being bound into the signature ("" for plain attestation).
 * @returns the UTF-8 bytes to sign.
 */
export function deviceSigningInput(nonce: string, purpose: string): Buffer {
  return Buffer.from(purpose ? `${nonce}\n${purpose}` : nonce, "utf8");
}

/**
 * base64url SHA-256 of a value too large or structured to put in the purpose line verbatim (e.g. a
 * KEM public key + segment list).
 * Called by: leaseRequestDigest() here and enrollPurpose() in utils/enrollment.ts.
 * @param value - the value to digest.
 * @returns the digest string for embedding in a purpose.
 */
export function purposeDigest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

/**
 * What a lease is for: the key it's wrapped to, the segments, the lease it renews.
 * Called by: tierELeasePurpose() here and the clip-lease purpose in api/clip/lease.post.ts.
 * @param b - the lease fields being bound into the signature.
 * @returns the purpose digest.
 */
export function leaseRequestDigest(b: {
  clientKemPub: { pub: string };
  segmentIds: string[];
  previousLeaseId?: string;
}): string {
  return purposeDigest(
    `${b.clientKemPub.pub}\n${b.segmentIds.join(",")}\n${b.previousLeaseId ?? ""}`,
  );
}

/**
 * What a device signs for one browser Tier E lease (license + lease digest).
 * rudrm-agent builds the identical string (agent/src/device_api.rs) - change both together.
 * Called by: issueLease() in utils/lease-core.ts.
 * @param b - licenseId plus the leaseRequestDigest fields.
 * @returns the tier-e-lease purpose string.
 */
export function tierELeasePurpose(
  b: Parameters<typeof leaseRequestDigest>[0] & { licenseId: string },
): string {
  return `tier-e-lease\n${b.licenseId}\n${leaseRequestDigest(b)}`;
}

/** What the device service quotes. Any other selection could be made of PCRs software can reset. */
const BOOT_PCRS = "0,2,4,7,11,12,13,14";

/**
 * The request's PCR quote, checked against the device's stored attestation key.
 * Called by: authenticateDevice() here, and api/attest/boot.post.ts for the boot report.
 * @param device - the authenticated device row (its stored AK does the verifying).
 * @param fields - the request fields carrying `quote` (attest + signature, base64).
 * @param purpose - bound into the quote as extraData via the signing input, so a quote can't be replayed for another report.
 * @returns the verified quote (PCR list + digest) for utils/boot-log.ts.
 * @throws 401 when the device has no AK, the quote is missing/unverifiable, or it doesn't cover BOOT_PCRS.
 */
export function checkQuote(
  device: typeof devices.$inferSelect,
  fields: Partial<DeviceSignedFields>,
  purpose: string,
) {
  /** A 401 with this message. */
  const refused = (statusMessage: string) =>
    createError({ statusCode: 401, statusMessage });
  const { attest, signature } = fields.quote ?? {};
  if (
    !device.akPublic ||
    typeof attest !== "string" ||
    typeof signature !== "string" ||
    !fields.nonce
  ) {
    throw refused("a quote from the verified TPM is required");
  }
  let quote: ReturnType<typeof verifyQuote>;
  try {
    quote = verifyQuote({
      akPublic: Buffer.from(device.akPublic, "base64"),
      attest: Buffer.from(attest, "base64"),
      signature: Buffer.from(signature, "base64"),
      extraData: createHash("sha256")
        .update(deviceSigningInput(fields.nonce, purpose))
        .digest(),
    });
  } catch (error) {
    throw refused(
      `TPM quote: ${error instanceof Error ? error.message : "unreadable"}`,
    );
  }
  if (quote.pcrs.join() !== BOOT_PCRS)
    throw refused("the quote does not cover the boot PCRs");
  return quote;
}

/**
 * Authenticates a device by its signatures (async: DB lookup + nonce burn).
 * Checks, in order: fields present (400), enrolled + active (404/401),
 * hardware allowed, machine-cert re-verification due, then consumes the
 * nonce BEFORE verifying (a bad signature still burns it), then ML-DSA and,
 * when enrolled, the TPM signature, and under DEVICE_ATTESTATION=require a
 * quote of the boot the device last reported.
 * Called by: api/attest.post.ts, api/attest/boot.post.ts, authenticateClipCaller() in
 * utils/clip-caller.ts and issueLease() in utils/lease-core.ts.
 * @param fields - deviceId/nonce/signature (+ tpmSignature, quote) from the request body.
 * @param purpose - the exact action string the device must have signed.
 * @param opts.bootReport - allow a boot report from a device whose last report failed (default false).
 * @returns the device row, key fingerprint and key storage.
 * @throws 400/401/404 (h3 errors) for any failed check above.
 */
export async function authenticateDevice(
  fields: Partial<DeviceSignedFields> | undefined,
  purpose: string,
  /** The boot report itself can't require an earlier passing report. */
  { bootReport = false } = {},
): Promise<AuthenticatedDevice> {
  if (!fields?.deviceId || !fields?.nonce || !fields?.signature) {
    throw createError({
      statusCode: 400,
      statusMessage: "deviceId, nonce and signature are required",
    });
  }
  assertUuid(fields.deviceId, "deviceId");

  const [deviceRow] = await db
    .select()
    .from(devices)
    .where(eq(devices.id, fields.deviceId))
    .limit(1);
  if (!deviceRow?.mldsaSpkiDer || !deviceRow.keyFingerprint) {
    throw createError({
      statusCode: 404,
      statusMessage: "device not enrolled",
    });
  }
  // Who is using the device is not checked here: a device belongs to no one, and
  // every route that acts for a person needs that person's own certificate.
  if (deviceRow.status !== "active") {
    throw createError({
      statusCode: 401,
      statusMessage: "device is not active",
    });
  }
  if (!hardwareAllowed(deviceRow.hardware)) {
    throw createError({
      statusCode: 401,
      statusMessage: "this device's TPM has not been verified",
    });
  }

  // A machine admitted by a company certificate shows it again now and then
  // (POST /api/enroll); a device the company has since dropped stops working.
  if (deviceRow.method === "machine_cert") {
    const limitDays = Number(process.env.DEVICE_REVERIFY_DAYS) || 90;
    if (
      !deviceRow.verifiedAt ||
      Date.now() - deviceRow.verifiedAt.getTime() > limitDays * 86_400_000
    ) {
      throw createError({
        statusCode: 401,
        statusMessage: "this device has to prove its machine certificate again",
      });
    }
  }

  // Consumed before verifying, so a bad signature still burns the nonce.
  if (!(await consumeNonce(fields.nonce, fields.deviceId))) {
    throw createError({
      statusCode: 401,
      statusMessage: "invalid, expired, or reused nonce",
    });
  }

  const verified = verifyMlDsa87(
    importMlDsa87PublicKeySpki(deviceRow.mldsaSpkiDer),
    deviceSigningInput(fields.nonce, purpose),
    Buffer.from(fields.signature, "base64"),
  );
  if (!verified) {
    throw createError({
      statusCode: 401,
      statusMessage: "signature does not verify",
    });
  }

  // After the ML-DSA check, so the nonce is spent either way.
  const tpmKey = deviceRow.tpmPublicKeySpkiDer;
  if (tpmKey) {
    if (!fields.tpmSignature)
      throw createError({
        statusCode: 401,
        statusMessage: "TPM signature required",
      });
    if (
      !tpmSignatureVerifies(
        tpmKey,
        deviceSigningInput(fields.nonce, purpose),
        fields.tpmSignature,
      )
    ) {
      throw createError({
        statusCode: 401,
        statusMessage: "TPM signature does not verify",
      });
    }
  } else if (
    process.env.DEVICE_REQUIRE_TPM !== "0" &&
    deviceRow.hardware !== "exempt"
  ) {
    throw createError({
      statusCode: 401,
      statusMessage: "device has no TPM key",
    });
  }

  // Under require, a verified machine also has to be on the boot it reported, and
  // that boot has to have passed. An exempt one has no TPM the server can ask.
  if (
    !bootReport &&
    attestationMode() === "require" &&
    deviceRow.hardware === "verified"
  ) {
    const { pcrDigest } = checkQuote(deviceRow, fields, purpose);
    if (pcrDigest.toString("hex") !== deviceRow.bootPcrDigest) {
      throw createError({
        statusCode: 401,
        statusMessage: "this device has not reported its current boot",
      });
    }
    if (deviceRow.bootProblems) {
      throw createError({
        statusCode: 401,
        statusMessage: `this device's boot was rejected: ${deviceRow.bootProblems}`,
      });
    }
  }

  return {
    device: deviceRow,
    fingerprint: deviceRow.keyFingerprint,
    keyStorage: tpmKey ? "tpm" : "software",
  };
}
