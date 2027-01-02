/**
 * @module tests/unit/extensions-deviceauth-license.test
 * Phase 1 unit tests: extensions.ts window math (T-22), device-auth.ts
 * purpose binding (T-01/T-30), license-token.ts tamper/type checks (P3-01).
 * The DB-backed halves (approvedExtensionUntil, authenticateDevice's device
 * lookup) stay integration (p5-extensions, p9-device-tpm, p3-licenses) -
 * here we pin the pure cores those routes compose.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import {
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
} from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/server/db/index.ts", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [] }) }),
    }),
  },
}));
vi.mock("../../server/server/utils/metrics.ts", () => ({
  metrics: () => ({ auditEvents: { inc: () => {} } }),
  timed: (_op: string, fn: () => unknown) => fn(),
}));
// license-signer reads PKI files / a KMS at import via license-token.ts's
// verify path. Mock it with a generated ML-DSA keypair so token tests run
// hermetically; signWithLicenseKey mirrors the real contract (sign + verify).
// NOTE: server sources import it extensionless ("./license-signer"), so the
// mock must target that specifier resolved from the server tree - mocking
// the ".../license-signer.ts" path from tests/unit does not intercept it
// (verified 2026-12-21: foreign-signature test passed against the real
// file signer). vi.mock with a resolver-relative path:
/** The mocked license-signing key. */
const testKeys = generateKeyPairSync("ml-dsa-87");
vi.mock("../../server/server/utils/license-signer", () => ({
  licenseVerifyKey: () => testKeys.publicKey,
  signWithLicenseKey: async (data: Buffer) => {
    const sig = nodeSign(null, data, testKeys.privateKey);
    if (!nodeVerify(null, data, testKeys.publicKey, sig))
      throw new Error("signer mismatch");
    return sig;
  },
  licenseSigningCertPem: () => "----- test -----",
  licenseSignerProvider: () => "file",
}));

const { windowEndFromExtension } =
  await import("../../server/server/utils/extensions.ts");
const {
  deviceSigningInput,
  purposeDigest,
  leaseRequestDigest,
  tierELeasePurpose,
} = await import("../../server/server/utils/device-auth.ts");
const { signLicense, verifyLicenseToken, signClipGrant, verifyCompact } =
  await import("../../server/server/utils/license-token.ts");
type LicensePayload =
  import("../../server/server/utils/license-token.ts").LicensePayload;

describe("extensions windowEndFromExtension (T-22: path-scoped extension)", () => {
  const notAfter = new Date("2026-01-02T00:00:00Z");
  const later = new Date("2026-01-05T00:00:00Z");
  const earlier = new Date("2026-01-01T00:00:00Z");

  it("no extension -> the item's own end", () => {
    expect(windowEndFromExtension(notAfter, null)).toEqual(notAfter);
  });

  it("a later approved extension for this path moves the end", () => {
    expect(windowEndFromExtension(notAfter, later)).toEqual(later);
  });

  it("never moves the end earlier than the item's own end", () => {
    expect(windowEndFromExtension(notAfter, earlier)).toEqual(notAfter);
    expect(windowEndFromExtension(notAfter, notAfter)).toEqual(notAfter);
  });
});

describe("device-auth purpose binding (replay across actions must fail)", () => {
  it("deviceSigningInput: empty purpose signs the bare nonce; else nonce\\npurpose", () => {
    expect(deviceSigningInput("abc", "").toString("utf8")).toBe("abc");
    expect(deviceSigningInput("abc", "clip-redeem\nX").toString("utf8")).toBe(
      "abc\nclip-redeem\nX",
    );
  });

  it("purposeDigest is stable, base64url, and input-sensitive", () => {
    expect(purposeDigest("hello")).toBe(purposeDigest("hello"));
    expect(purposeDigest("hello")).not.toBe(purposeDigest("hellp"));
    expect(purposeDigest("hello")).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("leaseRequestDigest binds KEM pub + segments + previous lease", () => {
    const pub = { pub: "AAA" };
    const a = leaseRequestDigest({
      clientKemPub: pub,
      segmentIds: ["s1", "s2"],
    });
    expect(a).toBe(
      leaseRequestDigest({
        clientKemPub: pub,
        segmentIds: ["s1", "s2"],
        previousLeaseId: undefined,
      }),
    );
    expect(a).not.toBe(
      leaseRequestDigest({ clientKemPub: pub, segmentIds: ["s1"] }),
    );
    expect(a).not.toBe(
      leaseRequestDigest({
        clientKemPub: pub,
        segmentIds: ["s1", "s2"],
        previousLeaseId: "prev",
      }),
    );
    expect(a).not.toBe(
      leaseRequestDigest({
        clientKemPub: { pub: "BBB" },
        segmentIds: ["s1", "s2"],
      }),
    );
    // Segment order matters: segments are leased as a set, but the digest
    // must not silently collide across orderings the client chose.
    expect(a).not.toBe(
      leaseRequestDigest({ clientKemPub: pub, segmentIds: ["s2", "s1"] }),
    );
  });

  it("tierELeasePurpose namespaces the digest by license", () => {
    const body = {
      clientKemPub: { pub: "AAA" },
      segmentIds: ["s1"],
      licenseId: "lic-1",
    };
    expect(tierELeasePurpose(body)).toBe(
      `tier-e-lease\nlic-1\n${leaseRequestDigest(body)}`,
    );
    expect(tierELeasePurpose(body)).not.toBe(
      tierELeasePurpose({ ...body, licenseId: "lic-2" }),
    );
  });
});

/** A valid license's contents. */
const licensePayload: LicensePayload = {
  licenseId: "lic-1",
  contentId: "content-1",
  userId: "user-1",
  tier: "D",
  rights: {
    canView: true,
    canClipWord: false,
    canClipPpt: false,
    canClipOutlook: false,
    canShare: true,
    canShareWhole: false,
  },
  cnf: { "x5t#S256": "FINGERPRINT" },
  notBefore: "2026-01-01T00:00:00.000Z",
  notAfter: "2026-01-02T00:00:00.000Z",
  issuedAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-01T00:05:00.000Z",
};

describe("license-token compact form (P3-01/P3-02)", () => {
  it("round-trips: header alg/typ, payload intact, cnf binding preserved", async () => {
    const token = await signLicense(licensePayload);
    const parts = token.split(".");
    expect(parts).toHaveLength(3);
    const header = JSON.parse(
      Buffer.from(parts[0], "base64url").toString("utf8"),
    );
    expect(header).toEqual({ alg: "ML-DSA-87", typ: "DRM-LICENSE" });
    const verified = verifyLicenseToken(token);
    expect(verified).toEqual(licensePayload);
    expect(verified.cnf["x5t#S256"]).toBe("FINGERPRINT");
  });

  it("any tampering - payload, signature, truncated - is rejected", async () => {
    const token = await signLicense(licensePayload);
    const [h, p, s] = token.split(".");
    // Flip a middle payload character: flipping the first base64url char
    // corrupts the JSON before the signature check even runs (still a
    // rejection, but via JSON.parse - not the invariant under test).
    const mid = Math.floor(p.length / 2);
    const flipped = `${p.slice(0, mid)}${p[mid] === "A" ? "B" : "A"}${p.slice(mid + 1)}`;
    expect(() => verifyLicenseToken(`${h}.${flipped}.${s}`)).toThrow();
    const sigBuf = Buffer.from(s, "base64url");
    sigBuf[0] ^= 1;
    expect(() =>
      verifyLicenseToken(`${h}.${p}.${sigBuf.toString("base64url")}`),
    ).toThrow(/invalid/);
    expect(() => verifyLicenseToken(`${h}.${p}`)).toThrow(/malformed/);
    expect(() => verifyLicenseToken("not.a.token.at.all")).toThrow();
    expect(() => verifyLicenseToken("")).toThrow(/malformed/);
  });

  it("verifyCompact enforces typ: a clip grant is not a license and vice versa", async () => {
    const grant = await signClipGrant({
      grantId: "g1",
      contentId: "content-1",
      userId: "user-1",
      tier: "D",
      targetApp: "word",
      range: { kind: "whole" },
      cnf: { "x5t#S256": "FINGERPRINT" },
      nonce: "n1",
      issuedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:10:00.000Z",
    });
    expect(verifyCompact(grant, "DRM-CLIP-GRANT")).toMatchObject({
      grantId: "g1",
    });
    expect(() => verifyCompact(grant, "DRM-LICENSE")).toThrow(
      /wrong token type/,
    );
    const license = await signLicense(licensePayload);
    expect(() => verifyCompact(license, "DRM-CLIP-GRANT")).toThrow(
      /wrong token type/,
    );
    expect(verifyCompact(license, "DRM-LICENSE")).toMatchObject({
      licenseId: "lic-1",
    });
  });

  it("a token signed by a different key does not verify", async () => {
    const token = await signLicense(licensePayload);
    const other = generateKeyPairSync("ml-dsa-87");
    const [h, p] = token.split(".");
    const foreign = nodeSign(
      null,
      Buffer.from(`${h}.${p}`, "ascii"),
      other.privateKey,
    ).toString("base64url");
    expect(() => verifyLicenseToken(`${h}.${p}.${foreign}`)).toThrow(/invalid/);
  });
});
