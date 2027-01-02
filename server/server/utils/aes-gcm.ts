import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * @module utils/aes-gcm
 * Generic AES-256-GCM wrap/unwrap under a caller-supplied key, used for
 * lease key delivery (utils/lease-core.ts), segment encryption
 * (utils/content-crypto.ts, which also makes the key) and annotations
 * (utils/annotations.ts). Each call uses a fresh random IV, so the same
 * key may safely encrypt many messages as long as every (key, IV) pair is unique.
 * Wire format: iv(12) || authTag(16) || ciphertext.
 */

/**
 * Encrypts `plaintext` under `key` (32 bytes) with a fresh IV.
 * Called by: encryptSegment() in utils/content-crypto.ts, issueLease(), utils/annotations.ts,
 * watermarkClipTile() and api/segment/[id].get.ts.
 * @param key - the AES-256 key.
 * @param plaintext - bytes to encrypt.
 * @returns iv || authTag || ciphertext.
 */
export function aesGcmEncrypt(key: Buffer, plaintext: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]);
}

/**
 * Decrypts a blob produced by aesGcmEncrypt. Throws if the tag does not
 * verify (wrong key or tampered ciphertext) - callers must not catch-and-continue.
 * Called by: decryptSegment() in utils/content-crypto.ts, readLayer() in utils/annotations.ts,
 * watermarkClipTile() and api/segment/[id].get.ts.
 * @param key - the AES-256 key.
 * @param blob - iv || authTag || ciphertext.
 * @returns the plaintext.
 * @throws on authentication failure.
 */
export function aesGcmDecrypt(key: Buffer, blob: Buffer): Buffer {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ciphertext = blob.subarray(28);
  // authTagLength makes Node refuse a truncated tag, which would be easier to forge.
  const decipher = createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: 16,
  });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
