/**
 * @module workers/decrypt-worker
 * Tier D decryption Worker (plan.md §5: "Tier D: Decryption runs in a
 * Worker"). Keys live only here, never in the main thread: the page sends
 * ciphertext and gets back only the plaintext it has to draw (text or image
 * bytes), never the DEK itself. Started by pages/viewer/[id].vue and driven by
 * workerKeyHolder() in utils/key-holder.ts.
 *
 * ML-KEM-1024 uses @noble/post-quantum, NOT a browser built-in - no browser
 * ships native ML-KEM yet. HKDF-SHA-384 and AES-256-GCM use the browser's
 * native SubtleCrypto - verified cross-implementation against this
 * server's Node:crypto-based wrapping (same derived keys, same wire
 * format once the AES-GCM tag is moved from "iv||tag||ciphertext" - our
 * storage/wire convention - to "iv" + "ciphertext||tag" - what
 * SubtleCrypto's AES-GCM expects). Plaintext copies are cached here so a
 * blur/refocus re-render needs no re-fetch; "wipe" drops keys + plaintext.
 */
import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js";

/** The ephemeral ML-KEM-1024 keypair for the current lease (regenerated per lease). */
interface ClientKeys {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

let clientKeys: ClientKeys | null = null;
/** Unwrapped segment keys (DEKs) by segment id. A renewed lease overwrites them. */
const dekCache = new Map<string, ArrayBuffer>();
/** Decrypted segments, for a re-render after a blur. */
const plaintextCache = new Map<string, { kind: string; data: ArrayBuffer }>();

/** Page -> Worker messages: init / lease-ready / decrypt-segment / get-cached / wipe. */
type InMessage =
  | { type: "init" }
  | {
      type: "lease-ready";
      leaseId: string;
      kemCiphertextB64: string;
      segments: { segmentId: string; wrappedKeyB64: string }[];
    }
  | {
      type: "decrypt-segment";
      segmentId: string;
      kind: string;
      ciphertext: ArrayBuffer;
    }
  | { type: "get-cached"; segmentId: string }
  | { type: "wipe" };

/**
 * Bytes to base64url, as a JWK needs.
 * Exported for unit tests (tests/unit/): the cross-implementation wire conversions.
 * Called by: the "init" message; tests/unit/decrypt-worker.test.ts.
 * @param bytes - raw bytes.
 * @returns base64url (no padding).
 */
export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decodes standard or URL-safe base64 to bytes. (Used for server-sent ciphertexts/keys.)
 * Called by: the "lease-ready" message; tests/unit/decrypt-worker.test.ts.
 * @param b64 - the base64 text
 */
export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Our wire/storage convention is iv(12) || authTag(16) || ciphertext.
 * SubtleCrypto's AES-GCM wants `iv` separately and `data` = ciphertext
 * with the tag appended at the end - this reorders one into the other.
 * Called by: the "lease-ready" and "decrypt-segment" messages; tests/unit/decrypt-worker.test.ts.
 * @param blob - iv || authTag || ciphertext.
 * @returns { iv, data } in SubtleCrypto's shape.
 */
export function toSubtleGcmInput(blob: Uint8Array): {
  iv: Uint8Array;
  data: Uint8Array;
} {
  const iv = blob.slice(0, 12);
  const tag = blob.slice(12, 28);
  const ciphertext = blob.slice(28);
  const data = new Uint8Array(ciphertext.length + tag.length);
  data.set(ciphertext, 0);
  data.set(tag, ciphertext.length);
  return { iv, data };
}

/**
 * Handle one message from the page (see InMessage). A failed decryption rejects here, which the
 * page isn't told about.
 * Called by: the browser, for each message workerKeyHolder() posts.
 */
self.onmessage = async (e: MessageEvent<InMessage>) => {
  const msg = e.data;

  if (msg.type === "init") {
    clientKeys = ml_kem1024.keygen();
    self.postMessage({
      type: "pubkey",
      jwk: {
        kty: "AKP",
        alg: "ML-KEM-1024",
        pub: toBase64Url(clientKeys.publicKey),
      },
    });
    return;
  }

  if (msg.type === "lease-ready") {
    if (!clientKeys) {
      self.postMessage({ type: "error", message: "worker not initialized" });
      return;
    }
    const kemCiphertext = fromBase64(msg.kemCiphertextB64);
    const sharedSecret = ml_kem1024.decapsulate(
      kemCiphertext,
      clientKeys.secretKey,
    );

    // Must match the server's wrapping exactly: HKDF-SHA-384, no salt, the
    // lease id as info. That ties the wrapped keys to this one lease.
    const baseKey = await crypto.subtle.importKey(
      "raw",
      sharedSecret,
      "HKDF",
      false,
      ["deriveKey"],
    );
    const wrapKey = await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-384",
        salt: new Uint8Array(0),
        info: new TextEncoder().encode(msg.leaseId),
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    );

    for (const seg of msg.segments) {
      const wrapped = fromBase64(seg.wrappedKeyB64);
      const { iv, data } = toSubtleGcmInput(wrapped);
      const dek = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv },
        wrapKey,
        data,
      );
      dekCache.set(seg.segmentId, dek);
    }
    self.postMessage({ type: "lease-ready-ack" });
    return;
  }

  if (msg.type === "decrypt-segment") {
    const dekRaw = dekCache.get(msg.segmentId);
    if (!dekRaw) {
      self.postMessage({
        type: "error",
        segmentId: msg.segmentId,
        message: "no key for segment",
      });
      return;
    }
    const dekKey = await crypto.subtle.importKey(
      "raw",
      dekRaw,
      "AES-GCM",
      false,
      ["decrypt"],
    );
    const { iv, data } = toSubtleGcmInput(new Uint8Array(msg.ciphertext));
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      dekKey,
      data,
    );
    // Cache a copy: the original is transferred to the page below, which
    // detaches it here. Caching the original left a dead buffer, so every
    // re-render after blur or a tab switch found nothing and the page stayed blank.
    plaintextCache.set(msg.segmentId, {
      kind: msg.kind,
      data: plaintext.slice(0),
    });
    self.postMessage(
      {
        type: "segment-plaintext",
        segmentId: msg.segmentId,
        kind: msg.kind,
        plaintext,
      },
      [plaintext],
    );
    return;
  }

  // Revoked or expired (threat model T-07): drop every key and plaintext.
  // The page terminates the Worker right after the ack, which frees the
  // memory too; clearing first means nothing survives a slow termination.
  if (msg.type === "wipe") {
    dekCache.clear();
    plaintextCache.clear();
    clientKeys = null;
    self.postMessage({ type: "wipe-ack" });
    return;
  }

  if (msg.type === "get-cached") {
    const cached = plaintextCache.get(msg.segmentId);
    if (cached) {
      const copy = cached.data.slice(0);
      self.postMessage(
        {
          type: "segment-plaintext",
          segmentId: msg.segmentId,
          kind: cached.kind,
          plaintext: copy,
        },
        [copy],
      );
    }
    return;
  }
};
