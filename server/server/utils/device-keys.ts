/**
 * @module utils/device-keys
 * The public halves of a device key (rudrm-agent makes the key on the machine):
 * fingerprints used as the cnf binding for anything issued to a device, and
 * validators for externally supplied SPKI keys at enrollment.
 */
import { createHash, createPublicKey } from "node:crypto";

/**
 * Allowed device names: 1-64 chars, starting alphanumeric, then letters/digits/._- (checked at
 * enrollment).
 */
export const DEVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * Uppercase hex SHA-256 of a base64 SPKI DER: the device's cnf binding.
 * Called by: handleEnroll() in utils/enrollment.ts, api/enroll/nonce.post.ts and server/db/seed.ts.
 * @param spkiBase64 - the ML-DSA-87 public key.
 */
export function keyFingerprint(spkiBase64: string): string {
  return createHash("sha256")
    .update(Buffer.from(spkiBase64, "base64"))
    .digest("hex")
    .toUpperCase();
}

/**
 * Whether `value` is a base64 SPKI DER key accepted by `matches` (bounded
 * length, strict alphabet; parse failures are refusals, not throws).
 * Called by: isP256Spki() and isMlDsa87Spki().
 * @param value - untrusted input.
 * @param matches - the key-type predicate (curve/algorithm check).
 */
function isSpki(
  value: unknown,
  matches: (key: ReturnType<typeof createPublicKey>) => boolean,
): value is string {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    return false;
  try {
    return matches(
      createPublicKey({
        key: Buffer.from(value, "base64"),
        format: "der",
        type: "spki",
      }),
    );
  } catch {
    return false;
  }
}

/**
 * The TPM half of a device key: ECDSA P-256.
 * Called by: checkShapes() in utils/enrollment.ts.
 * @param value - untrusted input.
 */
export const isP256Spki = (value: unknown): value is string =>
  isSpki(
    value,
    (k) =>
      k.asymmetricKeyType === "ec" &&
      k.asymmetricKeyDetails?.namedCurve === "prime256v1",
  );

/**
 * Whether `value` is the ML-DSA-87 half of a device key (base64 SPKI DER).
 * Called by: checkShapes() in utils/enrollment.ts and api/enroll/nonce.post.ts.
 * @param value - untrusted input.
 */
export const isMlDsa87Spki = (value: unknown): value is string =>
  isSpki(value, (k) => k.asymmetricKeyType === "ml-dsa-87");
