/**
 * @module tests/lib/tpm
 * A software stand-in for a TPM 2.0: builds the structures rudrm-agent sends
 * (TPMT_PUBLIC, TPMS_ATTEST, TPMT_SIGNATURE) and opens a MakeCredential
 * challenge. Test-only.
 *
 * Used by api/p13-attestation.test.ts and by the unit tests for tpm.ts, boot-log.ts and ek-cert.ts.
 * Structure and constant names are those of the TPM 2.0 Library specification, part 2; TPM integers
 * are big-endian, the boot log's little-endian.
 */
import {
  constants,
  createDecipheriv,
  createHash,
  createHmac,
  generateKeyPairSync,
  privateDecrypt,
  sign,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** SHA-256 of the parts, joined. */
const sha256 = (...parts) =>
  createHash("sha256").update(Buffer.concat(parts)).digest();
/**
 * A UINT16, big-endian as every integer in a TPM structure.
 * Called by: the structure builders here.
 */
export const u16 = (n) => Buffer.from([(n >> 8) & 255, n & 255]);
/**
 * A UINT32, big-endian. `>>> 0` keeps attribute masks positive.
 * Called by: the structure builders here.
 */
export const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
/**
 * A TPM2B: the bytes after their two-byte length.
 * Called by: the structure builders here.
 */
export const tpm2b = (b) => Buffer.concat([u16(b.length), b]);
/** Bytes from base64url, the encoding of a JWK's fields. */
const b64u = (s) => Buffer.from(s, "base64url");

/**
 * TPMA_OBJECT attribute bits.
 * Used by: the attribute sets below and unit/tpm.test.ts.
 */
export const ATTR = {
  fixedTPM: 0x2,
  fixedParent: 0x10,
  sensitiveDataOrigin: 0x20,
  userWithAuth: 0x40,
  restricted: 0x10000,
  decrypt: 0x20000,
  sign: 0x40000,
};
/** What the server requires of both keys: made in this TPM and unable to leave it. */
const BASE =
  ATTR.fixedTPM |
  ATTR.fixedParent |
  ATTR.sensitiveDataOrigin |
  ATTR.userWithAuth;
/**
 * An attestation key's attributes. `restricted` makes it sign only what the TPM itself produced.
 */
export const AK_ATTRS = BASE | ATTR.restricted | ATTR.sign;
/** A device key's attributes. */
export const KEY_ATTRS = BASE | ATTR.sign;

/**
 * TPMT_PUBLIC of an RSA-2048 signing key (RSASSA).
 * Called by: softwareTpm() and unit/tpm.test.ts.
 *
 * @param {import("node:crypto").KeyObject} publicKey
 * @param {{attributes?: number, hash?: number}} [options] - `hash` is a TPM_ALG_ID; 0x0b is
 *   SHA-256.
 * @returns {Buffer}
 */
export function rsaPublic(
  publicKey,
  { attributes = AK_ATTRS, hash = 0x0b } = {},
) {
  const { n } = publicKey.export({ format: "jwk" });
  return Buffer.concat([
    // TPM_ALG_RSA, nameAlg SHA-256, attributes, no authPolicy.
    u16(0x0001),
    u16(0x000b),
    u32(attributes),
    tpm2b(Buffer.alloc(0)),
    // Symmetric NULL, RSASSA with `hash`, 2048 bits, default exponent (0 means 65537), modulus.
    u16(0x0010),
    u16(0x0014),
    u16(hash),
    u16(2048),
    u32(0),
    tpm2b(b64u(n)),
  ]);
}

/**
 * TPMT_PUBLIC of a NIST P-256 key.
 * Called by: softwareTpm() and unit/tpm.test.ts.
 *
 * @param {import("node:crypto").KeyObject} publicKey
 * @param {{attributes?: number}} [options]
 * @returns {Buffer}
 */
export function eccPublic(publicKey, { attributes = KEY_ATTRS } = {}) {
  const { x, y } = publicKey.export({ format: "jwk" });
  return Buffer.concat([
    // TPM_ALG_ECC, nameAlg SHA-256, attributes, no authPolicy.
    u16(0x0023),
    u16(0x000b),
    u32(attributes),
    tpm2b(Buffer.alloc(0)),
    // Symmetric NULL, scheme NULL, curve P-256, KDF NULL, then the point.
    u16(0x0010),
    u16(0x0010),
    u16(0x0003),
    u16(0x0010),
    tpm2b(b64u(x)),
    tpm2b(b64u(y)),
  ]);
}

/**
 * An object's Name: its nameAlg (SHA-256), then the hash of its public area.
 * Called by: attest(), api/p13-attestation.test.ts and unit/tpm.test.ts.
 *
 * @param {Buffer} publicArea - a TPMT_PUBLIC.
 * @returns {Buffer}
 */
export const nameOf = (publicArea) =>
  Buffer.concat([u16(0x000b), sha256(publicArea)]);

/**
 * A TPMS_ATTEST: magic, type, the signer's name, the caller's data, clock and firmware, then what
 * is attested.
 * Called by: certifyInfo() and quoteInfo().
 *
 * @param {number} type - 0x8017 certify, 0x8018 quote.
 * @param {Buffer} extraData - binds the statement to one request.
 * @param {Buffer} body
 * @param {number} [magic] - TPM_GENERATED_VALUE, which a restricted key won't sign in data from
 *   outside the TPM.
 */
function attest(type, extraData, body, magic = 0xff544347) {
  return Buffer.concat([
    u32(magic),
    u16(type),
    tpm2b(nameOf(Buffer.from("signer"))),
    tpm2b(extraData),
    Buffer.alloc(17),
    Buffer.alloc(8),
    body, // clockInfo and firmwareVersion, all zero
  ]);
}

/**
 * What TPM2_Certify signs: that the TPM holds the object called `name`. The qualified name isn't
 * modelled, so the name stands in for it.
 * Called by: api/p13-attestation.test.ts and unit/tpm.test.ts.
 *
 * @param {Buffer} name
 * @param {Buffer} extraData
 * @param {number} [magic]
 * @returns {Buffer}
 */
export const certifyInfo = (name, extraData, magic) =>
  attest(0x8017, extraData, Buffer.concat([tpm2b(name), tpm2b(name)]), magic);

/**
 * What TPM2_Quote signs: the SHA-256 PCRs selected, and the digest of their values.
 * Called by: api/p13-attestation.test.ts and unit/tpm.test.ts.
 *
 * @param {number[]} pcrs
 * @param {Buffer} pcrDigest
 * @param {Buffer} extraData
 * @returns {Buffer}
 */
export function quoteInfo(pcrs, pcrDigest, extraData) {
  const mask = Buffer.alloc(3);
  // One bit per PCR, the lowest first in each byte.
  for (const i of pcrs) mask[i >> 3] |= 1 << (i & 7);
  return attest(
    0x8018,
    extraData,
    Buffer.concat([
      u32(1),
      u16(0x000b),
      Buffer.from([3]),
      mask,
      tpm2b(pcrDigest),
    ]),
  );
}

/**
 * A TPMT_SIGNATURE: RSASSA with SHA-256.
 * Called by: api/p13-attestation.test.ts and unit/tpm.test.ts.
 *
 * @param {import("node:crypto").KeyObject} privateKey
 * @param {Buffer} data
 * @returns {Buffer}
 */
export const tpmSignature = (privateKey, data) =>
  Buffer.concat([
    u16(0x0014),
    u16(0x000b),
    tpm2b(sign("sha256", data, privateKey)),
  ]);

/**
 * TPM2_ActivateCredential: what the TPM holding the EK and the AK does.
 * Called by: api/p13-attestation.test.ts and unit/tpm.test.ts.
 *
 * @param {import("node:crypto").KeyObject} ekPrivate
 * @param {Buffer} akName - nameOf() the AK's public area.
 * @param {{credential: Buffer, encryptedSecret: Buffer}} challenge - as the server's
 *   makeCredential() returns it.
 * @returns {Buffer} the secret.
 * @throws {Error} when the EK or the AK isn't the one the credential was made for.
 */
export function activateCredential(
  ekPrivate,
  akName,
  { credential, encryptedSecret },
) {
  /** What a TPM2B holds: its two-byte size taken off. */
  const body = (b) => b.subarray(2, 2 + b.readUInt16BE(0));
  const seed = privateDecrypt(
    {
      key: ekPrivate,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
      oaepLabel: Buffer.from("IDENTITY\0"),
    },
    body(encryptedSecret),
  );
  /** KDFa (SP 800-108 counter mode with HMAC-SHA-256), for at most one block of output. */
  const kdfa = (label, context, bits) =>
    createHmac("sha256", seed)
      .update(
        Buffer.concat([u32(1), Buffer.from(`${label}\0`), context, u32(bits)]),
      )
      .digest()
      .subarray(0, bits / 8);
  const object = body(credential);
  const mac = body(object);
  const encrypted = object.subarray(2 + mac.length);
  // Encrypt-then-MAC, and the MAC covers the AK's name: another AK can't open the credential.
  const expected = createHmac("sha256", kdfa("INTEGRITY", Buffer.alloc(0), 256))
    .update(Buffer.concat([encrypted, akName]))
    .digest();
  if (!expected.equals(mac)) throw new Error("integrity check failed");
  const decipher = createDecipheriv(
    "aes-128-cfb",
    kdfa("STORAGE", akName, 128),
    Buffer.alloc(16),
  );
  return body(Buffer.concat([decipher.update(encrypted), decipher.final()]));
}

/**
 * One machine's keys: the endorsement key, an attestation key, and the device key it certifies,
 * with the public areas of the last two.
 * Called by: api/p13-attestation.test.ts and unit/tpm.test.ts.
 *
 * @param {object} [ek] - an existing key pair, to give the same TPM new keys.
 */
export function softwareTpm(
  ek = generateKeyPairSync("rsa", { modulusLength: 2048 }),
) {
  const ak = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const device = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    ek,
    ak,
    device,
    akPublic: rsaPublic(ak.publicKey),
    keyPublic: eccPublic(device.publicKey),
  };
}

// ---- TCG boot log (the crypto-agile format Windows returns) ----

/** A little-endian UINT32, the byte order of the boot log. */
const le32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
/** A little-endian UINT16. */
const le16 = (n) => u32(n).subarray(2).reverse();
/** A little-endian UINT64, for values that fit in 32 bits. */
const le64 = (n) => Buffer.concat([le32(n), le32(0)]);

/** TCG event types used here. */
export const EV = {
  noAction: 3,
  separator: 4,
  eventTag: 6,
  variableConfig: 0x80000001,
};

/**
 * PCR 7: the value of the SecureBoot variable.
 * Called by: goodBoot(), api/p13-attestation.test.ts and unit/boot-log.test.ts.
 *
 * @param {boolean} enabled
 */
export function secureBootEvent(enabled) {
  const name = Buffer.from("SecureBoot", "utf16le");
  // UEFI_VARIABLE_DATA: GUID, name length in characters, data length, name, data.
  const body = Buffer.concat([
    Buffer.alloc(16),
    le64(10),
    le64(1),
    name,
    Buffer.from([enabled ? 1 : 0]),
  ]);
  return { pcr: 7, type: EV.variableConfig, body };
}

/**
 * Windows' boot settings as it measures them into PCR 12: tags inside a container.
 * Called by: goodBoot() and unit/boot-log.test.ts.
 *
 * @param {Record<string, boolean|undefined>} [settings] - changes to a safe configuration;
 *   undefined leaves that setting unmeasured.
 */
export function bootConfigEvent(settings = {}) {
  const ids = {
    bootDebugging: 0x00040001,
    kernelDebug: 0x00050001,
    codeIntegrity: 0x00050002,
    testSigning: 0x00050003,
  };
  const all = {
    bootDebugging: false,
    kernelDebug: false,
    codeIntegrity: true,
    testSigning: false,
    ...settings,
  };
  const tags = Object.entries(all)
    .filter(([, on]) => on !== undefined)
    .map(([name, on]) =>
      Buffer.concat([le32(ids[name]), le32(1), Buffer.from([on ? 1 : 0])]),
    );
  const inner = Buffer.concat(tags);
  return {
    pcr: 12,
    type: EV.eventTag,
    body: Buffer.concat([le32(0x40010001), le32(inner.length), inner]),
  };
}

/** A public certificate: Microsoft's "Windows UEFI CA 2023", as found in a UEFI db. */
export const WINDOWS_BOOT_CA = readFileSync(
  new URL("./windows-uefi-ca-2023.der", import.meta.url),
);

/**
 * PCR 7: which db certificate the firmware accepted an image under (EFI_VARIABLE_AUTHORITY).
 * Called by: goodBoot() and unit/boot-log.test.ts.
 *
 * @param {Buffer} [cert] - DER.
 */
export function bootAuthority(cert = WINDOWS_BOOT_CA) {
  return {
    ...dbVariable(Buffer.concat([Buffer.alloc(16), cert])),
    type: 0x800000e0,
  };
}

/**
 * PCR 7: an event about the `db` variable (EFI_VARIABLE_DATA).
 * Called by: bootAuthority() and unit/boot-log.test.ts.
 *
 * @param {Buffer} data - the variable's contents.
 */
export function dbVariable(data) {
  const le64 = (n) => Buffer.concat([le32(n), le32(0)]);
  return {
    pcr: 7,
    type: 0x80000001,
    body: Buffer.concat([
      Buffer.alloc(16),
      le64(2),
      le64(data.length),
      Buffer.from("db", "utf16le"),
      data,
    ]),
  };
}

/**
 * The event that closes a PCR to the firmware (or, with another body, to Windows).
 * Called by: goodBoot().
 *
 * @param {number} pcr
 * @param {Buffer} [body]
 */
export const separator = (pcr, body = Buffer.alloc(4)) => ({
  pcr,
  type: EV.separator,
  body,
});

/**
 * The order a Windows machine measures in: firmware, its boot manager's CA, then Windows' settings.
 * Called by: api/p13-attestation.test.ts and unit/boot-log.test.ts.
 *
 * @param {object} [config]
 */
export const goodBoot = (config = bootConfigEvent()) => [
  secureBootEvent(true),
  separator(7),
  bootAuthority(),
  config,
  separator(12, Buffer.from("WBCL")),
];

/**
 * The log's bytes. An event's own `digest` overrides what it claims was measured.
 * Called by: api/p13-attestation.test.ts and unit/boot-log.test.ts.
 *
 * @param {{pcr: number, type: number, body: Buffer, digest?: Buffer}[]} events
 * @returns {Buffer}
 */
export function bootLog(events) {
  // TCG_EfiSpecIdEvent: signature, platform class, version 2.0 errata 0 with 64-bit UINTN, one
  // algorithm (SHA-256, 32 bytes), no vendor info.
  const spec = Buffer.concat([
    Buffer.from("Spec ID Event03\0"),
    le32(0),
    Buffer.from([0, 2, 0, 2]),
    le32(1),
    le16(0x000b),
    le16(32),
    Buffer.from([0]),
  ]);
  return Buffer.concat([
    // The first event keeps the old format, with a SHA-1 digest; the rest are TCG_PCR_EVENT2.
    le32(0),
    le32(EV.noAction),
    Buffer.alloc(20),
    le32(spec.length),
    spec,
    ...events.map((e) =>
      Buffer.concat([
        le32(e.pcr),
        le32(e.type),
        le32(1),
        le16(0x000b),
        e.digest ?? sha256(e.body),
        le32(e.body.length),
        e.body,
      ]),
    ),
  ]);
}

/**
 * The quote a TPM would give after measuring `events`.
 * PCRs nothing was measured into are zero.
 * Called by: api/p13-attestation.test.ts and unit/boot-log.test.ts.
 *
 * @param {object[]} events
 * @param {number[]} [pcrs] - by default the ones the server's boot policy asks for.
 * @returns {{pcrs: number[], pcrDigest: Buffer}}
 */
export function bootQuote(events, pcrs = [0, 2, 4, 7, 11, 12, 13, 14]) {
  const values = new Map();
  for (const e of events) {
    if (e.type === EV.noAction) continue;
    values.set(
      e.pcr,
      sha256(values.get(e.pcr) ?? Buffer.alloc(32), e.digest ?? sha256(e.body)),
    );
  }
  return {
    pcrs,
    pcrDigest: sha256(...pcrs.map((i) => values.get(i) ?? Buffer.alloc(32))),
  };
}

// ---- A throwaway TPM maker CA (openssl), shaped like a real EK chain ----

/** OpenSSL extensions of a maker's CA. */
export const CA_EXT =
  "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign";
/** Those of an endorsement key's certificate: 2.23.133.8.1 is tcg-kp-EKCertificate. */
export const EK_EXT =
  "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,keyEncipherment\nextendedKeyUsage=2.23.133.8.1\nsubjectAltName=critical,DNS:tpm.test";

/**
 * `<work>/<name>.crt` and `.key`, signed by `<ca>` (self-signed without one).
 * Called by: testEkCa(), api/p13-attestation.test.ts and unit/ek-cert.test.ts.
 *
 * @param {string} work
 * @param {string} name
 * @param {string|undefined} ca
 * @param {string} extensions - lines of an OpenSSL extension section.
 * @param {string[]} [keyArgs]
 * @param {string} [subject] - "/" for none, as on real EK certificates.
 */
export function issueCert(
  work,
  name,
  ca,
  extensions,
  keyArgs = ["-newkey", "rsa:2048"],
  subject = `/CN=${name}`,
) {
  const path = (f) => join(work, f);
  writeFileSync(
    path(`${name}.cnf`),
    `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=x\n[ext]\n${extensions}\n`,
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-days",
      "2",
      ...keyArgs,
      "-subj",
      subject,
      "-config",
      path(`${name}.cnf`),
      "-extensions",
      "ext",
      "-keyout",
      path(`${name}.key`),
      "-out",
      path(`${name}.crt`),
      ...(ca ? ["-CA", path(`${ca}.crt`), "-CAkey", path(`${ca}.key`)] : []),
    ],
    { stdio: "pipe", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
  );
}

/**
 * A root and intermediate in `work`, their certificates copied to `trusted`.
 * Called by: api/p13-attestation.test.ts and unit/ek-cert.test.ts.
 *
 * @param {string} work
 * @param {string} trusted - the directory that DEVICE_EK_CA_DIR names.
 */
export function testEkCa(work, trusted) {
  issueCert(work, "Test TPM Root", undefined, CA_EXT);
  issueCert(work, "Test TPM CA", "Test TPM Root", CA_EXT);
  mkdirSync(trusted, { recursive: true });
  copyFileSync(join(work, "Test TPM Root.crt"), join(trusted, "root.crt"));
  copyFileSync(
    join(work, "Test TPM CA.crt"),
    join(trusted, "intermediate.pem"),
  );
}

/**
 * A certificate that issueCert() made, as PEM.
 * Called by: api/p13-attestation.test.ts.
 *
 * @param {string} work
 * @param {string} name
 * @returns {Buffer}
 */
export const readCert = (work, name) => readFileSync(join(work, `${name}.crt`));
