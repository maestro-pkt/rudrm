/**
 * @module utils/tpm
 * TPM 2.0 structures behind key attestation and PCR quotes
 * (site/history/tpm-attestation-design.md): parse what a device sends, check the
 * attestation key's signature, and build the MakeCredential challenge that
 * proves the attestation key sits in the same TPM as the EK. Pure; everything
 * parsed here comes from the client. Every refusal is a thrown Error.
 *
 * Classical algorithms only (RSA-2048, P-256): that is what the hardware has.
 * Called by utils/attestation.ts (parseAk/makeCredential/verifyCertify) and
 * utils/device-auth.ts's checkQuote (verifyQuote).
 */
import {
  constants, createCipheriv, createHash, createHmac, createPublicKey, publicEncrypt, randomBytes, verify,
  type KeyObject,
} from "node:crypto";

const ALG = { rsa: 0x0001, sha256: 0x000b, null: 0x0010, rsassa: 0x0014, ecc: 0x0023 };
const ATTR = { fixedTPM: 0x2, fixedParent: 0x10, sensitiveDataOrigin: 0x20, restricted: 0x10000, decrypt: 0x20000, sign: 0x40000 };
const NON_EXPORTABLE = ATTR.fixedTPM | ATTR.fixedParent | ATTR.sensitiveDataOrigin;
const P256 = 0x0003;
const TPM_GENERATED = 0xff544347;
const ST_CERTIFY = 0x8017;
const ST_QUOTE = 0x8018;

const malformed = () => new Error("malformed TPM structure");
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest();
const u16 = (n: number) => Buffer.from([(n >> 8) & 255, n & 255]);
const u32 = (n: number) => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const tpm2b = (b: Buffer) => Buffer.concat([u16(b.length), b]);

/** A bounds-checked big-endian reader over a client's bytes. */
function reader(buf: Buffer) {
  let at = 0;
  const take = (n: number) => {
    if (n < 0 || at + n > buf.length) throw malformed();
    return buf.subarray(at, (at += n));
  };
  return {
    take,
    u8: () => take(1).readUInt8(0),
    u16: () => take(2).readUInt16BE(0),
    u32: () => take(4).readUInt32BE(0),
    tpm2b: () => take(take(2).readUInt16BE(0)),
    end: () => {
      if (at !== buf.length) throw malformed();
    },
  };
}

/** A parsed TPMT_PUBLIC: attributes, name, the key object, and signing scheme/hash. */
interface TpmPublic {
  attributes: number;
  /** nameAlg || SHA-256 of the public area: how the TPM refers to the key. */
  name: Buffer;
  key: KeyObject;
  /** Signing scheme and its hash; 0x10 (null) when the key has none. */
  scheme: number;
  hash: number;
}

/**
 * A TPMT_PUBLIC for an RSA-2048 or P-256 key with SHA-256 names.
 * @param area - the TPMT_PUBLIC bytes (client-supplied).
 * @throws "malformed TPM structure" for anything else (wrong sizes/curves/algorithms).
 */
function parsePublic(area: Buffer): TpmPublic {
  const r = reader(area);
  const type = r.u16();
  if (r.u16() !== ALG.sha256) throw malformed();
  const attributes = r.u32();
  r.tpm2b(); // authPolicy
  if (r.u16() !== ALG.null) throw malformed(); // a signing key has no symmetric cipher
  const scheme = r.u16();
  const hash = scheme === ALG.null ? ALG.null : r.u16();
  let jwk: Record<string, string>;
  if (type === ALG.rsa) {
    const bits = r.u16();
    const exponent = r.u32() || 65537;
    const n = r.tpm2b();
    if (bits !== 2048 || n.length !== 256 || exponent !== 65537) throw malformed();
    jwk = { kty: "RSA", n: n.toString("base64url"), e: "AQAB" };
  } else if (type === ALG.ecc) {
    if (r.u16() !== P256 || r.u16() !== ALG.null) throw malformed();
    const x = r.tpm2b();
    const y = r.tpm2b();
    jwk = { kty: "EC", crv: "P-256", x: x.toString("base64url"), y: y.toString("base64url") };
  } else {
    throw malformed();
  }
  r.end();
  let key: KeyObject;
  try {
    key = createPublicKey({ key: jwk, format: "jwk" });
  } catch {
    throw malformed();
  }
  return { attributes, name: Buffer.concat([u16(ALG.sha256), sha256(area)]), key, scheme, hash };
}

/**
 * An attestation key: it signs only what the TPM itself made (restricted), with
 * SHA-256, and cannot exist outside that TPM.
 * @param area - the claimed AK's TPMT_PUBLIC.
 * @throws when it isn't a non-exportable, restricted RSASSA/SHA-256 RSA key.
 */
export function parseAk(area: Buffer): TpmPublic {
  const ak = parsePublic(area);
  const required = NON_EXPORTABLE | ATTR.restricted | ATTR.sign;
  if (
    (ak.attributes & required) !== required || ak.attributes & ATTR.decrypt ||
    ak.key.asymmetricKeyType !== "rsa" || ak.scheme !== ALG.rsassa || ak.hash !== ALG.sha256
  ) {
    throw new Error("not an acceptable attestation key");
  }
  return ak;
}

/** An AK-signed statement to check: AK public area, TPMS_ATTEST, TPMT_SIGNATURE, and the bound extraData. */
interface Statement {
  akPublic: Buffer;
  /** TPMS_ATTEST */
  attest: Buffer;
  /** TPMT_SIGNATURE */
  signature: Buffer;
  /** What the caller asked the TPM to bind into this statement. */
  extraData: Buffer;
}

/**
 * Checks an AK-signed TPMS_ATTEST and returns a reader at its type-specific body.
 * @param statement - AK, attest body, signature, and the extraData it must have been made for.
 * @param type - the expected statement type (ST_CERTIFY or ST_QUOTE).
 * @throws when the AK/signature/extraData don't check out.
 */
function attested(statement: Statement, type: number) {
  const ak = parseAk(statement.akPublic);
  const s = reader(statement.signature);
  const scheme = s.u16();
  const hash = s.u16();
  const signature = s.tpm2b();
  s.end();
  if (
    scheme !== ALG.rsassa || hash !== ALG.sha256 ||
    !verify("sha256", statement.attest, { key: ak.key, padding: constants.RSA_PKCS1_PADDING }, signature)
  ) {
    throw new Error("TPM signature does not verify");
  }
  const r = reader(statement.attest);
  if (r.u32() !== TPM_GENERATED || r.u16() !== type) throw malformed();
  r.tpm2b(); // qualifiedSigner
  if (!r.tpm2b().equals(statement.extraData)) throw new Error("the TPM statement was made for another request");
  r.take(17 + 8); // clockInfo, firmwareVersion
  return r;
}

/**
 * TPM2_Certify: the AK vouches that `keyPublic` is loaded in its TPM. Returns
 * that key once it is also a P-256 signing key that cannot leave the TPM.
 * @param statement - the Certify plus the certified key's TPMT_PUBLIC.
 * @throws when the signature/name/attributes don't check out.
 */
export function verifyCertify(statement: Statement & { keyPublic: Buffer }): KeyObject {
  const r = attested(statement, ST_CERTIFY);
  const name = r.tpm2b();
  r.tpm2b(); // qualifiedName
  r.end();
  const key = parsePublic(statement.keyPublic);
  if (!name.equals(key.name)) throw new Error("the TPM certified another key");
  const required = NON_EXPORTABLE | ATTR.sign;
  if (
    (key.attributes & required) !== required || key.attributes & (ATTR.restricted | ATTR.decrypt) ||
    key.key.asymmetricKeyType !== "ec"
  ) {
    throw new Error("not an acceptable device key");
  }
  return key.key;
}

/**
 * TPM2_Quote over SHA-256 PCRs: which were quoted, and the digest of their values.
 * @param statement - the Quote statement.
 * @returns the quoted PCR indices and their combined digest (for utils/boot-log.ts).
 * @throws when the signature/magic/hash/digest size don't check out.
 */
export function verifyQuote(statement: Statement): { pcrs: number[]; pcrDigest: Buffer } {
  const r = attested(statement, ST_QUOTE);
  if (r.u32() !== 1 || r.u16() !== ALG.sha256) throw malformed();
  const mask = r.take(r.u8());
  const pcrDigest = r.tpm2b();
  r.end();
  if (pcrDigest.length !== 32) throw malformed();
  const pcrs: number[] = [];
  for (let i = 0; i < mask.length * 8; i++) if (mask.readUInt8(i >> 3) & (1 << (i & 7))) pcrs.push(i);
  return { pcrs, pcrDigest };
}

/**
 * KDFa (TPM 2.0 Part 1, 11.4.10) with SHA-256, for one block or less.
 * @param key - the KDF key (the credential seed).
 * @param label - the purpose label ("STORAGE" / "INTEGRITY").
 * @param context - the AK name (empty for INTEGRITY).
 * @param bits - output size in bits (one SHA-256 block max).
 */
function kdfa(key: Buffer, label: string, context: Buffer, bits: number): Buffer {
  const input = Buffer.concat([u32(1), Buffer.from(`${label}\0`), context, u32(bits)]);
  return createHmac("sha256", key).update(input).digest().subarray(0, bits / 8);
}

/**
 * MakeCredential (TPM 2.0 Part 1, 24). Only a TPM that holds the EK's private
 * half and has the key called `akName` loaded gets `secret` back.
 * @param ekPublicKey - the RSA-2048 endorsement public key.
 * @param akName - the attestation key's TPM name.
 * @param secret - the challenge secret to seal.
 * @returns the TPM2B_ID_OBJECT credential and TPM2B_ENCRYPTED_SECRET.
 * @throws when the EK key isn't RSA-2048.
 */
export function makeCredential(ekPublicKey: KeyObject, akName: Buffer, secret: Buffer) {
  if (ekPublicKey.asymmetricKeyType !== "rsa" || ekPublicKey.asymmetricKeyDetails?.modulusLength !== 2048) {
    throw new Error("the endorsement key must be RSA-2048");
  }
  const seed = randomBytes(32);
  const encryptedSeed = publicEncrypt(
    { key: ekPublicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256", oaepLabel: Buffer.from("IDENTITY\0") },
    seed,
  );
  // The default EK template protects credentials with AES-128-CFB and a zero IV.
  const cipher = createCipheriv("aes-128-cfb", kdfa(seed, "STORAGE", akName, 128), Buffer.alloc(16));
  const encrypted = Buffer.concat([cipher.update(tpm2b(secret)), cipher.final()]);
  const mac = createHmac("sha256", kdfa(seed, "INTEGRITY", Buffer.alloc(0), 256))
    .update(Buffer.concat([encrypted, akName])).digest();
  return {
    /** TPM2B_ID_OBJECT */
    credential: tpm2b(Buffer.concat([tpm2b(mac), encrypted])),
    /** TPM2B_ENCRYPTED_SECRET */
    encryptedSecret: tpm2b(encryptedSeed),
  };
}
