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
 * The license-signing key is loaded in utils/license-signer.ts.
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

/**
 * ML-DSA-65 sign (digest null: ML-DSA has no separate digest step).
 * Called by: signMlDsa65().
 */
function signMlDsa65Untimed(privateKey: KeyObject, data: Buffer): Buffer {
  return sign(null, data, privateKey);
}

/**
 * ML-DSA-65 verify (digest null).
 * Called by: verifyMlDsa65().
 */
function verifyMlDsa65Untimed(publicKey: KeyObject, data: Buffer, signature: Buffer): boolean {
  return verify(null, data, publicKey, signature);
}

/**
 * Imports a device's ML-DSA-65 public key, stored at enrollment (devices.mldsaSpkiDer). It comes
 * from the table, not from a live mTLS connection: attestation is app-layer because rustls, which
 * rudrm-agent uses, can't present an ML-DSA client certificate (CLAUDE.md, "Tier E device
 * attestation").
 * Called by: authenticateDevice() in utils/device-auth.ts and handleEnroll() in
 * utils/enrollment.ts.
 * @param spkiDerBase64 - base64 SPKI DER.
 */
export function importMlDsa65PublicKeySpki(spkiDerBase64: string): KeyObject {
  return createPublicKey({
    key: Buffer.from(spkiDerBase64, "base64"),
    format: "der",
    type: "spki",
  });
}

/**
 * The wire form of a client's ML-KEM-768 public key: an ephemeral per-lease keypair, not a
 * long-term identity. @noble/post-quantum (browsers have no native ML-KEM yet) produces raw key
 * bytes, not SPKI, and Node's `createPublicKey` accepts exactly this JWK shape for ml-kem-768. That
 * was checked across the two implementations (noble keygen -> this JWK -> Node encapsulate -> noble
 * decapsulate -> same secret); don't assume another `kty` or shape without re-checking.
 */
export interface MlKemJwk {
  kty: "AKP";
  alg: "ML-KEM-768";
  pub: string;
}

/**
 * Imports a client's ML-KEM-768 public key from its JWK wire form.
 * Called by: issueLease() in utils/lease-core.ts.
 * @param jwk - { kty: "AKP", alg: "ML-KEM-768", pub: base64url(raw key) }.
 * @throws when it is not a valid ML-KEM-768 key.
 */
export function importMlKem768PublicKeyJwk(jwk: MlKemJwk): KeyObject {
  return createPublicKey({ key: jwk, format: "jwk" });
}

/**
 * ML-KEM-768 encapsulation to a client's ephemeral key: returns the shared secret and the
 * ciphertext to send.
 * Called by: encapsulateMlKem768().
 */
function encapsulateMlKem768Untimed(clientPublicKey: KeyObject): {
  sharedKey: Buffer;
  ciphertext: Buffer;
} {
  const { sharedKey, ciphertext } = encapsulate(clientPublicKey);
  return { sharedKey: Buffer.from(sharedKey), ciphertext: Buffer.from(ciphertext) };
}

/**
 * ML-KEM-768 decapsulation with a client's ephemeral private key. Not called at present: clients
 * decapsulate for themselves (browsers with @noble, which interoperates).
 * @param privateKey - the ephemeral ML-KEM private key.
 * @param ciphertext - the encapsulation ciphertext from the lease response.
 * @returns the shared secret.
 */
export function decapsulateMlKem768(privateKey: KeyObject, ciphertext: Buffer): Buffer {
  return Buffer.from(decapsulate(privateKey, ciphertext));
}

/**
 * HKDF-SHA-384 over the ML-KEM shared secret -> an AES-256-GCM lease-wrap
 * key (plan.md §2: "ML-KEM-768 encapsulation ... then HKDF-SHA-384 ->
 * AES-GCM wrap of segment keys"). `info` should bind the derived key to
 * the specific lease (e.g. the leaseId) so two leases never derive the
 * same wrap key even if a shared secret were somehow reused.
 * Called by: issueLease() in utils/lease-core.ts.
 * @param sharedKey - the ML-KEM shared secret.
 * @param info - binding context (the leaseId, as UTF-8).
 * @returns a 32-byte AES-256 key.
 */
export function deriveLeaseWrapKey(sharedKey: Buffer, info: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha384", sharedKey, Buffer.alloc(0), info, 32));
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
/**
 * ML-DSA-65 sign, timed (see signMlDsa65Untimed).
 * Called by: the file signer that load() makes in utils/license-signer.ts.
 */
export const signMlDsa65 = (...args: Parameters<typeof signMlDsa65Untimed>): ReturnType<typeof signMlDsa65Untimed> =>
  timed("mldsa_sign", () => signMlDsa65Untimed(...args));
/**
 * ML-DSA-65 verify, timed.
 * Called by: utils/license-signer.ts, utils/license-token.ts, authenticateDevice() and
 * handleEnroll().
 */
export const verifyMlDsa65 = (...args: Parameters<typeof verifyMlDsa65Untimed>): ReturnType<typeof verifyMlDsa65Untimed> =>
  timed("mldsa_verify", () => verifyMlDsa65Untimed(...args));
/**
 * ML-KEM-768 encapsulation, timed.
 * Called by: issueLease() in utils/lease-core.ts.
 */
export const encapsulateMlKem768 = (...args: Parameters<typeof encapsulateMlKem768Untimed>): ReturnType<typeof encapsulateMlKem768Untimed> =>
  timed("mlkem_encapsulate", () => encapsulateMlKem768Untimed(...args));
