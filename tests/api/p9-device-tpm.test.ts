/**
 * @module tests/api/p9-device-tpm.test
 * site/verify/test-plan.md P9-70 to P9-73: a device enrolled with a TPM key signs
 * everything twice (ML-DSA-87, and ECDSA P-256 as the TPM would), and the
 * server requires both. device-01 is a software device; the test gives it a
 * TPM key for its own duration.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  decodeToken,
  deviceKeyFor,
  deviceSigned,
  http,
  retryRateLimit,
} from "../lib/drm.mjs";
import { createContent, deviceId, expectStatus, psql } from "./util";

/** Stands in for the key in device-01's TPM. */
const tpm = generateKeyPairSync("ec", { namedCurve: "P-256" });
const tpmSpki = tpm.publicKey
  .export({ type: "spki", format: "der" })
  .toString("base64");

describe("P9 TPM-backed device signatures", () => {
  let dev: string;
  /**
   * Gives device-01 a TPM key, or (null) makes it a software device again.
   * Called by: beforeAll, afterAll and P9-73.
   */
  const setTpmKey = (value: string | null) =>
    psql(
      `update devices set tpm_public_key_spki_der = ${value ? `'${value}'` : "null"} where id = '${dev}'`,
    );
  /**
   * Attests as device-01. Retries a 429: every certificate-less test shares one rate-limit bucket,
   * so a long suite run can fill it.
   * Called by: P9-70, P9-71, P9-72 and P9-73.
   *
   * @param tpmKey - also signs with this key.
   */
  const attest = async (tpmKey?: typeof tpm.privateKey, purpose = "") =>
    retryRateLimit(async () =>
      http(
        "none",
        "POST",
        "/api/attest",
        await deviceSigned(dev, deviceKeyFor(), purpose, tpmKey),
      ),
    );
  /**
   * Attests with a right ML-DSA signature and a TPM signature over `tpmPurpose`.
   * Called by: P9-72.
   */
  const attestPlainPurpose = async (tpmPurpose: string) => {
    return retryRateLimit(async () =>
      http(
        "none",
        "POST",
        "/api/attest",
        await deviceSigned(dev, deviceKeyFor(), "", tpm.privateKey, tpmPurpose),
      ),
    );
  };

  beforeAll(async () => {
    dev = await deviceId();
    setTpmKey(tpmSpki);
  });
  afterAll(() => {
    setTpmKey(null);
  });

  it("P9-70 both signatures attest, and the token says the key is in a TPM", async () => {
    const res = await attest(tpm.privateKey);
    expectStatus(res, 200);
    expect(
      decodeToken((res.data as any).attestationToken).payload.keyStorage,
    ).toBe("tpm");
    const detail = psql(
      `select detail->>'keyStorage' from audit_log where event_type = 'device.attested' order by id desc limit 1`,
    );
    expect(detail).toBe("tpm");
  });

  it("P9-71 the ML-DSA signature alone is refused", async () => {
    expectStatus(await attest(), 401, "TPM signature required");
  });

  it("P9-72 a TPM signature over something else, or from another key, is refused", async () => {
    expectStatus(
      await attestPlainPurpose("clip-redeem\nx"),
      401,
      "TPM signature does not verify",
    );
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    expectStatus(await attest(other), 401, "TPM signature does not verify");
    const fields = await deviceSigned(dev, deviceKeyFor(), "");
    expectStatus(
      await http("none", "POST", "/api/attest", { ...fields, tpmSignature: 7 }),
      401,
      "TPM signature",
    );
  });

  it("P9-72 the clip routes require it too", async () => {
    const clip = await createContent("bob", "text-clip.json");
    const grant = await http("alice", "POST", "/api/clip", {
      contentId: clip.id,
      tier: "E",
      targetApp: "word",
    });
    expectStatus(grant, 200);
    const { grantId } = grant.data as { grantId: string };
    /** Redeems the grant, with or without the TPM's signature. */
    const redeem = async (tpmKey?: typeof tpm.privateKey) => {
      const fields = await deviceSigned(
        dev,
        deviceKeyFor(),
        `clip-redeem\n${grantId}`,
        tpmKey,
      );
      return http("alice", "POST", "/api/clip/redeem", { ...fields, grantId });
    };
    expectStatus(await redeem(), 401, "TPM signature required");
    expectStatus(await redeem(tpm.privateKey), 200);
  });

  it("P9-73 a device without a TPM key still attests, as software", async () => {
    setTpmKey(null);
    const res = await attest();
    expectStatus(res, 200);
    expect(
      decodeToken((res.data as any).attestationToken).payload.keyStorage,
    ).toBe("software");
  });
});
