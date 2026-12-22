import { randomBytes } from "node:crypto";
import { aesGcmDecrypt, aesGcmEncrypt } from "./aes-gcm.ts";

/**
 * @module utils/content-crypto
 * AES-256-GCM per segment (plan.md §2). Each segment gets its own fresh DEK;
 * callers wrap it with kms.wrapKey() before persisting and unwrap it with
 * kms.unwrapKey() before decryptSegment(). The thin key-generating wrapper
 * over utils/aes-gcm.ts, which handles a given key.
 */
// AES-256-GCM per segment (plan.md §2). Each segment gets its own fresh
// DEK - callers wrap it with kms.wrapKey() before persisting and unwrap it
// with kms.unwrapKey() before decryptSegment().

/**
 * Encrypts one segment under a fresh random DEK.
 * @param plaintext - the segment bytes.
 * @returns the ciphertext blob and the DEK the caller must wrap before storing.
 */
export function encryptSegment(plaintext: Buffer): { blob: Buffer; dek: Buffer } {
  const dek = randomBytes(32);
  return { blob: aesGcmEncrypt(dek, plaintext), dek };
}

/**
 * Decrypts a segment blob with its (already unwrapped) DEK.
 * @param blob - iv || authTag || ciphertext.
 * @param dek - the segment DEK.
 * @returns the plaintext; throws on tag failure.
 */
export function decryptSegment(blob: Buffer, dek: Buffer): Buffer {
  return aesGcmDecrypt(dek, blob);
}
