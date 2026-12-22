// A software stand-in for a TPM 2.0: builds the structures rudrm-agent sends
// (TPMT_PUBLIC, TPMS_ATTEST, TPMT_SIGNATURE) and opens a MakeCredential
// challenge. Test-only; swtpm fixtures check the server against a real
// implementation.
import {
  constants, createDecipheriv, createHash, createHmac, generateKeyPairSync, privateDecrypt, sign,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
export const u16 = (n) => Buffer.from([(n >> 8) & 255, n & 255]);
export const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
export const tpm2b = (b) => Buffer.concat([u16(b.length), b]);
const b64u = (s) => Buffer.from(s, "base64url");

export const ATTR = {
  fixedTPM: 0x2, fixedParent: 0x10, sensitiveDataOrigin: 0x20, userWithAuth: 0x40,
  restricted: 0x10000, decrypt: 0x20000, sign: 0x40000,
};
const BASE = ATTR.fixedTPM | ATTR.fixedParent | ATTR.sensitiveDataOrigin | ATTR.userWithAuth;
export const AK_ATTRS = BASE | ATTR.restricted | ATTR.sign;
export const KEY_ATTRS = BASE | ATTR.sign;

/** TPMT_PUBLIC of an RSA-2048 signing key (RSASSA). */
export function rsaPublic(publicKey, { attributes = AK_ATTRS, hash = 0x0b } = {}) {
  const { n } = publicKey.export({ format: "jwk" });
  return Buffer.concat([
    u16(0x0001), u16(0x000b), u32(attributes), tpm2b(Buffer.alloc(0)),
    u16(0x0010), u16(0x0014), u16(hash), u16(2048), u32(0), tpm2b(b64u(n)),
  ]);
}

/** TPMT_PUBLIC of a NIST P-256 key. */
export function eccPublic(publicKey, { attributes = KEY_ATTRS } = {}) {
  const { x, y } = publicKey.export({ format: "jwk" });
  return Buffer.concat([
    u16(0x0023), u16(0x000b), u32(attributes), tpm2b(Buffer.alloc(0)),
    u16(0x0010), u16(0x0010), u16(0x0003), u16(0x0010), tpm2b(b64u(x)), tpm2b(b64u(y)),
  ]);
}

export const nameOf = (publicArea) => Buffer.concat([u16(0x000b), sha256(publicArea)]);

function attest(type, extraData, body, magic = 0xff544347) {
  return Buffer.concat([
    u32(magic), u16(type), tpm2b(nameOf(Buffer.from("signer"))), tpm2b(extraData),
    Buffer.alloc(17), Buffer.alloc(8), body,
  ]);
}

export const certifyInfo = (name, extraData, magic) =>
  attest(0x8017, extraData, Buffer.concat([tpm2b(name), tpm2b(name)]), magic);

export function quoteInfo(pcrs, pcrDigest, extraData) {
  const mask = Buffer.alloc(3);
  for (const i of pcrs) mask[i >> 3] |= 1 << (i & 7);
  return attest(0x8018, extraData, Buffer.concat([u32(1), u16(0x000b), Buffer.from([3]), mask, tpm2b(pcrDigest)]));
}

export const tpmSignature = (privateKey, data) =>
  Buffer.concat([u16(0x0014), u16(0x000b), tpm2b(sign("sha256", data, privateKey))]);

/** TPM2_ActivateCredential: what the TPM holding the EK and the AK does. */
export function activateCredential(ekPrivate, akName, { credential, encryptedSecret }) {
  const body = (b) => b.subarray(2, 2 + b.readUInt16BE(0));
  const seed = privateDecrypt(
    { key: ekPrivate, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256", oaepLabel: Buffer.from("IDENTITY\0") },
    body(encryptedSecret),
  );
  const kdfa = (label, context, bits) =>
    createHmac("sha256", seed)
      .update(Buffer.concat([u32(1), Buffer.from(`${label}\0`), context, u32(bits)]))
      .digest().subarray(0, bits / 8);
  const object = body(credential);
  const mac = body(object);
  const encrypted = object.subarray(2 + mac.length);
  const expected = createHmac("sha256", kdfa("INTEGRITY", Buffer.alloc(0), 256))
    .update(Buffer.concat([encrypted, akName])).digest();
  if (!expected.equals(mac)) throw new Error("integrity check failed");
  const decipher = createDecipheriv("aes-128-cfb", kdfa("STORAGE", akName, 128), Buffer.alloc(16));
  return body(Buffer.concat([decipher.update(encrypted), decipher.final()]));
}

export function softwareTpm(ek = generateKeyPairSync("rsa", { modulusLength: 2048 })) {
  const ak = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const device = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { ek, ak, device, akPublic: rsaPublic(ak.publicKey), keyPublic: eccPublic(device.publicKey) };
}

// ---- TCG boot log (the crypto-agile format Windows returns) ----

const le32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const le16 = (n) => u32(n).subarray(2).reverse();
const le64 = (n) => Buffer.concat([le32(n), le32(0)]);

export const EV = { noAction: 3, separator: 4, eventTag: 6, variableConfig: 0x80000001 };

export function secureBootEvent(enabled) {
  const name = Buffer.from("SecureBoot", "utf16le");
  const body = Buffer.concat([Buffer.alloc(16), le64(10), le64(1), name, Buffer.from([enabled ? 1 : 0])]);
  return { pcr: 7, type: EV.variableConfig, body };
}

/** Windows' boot settings as it measures them into PCR 12: tags inside a container. */
export function bootConfigEvent(settings = {}) {
  const ids = { bootDebugging: 0x00040001, kernelDebug: 0x00050001, codeIntegrity: 0x00050002, testSigning: 0x00050003 };
  const all = { bootDebugging: false, kernelDebug: false, codeIntegrity: true, testSigning: false, ...settings };
  const tags = Object.entries(all)
    .filter(([, on]) => on !== undefined)
    .map(([name, on]) => Buffer.concat([le32(ids[name]), le32(1), Buffer.from([on ? 1 : 0])]));
  const inner = Buffer.concat(tags);
  return { pcr: 12, type: EV.eventTag, body: Buffer.concat([le32(0x40010001), le32(inner.length), inner]) };
}

/** A public certificate: Microsoft's "Windows UEFI CA 2023", as found in a UEFI db. */
export const WINDOWS_BOOT_CA = readFileSync(new URL("./windows-uefi-ca-2023.der", import.meta.url));

/** PCR 7: which db certificate the firmware accepted an image under (EFI_VARIABLE_AUTHORITY). */
export function bootAuthority(cert = WINDOWS_BOOT_CA) {
  return { ...dbVariable(Buffer.concat([Buffer.alloc(16), cert])), type: 0x800000e0 };
}

/** PCR 7: an event about the `db` variable (EFI_VARIABLE_DATA). */
export function dbVariable(data) {
  const le64 = (n) => Buffer.concat([le32(n), le32(0)]);
  return {
    pcr: 7,
    type: 0x80000001,
    body: Buffer.concat([Buffer.alloc(16), le64(2), le64(data.length), Buffer.from("db", "utf16le"), data]),
  };
}

export const separator = (pcr, body = Buffer.alloc(4)) => ({ pcr, type: EV.separator, body });

/** The order a Windows machine measures in: firmware, its boot manager's CA, then Windows' settings. */
export const goodBoot = (config = bootConfigEvent()) => [
  secureBootEvent(true),
  separator(7),
  bootAuthority(),
  config,
  separator(12, Buffer.from("WBCL")),
];

/** The log bytes. `digest` overrides what an event claims was measured. */
export function bootLog(events) {
  const spec = Buffer.concat([
    Buffer.from("Spec ID Event03\0"), le32(0), Buffer.from([0, 2, 0, 2]), le32(1), le16(0x000b), le16(32), Buffer.from([0]),
  ]);
  return Buffer.concat([
    le32(0), le32(EV.noAction), Buffer.alloc(20), le32(spec.length), spec,
    ...events.map((e) => Buffer.concat([
      le32(e.pcr), le32(e.type), le32(1), le16(0x000b), e.digest ?? sha256(e.body), le32(e.body.length), e.body,
    ])),
  ]);
}

/** The quote a TPM would give after measuring `events`. */
export function bootQuote(events, pcrs = [0, 2, 4, 7, 11, 12, 13, 14]) {
  const values = new Map();
  for (const e of events) {
    if (e.type === EV.noAction) continue;
    values.set(e.pcr, sha256(values.get(e.pcr) ?? Buffer.alloc(32), e.digest ?? sha256(e.body)));
  }
  return { pcrs, pcrDigest: sha256(...pcrs.map((i) => values.get(i) ?? Buffer.alloc(32))) };
}

// ---- A throwaway TPM maker CA (openssl), shaped like a real EK chain ----

export const CA_EXT = "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign";
export const EK_EXT =
  "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,keyEncipherment\nextendedKeyUsage=2.23.133.8.1\nsubjectAltName=critical,DNS:tpm.test";

/** `<work>/<name>.crt` and `.key`, signed by `<ca>` (self-signed without one). */
export function issueCert(work, name, ca, extensions, keyArgs = ["-newkey", "rsa:2048"], subject = `/CN=${name}`) {
  const path = (f) => join(work, f);
  writeFileSync(path(`${name}.cnf`), `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=x\n[ext]\n${extensions}\n`);
  execFileSync("openssl", [
    "req", "-x509", "-nodes", "-days", "2", ...keyArgs, "-subj", subject,
    "-config", path(`${name}.cnf`), "-extensions", "ext",
    "-keyout", path(`${name}.key`), "-out", path(`${name}.crt`),
    ...(ca ? ["-CA", path(`${ca}.crt`), "-CAkey", path(`${ca}.key`)] : []),
  ], { stdio: "pipe", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
}

/** A root and intermediate in `work`, their certificates copied to `trusted`. */
export function testEkCa(work, trusted) {
  issueCert(work, "Test TPM Root", undefined, CA_EXT);
  issueCert(work, "Test TPM CA", "Test TPM Root", CA_EXT);
  mkdirSync(trusted, { recursive: true });
  copyFileSync(join(work, "Test TPM Root.crt"), join(trusted, "root.crt"));
  copyFileSync(join(work, "Test TPM CA.crt"), join(trusted, "intermediate.pem"));
}

export const readCert = (work, name) => readFileSync(join(work, `${name}.crt`));
