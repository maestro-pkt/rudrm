import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { timed } from "./metrics.ts";

// Envelope key wrapping (plan.md §2: "DEK wrapped by KEK in KMS - file-backed
// in dev, HSM/PKCS#11 interface later"). This IS the dev KMS: a single
// AES-256 KEK generated on first use and persisted to disk. Replace this
// whole module - not its call sites - when a real KMS/HSM is wired in;
// wrapKey/unwrapKey is the interface boundary to keep stable.
const KEK_PATH = process.env.KMS_KEK_PATH ?? join(process.cwd(), ".kms", "kek.bin");

function loadOrCreateKek(): Buffer {
  if (existsSync(KEK_PATH)) {
    return readFileSync(KEK_PATH);
  }
  const kek = randomBytes(32);
  mkdirSync(dirname(KEK_PATH), { recursive: true });
  writeFileSync(KEK_PATH, kek, { mode: 0o600 });
  return kek;
}

let cachedKek: Buffer | undefined;
function getKek(): Buffer {
  if (!cachedKek) cachedKek = loadOrCreateKek();
  return cachedKek;
}

// Wire format: iv(12) || authTag(16) || ciphertext, base64-encoded. Stored
// as-is in segments.wrapped_dek.
function wrapKeyUntimed(dek: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKek(), iv);
  const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

function unwrapKeyUntimed(wrapped: string): Buffer {
  const buf = Buffer.from(wrapped, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", getKek(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
export const wrapKey = (...args: Parameters<typeof wrapKeyUntimed>): ReturnType<typeof wrapKeyUntimed> =>
  timed("kms_wrap", () => wrapKeyUntimed(...args));
export const unwrapKey = (...args: Parameters<typeof unwrapKeyUntimed>): ReturnType<typeof unwrapKeyUntimed> =>
  timed("kms_unwrap", () => unwrapKeyUntimed(...args));
