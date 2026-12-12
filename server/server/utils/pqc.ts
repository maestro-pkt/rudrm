import {
  createPrivateKey,
  createPublicKey,
  decapsulate,
  encapsulate,
  hkdfSync,
  sign,
  verify,
  X509Certificate,
  type KeyObject,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { timed } from "./metrics.ts";

// node:crypto's ML-DSA/ML-KEM surface (Node >=24.7, OpenSSL >=3.5 - see
// CLAUDE.md). Key type strings are lowercase-hyphenated ("ml-dsa-65",
// "ml-kem-768"), *not* "ML-DSA-65"/"mldsa65" - verified directly against
// this Node build, don't trust training-data naming for this API.
// sign()/verify() take `null` for the digest algorithm (ML-DSA, like
// EdDSA, has no separate digest step).

const PKI_OUT = process.env.PKI_OUT ?? join(process.cwd(), "..", "pki", "out");

let licenseSigningKey: { privateKey: KeyObject; publicKey: KeyObject } | undefined;

// The license-signing identity minted by pki/make-pki.sh
// (pki/out/pq/license/license-signing.{key,crt}), ML-DSA-65. Loaded once;
// restart the server if you regenerate the PKI.
export function getLicenseSigningKey() {
  if (!licenseSigningKey) {
    const keyPem = readFileSync(join(PKI_OUT, "pq", "license", "license-signing.key"));
    const certPem = readFileSync(join(PKI_OUT, "pq", "license", "license-signing.crt"));
    licenseSigningKey = {
      privateKey: createPrivateKey(keyPem),
      publicKey: new X509Certificate(certPem).publicKey,
    };
  }
  return licenseSigningKey;
}

function signMlDsa65Untimed(privateKey: KeyObject, data: Buffer): Buffer {
  return sign(null, data, privateKey);
}

function verifyMlDsa65Untimed(publicKey: KeyObject, data: Buffer, signature: Buffer): boolean {
  return verify(null, data, publicKey, signature);
}

// A device's ML-DSA-65 public key, stored at enrollment time as base64
// SPKI DER (certs.publicKeySpkiDer) - see "Tier E device attestation" in
// CLAUDE.md for why this is looked up from a DB column rather than read
// off a live mTLS connection: attestation is deliberately app-layer, not
// TLS-layer, because rustls (what a real Rust rudrm-agent would use) can't
// present an ML-DSA client certificate - verified directly, not assumed.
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
export interface MlKemJwk {
  kty: "AKP";
  alg: "ML-KEM-768";
  pub: string;
}

export function importMlKem768PublicKeyJwk(jwk: MlKemJwk): KeyObject {
  return createPublicKey({ key: jwk, format: "jwk" });
}

function encapsulateMlKem768Untimed(clientPublicKey: KeyObject): {
  sharedKey: Buffer;
  ciphertext: Buffer;
} {
  const { sharedKey, ciphertext } = encapsulate(clientPublicKey);
  return { sharedKey: Buffer.from(sharedKey), ciphertext: Buffer.from(ciphertext) };
}

export function decapsulateMlKem768(privateKey: KeyObject, ciphertext: Buffer): Buffer {
  return Buffer.from(decapsulate(privateKey, ciphertext));
}

// HKDF-SHA-384 over the ML-KEM shared secret -> an AES-256-GCM lease-wrap
// key (plan.md §2: "ML-KEM-768 encapsulation ... then HKDF-SHA-384 ->
// AES-GCM wrap of segment keys"). `info` should bind the derived key to
// the specific lease (e.g. the leaseId) so two leases never derive the
// same wrap key even if a shared secret were somehow reused.
export function deriveLeaseWrapKey(sharedKey: Buffer, info: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha384", sharedKey, Buffer.alloc(0), info, 32));
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
export const signMlDsa65 = (...args: Parameters<typeof signMlDsa65Untimed>): ReturnType<typeof signMlDsa65Untimed> =>
  timed("mldsa_sign", () => signMlDsa65Untimed(...args));
export const verifyMlDsa65 = (...args: Parameters<typeof verifyMlDsa65Untimed>): ReturnType<typeof verifyMlDsa65Untimed> =>
  timed("mldsa_verify", () => verifyMlDsa65Untimed(...args));
export const encapsulateMlKem768 = (...args: Parameters<typeof encapsulateMlKem768Untimed>): ReturnType<typeof encapsulateMlKem768Untimed> =>
  timed("mlkem_encapsulate", () => encapsulateMlKem768Untimed(...args));
