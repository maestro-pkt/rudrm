/**
 * @module tests/unit/tpm.test
 * server/utils/tpm.ts: the TPM 2.0 structures behind key attestation and PCR
 * quotes (site/history/tpm-attestation-design.md). The inputs come from the
 * client, so every refusal here matters.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ATTR,
  AK_ATTRS,
  KEY_ATTRS,
  activateCredential,
  certifyInfo,
  eccPublic,
  nameOf,
  quoteInfo,
  rsaPublic,
  softwareTpm,
  tpmSignature,
} from "../lib/tpm.mjs";

const { makeCredential, parseAk, verifyCertify, verifyQuote } =
  await import("../../server/server/utils/tpm.ts");

/** The machine all tests here use. */
const tpm = softwareTpm();
/** The extraData expected in its statements. */
const extra = randomBytes(32);
/** A valid statement about the machine's device key. */
const info = certifyInfo(nameOf(tpm.keyPublic), extra);
/**
 * Valid input for verifyCertify(); tests change one field.
 * Called by: the "certify" tests.
 */
const good = () => ({
  akPublic: tpm.akPublic,
  attest: info,
  signature: tpmSignature(tpm.ak.privateKey, info),
  keyPublic: tpm.keyPublic,
  extraData: extra,
});

describe("attestation key", () => {
  it("accepts a restricted signing key that cannot leave its TPM", () => {
    expect(parseAk(tpm.akPublic).name.equals(nameOf(tpm.akPublic))).toBe(true);
  });

  for (const [what, attributes] of [
    ["unrestricted", AK_ATTRS & ~ATTR.restricted],
    ["exportable", AK_ATTRS & ~ATTR.fixedTPM],
    ["movable to another parent", AK_ATTRS & ~ATTR.fixedParent],
    ["imported from outside", AK_ATTRS & ~ATTR.sensitiveDataOrigin],
    ["also a decryption key", AK_ATTRS | ATTR.decrypt],
  ] as const) {
    it(`refuses one that is ${what}`, () => {
      expect(() =>
        parseAk(rsaPublic(tpm.ak.publicKey, { attributes })),
      ).toThrow(/attestation key/);
    });
  }

  it("refuses a SHA-1 scheme (PCP's default)", () => {
    expect(() => parseAk(rsaPublic(tpm.ak.publicKey, { hash: 0x04 }))).toThrow(
      /attestation key/,
    );
  });

  it("refuses truncated and over-long structures", () => {
    for (const bad of [
      tpm.akPublic.subarray(0, 40),
      Buffer.concat([tpm.akPublic, Buffer.from([0])]),
      Buffer.alloc(0),
    ]) {
      expect(() => parseAk(bad)).toThrow(/TPM structure/);
    }
  });
});

describe("certify", () => {
  it("returns the certified device key", () => {
    const key = verifyCertify(good());
    expect(key.equals(tpm.device.publicKey)).toBe(true);
  });

  it("refuses a signature from another key", () => {
    const other = softwareTpm();
    expect(() =>
      verifyCertify({
        ...good(),
        signature: tpmSignature(other.ak.privateKey, info),
      }),
    ).toThrow(/signature/);
  });

  it("refuses a statement made for another request", () => {
    expect(() =>
      verifyCertify({ ...good(), extraData: randomBytes(32) }),
    ).toThrow(/another request/);
  });

  it("refuses a statement about another key", () => {
    const other = softwareTpm();
    expect(() =>
      verifyCertify({ ...good(), keyPublic: other.keyPublic }),
    ).toThrow(/another key/);
  });

  it("refuses a certified key that is exportable", () => {
    const keyPublic = eccPublic(tpm.device.publicKey, {
      attributes: KEY_ATTRS & ~ATTR.fixedTPM,
    });
    const attest = certifyInfo(nameOf(keyPublic), extra);
    expect(() =>
      verifyCertify({
        ...good(),
        keyPublic,
        attest,
        signature: tpmSignature(tpm.ak.privateKey, attest),
      }),
    ).toThrow(/device key/);
  });

  it("refuses data the TPM did not generate", () => {
    const attest = certifyInfo(nameOf(tpm.keyPublic), extra, 0x12345678);
    expect(() =>
      verifyCertify({
        ...good(),
        attest,
        signature: tpmSignature(tpm.ak.privateKey, attest),
      }),
    ).toThrow(/TPM structure/);
  });

  it("refuses a quote passed off as a certification", () => {
    const attest = quoteInfo([7], randomBytes(32), extra);
    expect(() =>
      verifyCertify({
        ...good(),
        attest,
        signature: tpmSignature(tpm.ak.privateKey, attest),
      }),
    ).toThrow(/TPM structure/);
  });
});

describe("quote", () => {
  const pcrs = [0, 2, 4, 7, 11, 12, 13, 14];
  const digest = createHash("sha256").update("pcrs").digest();
  const attest = quoteInfo(pcrs, digest, extra);
  /**
   * Valid input for verifyQuote().
   * Called by: the "quote" tests.
   */
  const quote = () => ({
    akPublic: tpm.akPublic,
    attest,
    signature: tpmSignature(tpm.ak.privateKey, attest),
    extraData: extra,
  });

  it("returns the SHA-256 PCRs and their digest", () => {
    expect(verifyQuote(quote())).toEqual({ pcrs, pcrDigest: digest });
  });

  it("refuses a replayed quote", () => {
    expect(() =>
      verifyQuote({ ...quote(), extraData: randomBytes(32) }),
    ).toThrow(/another request/);
  });
});

describe("credential activation", () => {
  it("gives the secret only to the holder of both the EK and the named AK", () => {
    const secret = randomBytes(32);
    const name = nameOf(tpm.akPublic);
    const challenge = makeCredential(tpm.ek.publicKey, name, secret);
    expect(
      activateCredential(tpm.ek.privateKey, name, challenge).equals(secret),
    ).toBe(true);
    const other = softwareTpm();
    expect(() =>
      activateCredential(other.ek.privateKey, name, challenge),
    ).toThrow();
    expect(() =>
      activateCredential(tpm.ek.privateKey, nameOf(other.akPublic), challenge),
    ).toThrow(/integrity/);
  });

  it("refuses an EK that is not RSA-2048", () => {
    expect(() =>
      makeCredential(
        tpm.device.publicKey,
        nameOf(tpm.akPublic),
        randomBytes(32),
      ),
    ).toThrow(/RSA-2048/);
  });
});
