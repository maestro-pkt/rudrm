/**
 * @module tests/api/p10-enroll.test
 * site/verify/test-plan.md P10-10 to P10-15: a new machine asks to be enrolled
 * (POST /api/enroll). With no verified TPM or machine certificate it waits in the approval queue.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { enrollRequest, http, retryRateLimit } from "../lib/drm.mjs";
import { expectStatus, psql } from "./util";

/** Makes this run's device names unique. */
const stamp = Date.now();
/**
 * A new machine's key pairs: ML-DSA-87, and P-256 as its TPM would hold.
 * Called by: P10-10, P10-11, P10-12, P10-13, P10-14 and other tests here.
 */
const keys = () => ({
  mlDsa: generateKeyPairSync("ml-dsa-87"),
  tpm: generateKeyPairSync("ec", { namedCurve: "P-256" }),
});
/**
 * The machine's key_fingerprint, computed by Postgres from the ML-DSA public key.
 * Called by: P10-10, P10-11, P10-12, P10-13, P10-14 and P10-16.
 */
const fingerprint = (k: ReturnType<typeof keys>) =>
  psql(
    `select upper(encode(sha256(decode('${k.mlDsa.publicKey.export({ type: "spki", format: "der" }).toString("base64")}','base64')),'hex'))`,
  );

afterAll(() => {
  psql("delete from device_enrollments where name like 'p10-%'");
});

describe("P10 enrollment queue", () => {
  it("P10-10 an unknown machine is queued with a code", async () => {
    const k = keys();
    const res = await enrollRequest({ ...k, name: `p10-a-${stamp}` });
    expectStatus(res, 200);
    const data = res.data as any;
    expect(data.status).toBe("pending");
    expect(data.code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(data.reason).toBe("the TPM could not be verified");
    expect(
      psql(
        `select count(*) from device_enrollments where key_fingerprint = '${fingerprint(k)}'`,
      ),
    ).toBe("1");
    expect(
      psql(
        `select count(*) from devices where key_fingerprint = '${fingerprint(k)}'`,
      ),
    ).toBe("0");
  });

  it("P10-11 asking again keeps one request", async () => {
    const k = keys();
    const first = await enrollRequest({ ...k, name: `p10-b-${stamp}` });
    const second = await enrollRequest({ ...k, name: `p10-b-${stamp}` });
    expect((second.data as any).code).toBe((first.data as any).code);
    expect(
      psql(
        `select count(*) from device_enrollments where key_fingerprint = '${fingerprint(k)}'`,
      ),
    ).toBe("1");
  });

  it("P10-16 asking again answers with this request's reason, not the first one's", async () => {
    const k = keys();
    const name = `p10-f-${stamp}`;
    await enrollRequest({ ...k, name });
    psql(
      `update device_enrollments set reason = 'an older reason' where key_fingerprint = '${fingerprint(k)}'`,
    );
    expect(((await enrollRequest({ ...k, name })).data as any).reason).toBe(
      "the TPM could not be verified",
    );
  });

  it("P10-17 a PC without a TPM 2.0 waits, says so, and works once approved", async () => {
    const mlDsa = keys().mlDsa;
    for (const [noTpm, why] of [
      ["none", /no TPM 2\.0/],
      ["1.2", /only a TPM 1\.2/],
    ] as const) {
      const k = {
        mlDsa: noTpm === "none" ? mlDsa : keys().mlDsa,
        tpm: null,
        noTpm,
      };
      const res = await enrollRequest({
        ...k,
        name: `p10-notpm-${noTpm}-${stamp}`,
      });
      expectStatus(res, 200);
      expect(res.data).toMatchObject({
        status: "pending",
        reason: expect.stringMatching(why),
      });
    }
    // Leaving the TPM key out without saying so is refused.
    expectStatus(
      await enrollRequest({
        mlDsa: keys().mlDsa,
        tpm: null,
        name: `p10-notpm-x-${stamp}`,
      }),
      400,
      "noTpm",
    );

    const k = {
      mlDsa,
      tpm: null,
      noTpm: "none",
      name: `p10-notpm-none-${stamp}`,
    };
    const row = (
      (await http("alice", "GET", "/api/admin/devices")).data as any
    ).pending.find((p: any) => p.name === k.name);
    expect(row).toMatchObject({ keyStorage: "software" });
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${row.id}/approve`,
        {},
      ),
      200,
    );
    const admitted = (await enrollRequest(k)).data as any;
    expect(admitted.status).toBe("enrolled");
    // Exempt, so DEVICE_REQUIRE_TPM=1 lets it through (P13-18), and the exemption is audited.
    expect(
      psql(`select hardware from devices where id = '${admitted.deviceId}'`),
    ).toBe("exempt");
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.hardware_exempted' and detail->>'deviceId' = '${admitted.deviceId}'`,
      ),
    ).toBe("1");
  });

  it("P10-18 the PC's own account of its TPM is shown on one line, and cut short", async () => {
    const reason = (
      (
        await enrollRequest({
          ...keys(),
          name: `p10-says-${stamp}`,
          attestationError: `no EK\n\u202ecertificate ${"x".repeat(999)}`,
        })
      ).data as any
    ).reason;
    expect(reason).toMatch(
      /^the TPM could not be verified \(the PC says: no EK certificate x+\)$/,
    );
    expect(reason.length).toBeLessThan(360);
  });

  it("P10-12 both signatures and the digest are required", async () => {
    const k = keys();
    expectStatus(
      await enrollRequest({
        ...k,
        name: `p10-c-${stamp}`,
        omitTpmSignature: true,
      }),
      401,
    );
    expectStatus(
      await enrollRequest({
        ...k,
        name: `p10-c-${stamp}`,
        purpose: "enroll\nsomething-else",
      }),
      401,
    );
    expectStatus(
      await enrollRequest({
        mlDsa: k.mlDsa,
        tpm: generateKeyPairSync("ec", { namedCurve: "P-384" }),
        name: `p10-c-${stamp}`,
      }),
      400,
      "TPM",
    );
    expectStatus(await enrollRequest({ ...k, name: "bad name!" }), 400, "name");
    expect(
      psql(
        `select count(*) from device_enrollments where key_fingerprint = '${fingerprint(k)}'`,
      ),
    ).toBe("0");

    // a nonce works once
    const spki = k.mlDsa.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64");
    const { nonce } = (
      await retryRateLimit(() =>
        http("none", "POST", "/api/enroll/nonce", { mlDsaSpki: spki }),
      )
    ).data as any;
    const body = {
      mlDsaSpki: spki,
      tpmSpki: k.tpm.publicKey
        .export({ type: "spki", format: "der" })
        .toString("base64"),
      name: `p10-c-${stamp}`,
      nonce,
      signature: "AA==",
      tpmSignature: "AA==",
    };
    const send = () =>
      retryRateLimit(() => http("none", "POST", "/api/enroll", body));
    await send();
    expectStatus(await send(), 401, "nonce");
  });

  it("P10-13 a rejected key stays rejected", async () => {
    const k = keys();
    await enrollRequest({ ...k, name: `p10-d-${stamp}` });
    psql(
      `update device_enrollments set status = 'rejected' where key_fingerprint = '${fingerprint(k)}'`,
    );
    const res = await enrollRequest({ ...k, name: `p10-d-${stamp}` });
    expectStatus(res, 200);
    expect((res.data as any).status).toBe("rejected");
  });

  it("P10-14 requests expire after 30 days", async () => {
    const k = keys();
    await enrollRequest({ ...k, name: `p10-e-${stamp}` });
    const before = psql(
      `select id from device_enrollments where key_fingerprint = '${fingerprint(k)}'`,
    );
    psql(
      `update device_enrollments set created_at = now() - interval '31 days' where key_fingerprint = '${fingerprint(k)}'`,
    );
    const res = await enrollRequest({ ...k, name: `p10-e-${stamp}` });
    expect((res.data as any).status).toBe("pending");
    const after = psql(
      `select id from device_enrollments where key_fingerprint = '${fingerprint(k)}'`,
    );
    expect(after).not.toBe(before);
  });

  it("P10-15 the queue is capped", async () => {
    const pending = Number(
      psql("select count(*) from device_enrollments where status = 'pending'"),
    );
    psql(
      `insert into device_enrollments (name, mldsa_spki_der, tpm_spki_der, key_fingerprint)
       select 'p10-cap', 'x', 'x', 'CAP' || g from generate_series(1, ${Math.max(0, 1000 - pending)}) g`,
    );
    try {
      expectStatus(
        await enrollRequest({ ...keys(), name: `p10-f-${stamp}` }),
        429,
      );
    } finally {
      psql("delete from device_enrollments where name = 'p10-cap'");
    }
  });
});
