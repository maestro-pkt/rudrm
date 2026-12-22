/**
 * @module utils/pqc
 * node:crypto's ML-DSA/ML-KEM surface (Node >=24.7, OpenSSL >=3.5 - see
 * CLAUDE.md). Key type strings are lowercase-hyphenated ("ml-dsa-65",
 * "ml-kem-768"), *not* "ML-DSA-65"/"mldsa65" - verified directly against
 * this Node build, don't trust training-data naming for this API.
 * sign()/verify() take `null` for the digest algorithm (ML-DSA, like
 * EdDSA, has no separate digest step). ML-KEM public keys arrive as JWKs
 * ({kty:"AKP", alg:"ML-KEM-768", pub}) from Tier D browsers (@noble) and
 * are lease-ephemeral; lease wrap keys are HKDF-SHA-384 bound to the lease.
 */
import {
  createPublicKey,
  decapsulate,
  encapsulate,
  hkdfSync,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { timed } from "./metrics.ts";

// node:crypto's ML-DSA/ML-KEM surface (Node >=24.7, OpenSSL >=3.5 - see
// CLAUDE.md). Key type strings are lowercase-hyphenated ("ml-dsa-65",
// "ml-kem-768"), *not* "ML-DSA-65"/"mldsa65" - verified directly against
// this Node build, don't trust training-data naming for this API.
// sign()/verify() take `null` for the digest algorithm (ML-DSA, like
// EdDSA, has no separate digest step).

// The license-signing key moved to license-signer.ts (KMS_PROVIDER / LICENSE_SIGNER).

/** ML-DSA-65 sign (digest null: ML-DSA has no separate digest step). */
function signMlDsa65Untimed(privateKey: KeyObject, data: Buffer): Buffer {
  return sign(null, data, privateKey);
}

/** ML-DSA-65 verify (digest null). */
function verifyMlDsa65Untimed(publicKey: KeyObject, data: Buffer, signature: Buffer): boolean {
  return verify(null, data, publicKey, signature);
}

// A device's ML-DSA-65 public key, stored at enrollment time as base64
// SPKI DER (certs.publicKeySpkiDer) - see "Tier E device attestation" in
// CLAUDE.md for why this is looked up from a DB column rather than read
// off a live mTLS connection: attestation is deliberately app-layer, not
// TLS-layer, because rustls (what a real Rust rudrm-agent would use) can't
// present an ML-DSA client certificate - verified directly, not assumed.
/**
 * Imports a stored device ML-DSA-65 public key (base64 SPKI DER, from
 * enrollment) - attestation is app-layer because rustls can't present a
 * ML-DSA client cert (see the note in the source comment below).
 * @param spkiDerBase64 - base64 SPKI DER.
 */
export function importMlDsa65PublicKeySpki(spkiDerBase64: string): KeyObject {
  return createPublicKey({
    key: Buffer.from(spkiDerBase64, "base64"),
    format: "der",
    type: "spki",
  });
}

// clientKemPub arrives over the wire as a JWK object: { kty: "AKP", alg:
// "ML-KEM-768", pub: base64url(rawPublicKeyBytes) } - the client's
// ephemeral per-lease keypair, not a long-term identity. This is the real
// Tier D browser's wire format: @noble/post-quantum (the client-side ML-
// KEM implementation - browsers have no native ML-KEM yet) produces raw
// key bytes, not an SPKI/DER structure, and Node's `createPublicKey`
// happens to accept exactly this JWK shape for ml-kem-768 - verified
// cross-implementation (noble keygen -> this JWK -> Node encapsulate ->
// noble decapsulate -> matching shared secret) directly against this
// Node build before relying on it; don't assume a different JWK `kty` or
// shape without re-checking.
/** The wire form of a client's ephemeral ML-KEM-768 public key (see the JWK note in the source comment). */
export interface MlKemJwk {
  kty: "AKP";
  alg: "ML-KEM-768";
  pub: string;
}

/**
 * Imports a client's ML-KEM-768 public key from its JWK wire form.
 * @param jwk - { kty: "AKP", alg: "ML-KEM-768", pub: base64url(raw key) }.
 */
export function importMlKem768PublicKeyJwk(jwk: MlKemJwk): KeyObject {
  return createPublicKey({ key: jwk, format: "jwk" });
}

/** ML-KEM-768 encapsulation to a client's ephemeral key: returns the shared secret and the ciphertext to send. */
function encapsulateMlKem768Untimed(clientPublicKey: KeyObject): {
  sharedKey: Buffer;
  ciphertext: Buffer;
} {
  const { sharedKey, ciphertext } = encapsulate(clientPublicKey);
  return { sharedKey: Buffer.from(sharedKey), ciphertext: Buffer.from(ciphertext) };
}

/**
 * ML-KEM-768 decapsulation with a client's ephemeral private key.
 * (Server-side helper; browsers decapsulate with @noble - interoperable.)
 * @param privateKey - the ephemeral ML-KEM private key.
 * @param ciphertext - the encapsulation ciphertext from the lease response.
 */
export function decapsulateMlKem768(privateKey: KeyObject, ciphertext: Buffer): Buffer {
  return Buffer.from(decapsulate(privateKey, ciphertext));
}

// HKDF-SHA-384 over the ML-KEM shared secret -> an AES-256-GCM lease-wrap
// key (plan.md §2: "ML-KEM-768 encapsulation ... then HKDF-SHA-384 ->
// AES-GCM wrap of segment keys"). `info` should bind the derived key to
// the specific lease (e.g. the leaseId) so two leases never derive the
// same wrap key even if a shared secret were somehow reused.
/**
 * HKDF-SHA-384 over the ML-KEM shared secret -> an AES-256-GCM lease-wrap
 * key (plan.md §2: "ML-KEM-768 encapsulation ... then HKDF-SHA-384 ->
 * AES-GCM wrap of segment keys"). `info` should bind the derived key to
 * the specific lease (e.g. the leaseId) so two leases never derive the
 * same wrap key even if a shared secret were somehow reused.
 * @param sharedKey - the ML-KEM shared secret.
 * @param info - binding context (the leaseId, as UTF-8).
 * @returns a 32-byte AES-256 key.
 */
export function deriveLeaseWrapKey(sharedKey: Buffer, info: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha384", sharedKey, Buffer.alloc(0), info, 32));
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
/** ML-DSA-65 sign, timed (see signMlDsa65Untimed). */
export const signMlDsa65 = (...args: Parameters<typeof signMlDsa65Untimed>): ReturnType<typeof signMlDsa65Untimed> =>
  timed("mldsa_sign", () => signMlDsa65Untimed(...args));
/** ML-DSA-65 verify, timed. */
export const verifyMlDsa65 = (...args: Parameters<typeof verifyMlDsa65Untimed>): ReturnType<typeof verifyMlDsa65Untimed> =>
  timed("mldsa_verify", () => verifyMlDsa65Untimed(...args));
/** ML-KEM-768 encapsulation, timed. */
export const encapsulateMlKem768 = (...args: Parameters<typeof encapsulateMlKem768Untimed>): ReturnType<typeof encapsulateMlKem768Untimed> =>
  timed("mlkem_encapsulate", () => encapsulateMlKem768Untimed(...args));
