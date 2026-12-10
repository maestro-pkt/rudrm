import { randomBytes } from "node:crypto";
import { aesGcmDecrypt, aesGcmEncrypt } from "./aes-gcm.ts";

// AES-256-GCM per segment (plan.md §2). Each segment gets its own fresh
// DEK - callers wrap it with kms.wrapKey() before persisting and unwrap it
// with kms.unwrapKey() before decryptSegment().

export function encryptSegment(plaintext: Buffer): { blob: Buffer; dek: Buffer } {
  const dek = randomBytes(32);
  return { blob: aesGcmEncrypt(dek, plaintext), dek };
}

export function decryptSegment(blob: Buffer, dek: Buffer): Buffer {
  return aesGcmDecrypt(dek, blob);
}
