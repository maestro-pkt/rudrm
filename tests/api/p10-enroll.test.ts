// site/verify/test-plan.md P10-10 to P10-15: a new machine asks to be enrolled
// (POST /api/enroll). With no machine certificate it waits in the approval queue.
import { generateKeyPairSync } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { enrollRequest, http } from "../lib/drm.mjs";
import { expectStatus, psql } from "./util";

const stamp = Date.now();
const keys = () => ({
  mlDsa: generateKeyPairSync("ml-dsa-65"),
  tpm: generateKeyPairSync("ec", { namedCurve: "P-256" }),
});
const fingerprint = (k: ReturnType<typeof keys>) =>
  psql(`select upper(encode(sha256(decode('${k.mlDsa.publicKey.export({ type: "spki", format: "der" }).toString("base64")}','base64')),'hex'))`);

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
    expect(data.reason).toBe("no machine certificate");
    expect(psql(`select count(*) from device_enrollments where key_fingerprint = '${fingerprint(k)}'`)).toBe("1");
    expect(psql(`select count(*) from devices where key_fingerprint = '${fingerprint(k)}'`)).toBe("0");
  });

  it("P10-11 asking again keeps one request", async () => {
    const k = keys();
    const first = await enrollRequest({ ...k, name: `p10-b-${stamp}` });
    const second = await enrollRequest({ ...k, name: `p10-b-${stamp}` });
    expect((second.data as any).code).toBe((first.data as any).code);
    expect(psql(`select count(*) from device_enrollments where key_fingerprint = '${fingerprint(k)}'`)).toBe("1");
  });

  it("P10-16 asking again answers with this request's reason, not the first one's", async () => {
    const k = keys();
    const name = `p10-f-${stamp}`;
    await enrollRequest({ ...k, name });
    psql(`update device_enrollments set reason = 'an older reason' where key_fingerprint = '${fingerprint(k)}'`);
    expect(((await enrollRequest({ ...k, name })).data as any).reason).toBe("no machine certificate");
  });

  it("P10-12 both signatures and the digest are required", async () => {
    const k = keys();
    expectStatus(await enrollRequest({ ...k, name: `p10-c-${stamp}`, omitTpmSignature: true }), 401);
    expectStatus(await enrollRequest({ ...k, name: `p10-c-${stamp}`, purpose: "enroll\nsomething-else" }), 401);
    expectStatus(
      await enrollRequest({ mlDsa: k.mlDsa, tpm: generateKeyPairSync("ec", { namedCurve: "P-384" }), name: `p10-c-${stamp}` }),
      400, "TPM",
    );
    expectStatus(await enrollRequest({ ...k, name: "bad name!" }), 400, "name");
    expect(psql(`select count(*) from device_enrollments where key_fingerprint = '${fingerprint(k)}'`)).toBe("0");

    // a nonce works once
    const spki = k.mlDsa.publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const { nonce } = (await http("none", "POST", "/api/enroll/nonce", { mlDsaSpki: spki })).data as any;
    const body = { mlDsaSpki: spki, tpmSpki: k.tpm.publicKey.export({ type: "spki", format: "der" }).toString("base64"), name: `p10-c-${stamp}`, nonce, signature: "AA==", tpmSignature: "AA==" };
    await http("none", "POST", "/api/enroll", body);
    expectStatus(await http("none", "POST", "/api/enroll", body), 401, "nonce");
  });

  it("P10-13 a rejected key stays rejected", async () => {
    const k = keys();
    await enrollRequest({ ...k, name: `p10-d-${stamp}` });
    psql(`update device_enrollments set status = 'rejected' where key_fingerprint = '${fingerprint(k)}'`);
    const res = await enrollRequest({ ...k, name: `p10-d-${stamp}` });
    expectStatus(res, 200);
    expect((res.data as any).status).toBe("rejected");
  });

  it("P10-14 requests expire after 30 days", async () => {
    const k = keys();
    await enrollRequest({ ...k, name: `p10-e-${stamp}` });
    const before = psql(`select id from device_enrollments where key_fingerprint = '${fingerprint(k)}'`);
    psql(`update device_enrollments set created_at = now() - interval '31 days' where key_fingerprint = '${fingerprint(k)}'`);
    const res = await enrollRequest({ ...k, name: `p10-e-${stamp}` });
    expect((res.data as any).status).toBe("pending");
    const after = psql(`select id from device_enrollments where key_fingerprint = '${fingerprint(k)}'`);
    expect(after).not.toBe(before);
  });

  it("P10-15 the queue is capped", async () => {
    const pending = Number(psql("select count(*) from device_enrollments where status = 'pending'"));
    psql(
      `insert into device_enrollments (name, mldsa_spki_der, tpm_spki_der, key_fingerprint)
       select 'p10-cap', 'x', 'x', 'CAP' || g from generate_series(1, ${Math.max(0, 1000 - pending)}) g`,
    );
    try {
      expectStatus(await enrollRequest({ ...keys(), name: `p10-f-${stamp}` }), 429);
    } finally {
      psql("delete from device_enrollments where name = 'p10-cap'");
    }
  });
});
