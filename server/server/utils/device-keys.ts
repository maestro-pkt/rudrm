// The public halves of a device key (rudrm-agent makes the key on the machine).
import { createHash, createPublicKey } from "node:crypto";

export const DEVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Uppercase hex SHA-256 of a base64 SPKI DER: the device's cnf binding. */
export function keyFingerprint(spkiBase64: string): string {
  return createHash("sha256").update(Buffer.from(spkiBase64, "base64")).digest("hex").toUpperCase();
}

function isSpki(value: unknown, matches: (key: ReturnType<typeof createPublicKey>) => boolean): value is string {
  if (typeof value !== "string" || value.length > 4096 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    return matches(createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" }));
  } catch {
    return false;
  }
}

/** The TPM half of a device key: ECDSA P-256. */
export const isP256Spki = (value: unknown): value is string =>
  isSpki(value, (k) => k.asymmetricKeyType === "ec" && k.asymmetricKeyDetails?.namedCurve === "prime256v1");

export const isMlDsa65Spki = (value: unknown): value is string =>
  isSpki(value, (k) => k.asymmetricKeyType === "ml-dsa-65");
