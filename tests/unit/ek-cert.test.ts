/**
 * @module tests/unit/ek-cert.test
 * server/utils/ek-cert.ts: is this endorsement key certificate from a TPM maker
 * the operator trusts? (site/history/tpm-attestation-design.md). The test CA is
 * made with openssl, shaped like a real EK chain: root, intermediate, and a leaf
 * with an empty subject and a critical subjectAltName.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CA_EXT as CA,
  EK_EXT as EK,
  issueCert,
  testEkCa,
} from "../lib/tpm.mjs";

const { checkEkChain } = await import("../../server/server/utils/ek-cert.ts");

const work = mkdtempSync(join(tmpdir(), "rudrm-ek-"));
const trusted = join(work, "trusted");
/**
 * A path in the test's directory.
 * Called by: der() and the "endorsement key chain" tests.
 */
const path = (name: string) => join(work, name);
/**
 * A certificate that issue() made, as DER.
 * Called by: the "endorsement key chain" tests.
 */
const der = (name: string) =>
  new X509Certificate(readFileSync(path(`${name}.crt`))).raw;

/**
 * issueCert() in the test's directory: <name>.crt, signed by `ca` or by itself.
 * Called by: beforeAll.
 */
const issue = (
  name: string,
  ca: string | undefined,
  ext: string,
  keyArgs?: string[],
  subject?: string,
) => issueCert(work, name, ca, ext, keyArgs, subject);
beforeAll(() => {
  testEkCa(work, trusted);
  issue("ek", "Test TPM CA", EK, undefined, "/");
  issue("notrust-root", undefined, CA);
  issue("stranger", "notrust-root", EK);
  issue("ec", "Test TPM CA", EK, [
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
  ]);
  issue("subca", "Test TPM CA", CA);
  issue(
    "tls",
    "Test TPM CA",
    "basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth",
    undefined,
    "/",
  );
  issue(
    "plain",
    "Test TPM CA",
    "basicConstraints=critical,CA:FALSE",
    undefined,
    "/",
  );
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("endorsement key chain", () => {
  /**
   * checkEkChain() with the test's maker CAs as the trusted ones.
   * Called by: the "endorsement key chain" tests.
   */
  const check = (chain: Buffer[]) => {
    process.env.DEVICE_EK_CA_DIR = trusted;
    return checkEkChain(chain);
  };

  // Node and openssl must be shown the very same certificate.
  it("refuses anything but canonical DER", async () => {
    for (const odd of [
      Buffer.concat([der("ek"), Buffer.from("extra")]),
      readFileSync(path("ek.crt")),
    ]) {
      const res = await check([odd]);
      expect(res).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/could not be read/),
      });
    }
  });

  it("accepts a certificate from a trusted maker and names it", async () => {
    const result = await check([der("ek")]);
    expect(result).toMatchObject({ ok: true, maker: "Test TPM CA" });
    if (!result.ok) return;
    expect(
      result.publicKey.equals(
        new X509Certificate(readFileSync(path("ek.crt"))).publicKey,
      ),
    ).toBe(true);
    expect(result.ekHash).toMatch(/^[0-9a-f]{64}$/);
  });

  for (const [what, name, reason] of [
    [
      "from a maker nobody configured",
      "stranger",
      /not issued by a trusted TPM maker/,
    ],
    ["for an elliptic-curve key", "ec", /RSA-2048/],
    ["that is itself a CA", "subca", /is a CA/],
    [
      "the maker issued for something else",
      "tls",
      /not an endorsement key certificate/,
    ],
    [
      "that does not say it is for an endorsement key",
      "plain",
      /not an endorsement key certificate/,
    ],
  ] as const) {
    it(`refuses one ${what}`, async () => {
      const result = await check([der(name)]);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toMatch(reason);
    });
  }

  it("does not trust an intermediate or root the device sent itself", async () => {
    expect((await check([der("stranger"), der("notrust-root")])).ok).toBe(
      false,
    );
  });

  it("refuses garbage and an empty chain", async () => {
    for (const chain of [[], [Buffer.from("nonsense")]])
      expect((await check(chain)).ok).toBe(false);
  });

  it("says so when no maker certificates are configured", async () => {
    delete process.env.DEVICE_EK_CA_DIR;
    const result = await checkEkChain([der("ek")]);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.reason).toMatch(/no TPM maker certificates/);
  });
});
