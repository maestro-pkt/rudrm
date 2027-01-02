/**
 * @module tests/unit/license-signer.test
 * How server/utils/license-signer.ts picks its key, and what it refuses before a key server is
 * asked. Signing itself needs the PKI's ML-DSA key: tests/api/p9-kms.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../server/server/db/index.ts", () => ({ db: {} }));
const signer = await import("../../server/server/utils/license-signer.ts");

afterEach(() => vi.unstubAllEnvs());

describe("license signer", () => {
  it("follows LICENSE_SIGNER, else the KMS provider", () => {
    vi.stubEnv("KMS_PROVIDER", "openbao");
    vi.stubEnv("LICENSE_SIGNER", "");
    expect(signer.licenseSignerProvider()).toBe("openbao");
    vi.stubEnv("LICENSE_SIGNER", "kmip");
    expect(signer.licenseSignerProvider()).toBe("kmip");
    vi.stubEnv("LICENSE_SIGNER", "other");
    expect(() => signer.licenseSignerProvider()).toThrow(/LICENSE_SIGNER/);
  });

  it.each([
    ["kmip", /KMIP_LICENSE_CERT/],
    ["openbao", /OPENBAO_LICENSE_CERT/],
  ])("needs a certificate for a key in %s", (provider, message) => {
    vi.stubEnv("LICENSE_SIGNER", provider);
    for (const name of [
      "LICENSE_SIGNING_CERT",
      "KMIP_LICENSE_CERT",
      "OPENBAO_LICENSE_CERT",
    ])
      vi.stubEnv(name, "");
    expect(() => signer.licenseSigningCertPem()).toThrow(message);
  });
});
