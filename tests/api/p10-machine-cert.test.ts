/**
 * @module tests/api/p10-machine-cert.test
 * site/verify/test-plan.md P10-20 to P10-26: a machine with a valid company machine
 * certificate is enrolled at once, and has to show one again every
 * DEVICE_REVERIFY_DAYS (90). pki/test-machine-ca.sh makes a throwaway company CA
 * whose certificate and CRL the server reads from DEVICE_ENROLL_CA_DIR.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { generateKeyPairSync, createPrivateKey } from "node:crypto";
import { readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  decodeToken,
  deviceSigned,
  enrollRequest,
  http,
  PKI_OUT,
} from "../lib/drm.mjs";
import { createContent, expectStatus, license, machinePki, psql } from "./util";

/** Makes this run's machine names unique. */
const stamp = Date.now();
/** What the server reads (DEVICE_ENROLL_CA_DIR): the company CA's certificate and CRL. */
const caDir = join(PKI_OUT, "enroll-ca");
/** The company CA's keys and the machines' certificates; the server never reads it. */
const testDir = join(PKI_OUT, "enroll-test");

/**
 * A new machine's key pairs: ML-DSA-87, and P-256 as its TPM would hold.
 * Called by: enrollWith(), P10-23, P10-24, P10-26, P10-27 and other tests here.
 */
const keys = () => ({
  mlDsa: generateKeyPairSync("ml-dsa-87"),
  tpm: generateKeyPairSync("ec", { namedCurve: "P-256" }),
});
/**
 * A certificate from the test CA, ready for enrollRequest.
 * Called by: enrollWith(), P10-23, P10-24, P10-25, P10-26 and other tests here.
 *
 * @param name - the DNS name it was issued for.
 */
function machine(name: string) {
  return {
    chainPem: [readFileSync(join(testDir, `${name}.crt`), "utf8")],
    key: createPrivateKey(readFileSync(join(testDir, `${name}.key`))),
  };
}
/**
 * This run's DNS name for a machine.
 * Called by: enrollWith(), P10-26, P10-28, P10-29 and the "P10-22 queued with a reason" tests.
 */
const dns = (label: string) => `${label}-${stamp}.corp.test`;
/**
 * The devices that have proven this machine identity, oldest first: one psql line each.
 * Called by: P10-20, P10-23, P10-24 and P10-29.
 *
 * @param cols - the columns wanted.
 */
const deviceRow = (
  identity: string,
  cols = "id, status, method, machine_identity",
) =>
  psql(
    `select ${cols} from devices where machine_identity = '${identity}' order by enrolled_at`,
  );

describe("P10 machine certificates", () => {
  beforeAll(() => {
    machinePki("init");
  }, 120_000);
  afterAll(() => {
    psql(`delete from device_enrollments where name like 'p10m-%'`);
    psql(
      `delete from revocations where target_type = 'device' and target_id in (select id from devices where name like 'p10m-%')`,
    );
    psql(
      `delete from revocations where target_type = 'license' and target_id in (select id from licenses where attested_device_id in (select id from devices where name like 'p10m-%'))`,
    );
    psql(
      `delete from licenses where attested_device_id in (select id from devices where name like 'p10m-%')`,
    );
    psql(`delete from devices where name like 'p10m-%'`);
    rmSync(caDir, { recursive: true, force: true });
    rmSync(testDir, { recursive: true, force: true });
  });

  /**
   * Issues a certificate and enrolls a new machine with it.
   * Called by: P10-20, P10-21, P10-23, P10-24, P10-25 and other tests here.
   *
   * @param label - names the device and the machine.
   * @param flags - test-machine-ca.sh's, for a certificate with a fault.
   * @param opts - more fields for enrollRequest().
   * @returns the response, the machine's keys and its DNS name.
   */
  async function enrollWith(
    label: string,
    flags: string[] = [],
    opts: Record<string, unknown> = {},
  ) {
    const name = dns(label);
    machinePki("issue", name, ...flags);
    const k = keys();
    const res = await enrollRequest({
      ...k,
      name: `p10m-${label}`,
      machine: machine(name),
      ...opts,
    });
    return { res, k, name };
  }

  it("P10-20 a good certificate enrolls at once", async () => {
    const { res, name } = await enrollWith("good");
    expectStatus(res, 200);
    expect((res.data as any).status).toBe("enrolled");
    const [id, status, method, identity] = deviceRow(name).split("|");
    expect([status, method, identity]).toEqual([
      "active",
      "machine_cert",
      name,
    ]);
    expect((res.data as any).deviceId).toBe(id);
    expect(
      psql(
        `select detail->>'method' from audit_log where event_type = 'device.enrolled' order by id desc limit 1`,
      ),
    ).toBe("machine_cert");
  });

  it("P10-21 RSA works too", async () => {
    const { res } = await enrollWith("rsa", ["--rsa"]);
    expectStatus(res, 200);
    expect((res.data as any).status).toBe("enrolled");
  });

  describe("P10-22 queued with a reason", () => {
    const cases: [string, string[], RegExp][] = [
      ["other-ca", ["--other-ca"], /issuer/],
      ["no-san", ["--no-san"], /DNS name/],
      ["server-auth", ["--server-auth"], /purpose/],
      ["expired", ["--expired"], /expired/],
    ];
    for (const [label, flags, reason] of cases) {
      it(label, async () => {
        const { res } = await enrollWith(label, flags);
        expectStatus(res, 200);
        expect((res.data as any).status).toBe("pending");
        expect((res.data as any).reason).toMatch(/machine certificate: /);
        expect((res.data as any).reason).toMatch(reason);
      });
    }
    it("revoked", async () => {
      const name = dns("revoked");
      machinePki("issue", name);
      machinePki("revoke", name);
      const res = await enrollRequest({
        ...keys(),
        name: "p10m-revoked",
        machine: machine(name),
      });
      expect((res.data as any).status).toBe("pending");
      expect((res.data as any).reason).toMatch(/revoked/);
    });
    it("CRL expired", async () => {
      const name = dns("crl-expired");
      machinePki("issue", name);
      machinePki("crl", "--expired");
      try {
        const res = await enrollRequest({
          ...keys(),
          name: "p10m-crl-expired",
          machine: machine(name),
        });
        expect((res.data as any).status).toBe("pending");
        expect((res.data as any).reason).toMatch(/CRL has expired/);
      } finally {
        machinePki("crl");
      }
    });
    it("no company CA configured", async () => {
      const name = dns("no-ca");
      machinePki("issue", name);
      renameSync(
        join(caDir, "company-ca.crt"),
        join(caDir, "company-ca.crt.off"),
      );
      try {
        const res = await enrollRequest({
          ...keys(),
          name: "p10m-no-ca",
          machine: machine(name),
        });
        expect((res.data as any).status).toBe("pending");
        expect((res.data as any).reason).toMatch(/no company CA/);
      } finally {
        renameSync(
          join(caDir, "company-ca.crt.off"),
          join(caDir, "company-ca.crt"),
        );
      }
    });
  });

  it("P10-23 a signature that doesn't verify is 401 and changes nothing", async () => {
    const first = await enrollWith("sig");
    expect((first.res.data as any).status).toBe("enrolled");
    const res = await enrollRequest({
      ...keys(),
      name: "p10m-sig-2",
      machine: machine(first.name),
      badMachineSignature: true,
    });
    expectStatus(res, 401, "machine certificate signature");
    expect(deviceRow(first.name, "status")).toBe("active");
  });

  it("P10-24 re-imaging retires the old device", async () => {
    const first = await enrollWith("reimage");
    expect((first.res.data as any).status).toBe("enrolled");
    const second = await enrollRequest({
      ...keys(),
      name: "p10m-reimage-2",
      machine: machine(first.name),
    });
    expect((second.data as any).status).toBe("enrolled");
    expect(deviceRow(first.name, "status").split("\n")).toEqual([
      "revoked",
      "active",
    ]);
    const oldId = (first.res.data as any).deviceId;
    expect(
      psql(
        `select count(*) from revocations where target_type = 'device' and target_id = '${oldId}'`,
      ),
    ).toBe("1");
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.retired' and detail->>'deviceId' = '${oldId}'`,
      ),
    ).toBe("1");
  });

  it("P10-25 a device has to prove its machine certificate again after 90 days", async () => {
    const { res, k, name } = await enrollWith("reverify");
    const deviceId = (res.data as any).deviceId as string;
    /** Attests as the machine; returns the response unchecked. */
    const attest = async () =>
      http(
        "none",
        "POST",
        "/api/attest",
        await deviceSigned(deviceId, k.mlDsa.privateKey, "", k.tpm.privateKey),
      );
    expectStatus(await attest(), 200);
    psql(
      `update devices set verified_at = now() - interval '91 days' where id = '${deviceId}'`,
    );
    expectStatus(await attest(), 401, "machine certificate");
    const again = await enrollRequest({
      ...k,
      name: "p10m-reverify",
      machine: machine(name),
    });
    expect((again.data as any).status).toBe("enrolled");
    expect((again.data as any).deviceId).toBe(deviceId);
    const att = await attest();
    expectStatus(att, 200);
    expect(
      decodeToken((att.data as any).attestationToken).payload.deviceId,
    ).toBe(deviceId);
  });

  it("P10-27 re-imaging revokes the old device's licenses", async () => {
    const first = await enrollWith("reimage-lic");
    const oldId = (first.res.data as any).deviceId as string;
    const att = await http(
      "none",
      "POST",
      "/api/attest",
      await deviceSigned(
        oldId,
        first.k.mlDsa.privateKey,
        "",
        first.k.tpm.privateKey,
      ),
    );
    const item = await createContent("alice", "text-e-only.json");
    const lic = await license(
      "alice",
      item.id,
      "E",
      (att.data as any).attestationToken,
    );
    expectStatus(lic, 200);
    const licenseId = (lic.data as any).licenseId;
    expect(
      psql(`select revoked_at is null from licenses where id = '${licenseId}'`),
    ).toBe("t");
    const second = await enrollRequest({
      ...keys(),
      name: "p10m-reimage-lic-2",
      machine: machine(first.name),
    });
    expect((second.data as any).status).toBe("enrolled");
    expect(
      psql(
        `select revoked_at is not null from licenses where id = '${licenseId}'`,
      ),
    ).toBe("t");
  });

  it("P10-28 a known device is told whether its certificate was accepted", async () => {
    const { k, name } = await enrollWith("verified-flag");
    const ok = await enrollRequest({
      ...k,
      name: "p10m-verified-flag",
      machine: machine(name),
    });
    expect(ok.data).toMatchObject({ status: "enrolled", verified: true });
    const other = dns("verified-flag-renamed");
    machinePki("issue", other);
    const renamed = await enrollRequest({
      ...k,
      name: "p10m-verified-flag",
      machine: machine(other),
    });
    expect(renamed.data).toMatchObject({ status: "enrolled", verified: false });
    const none = await enrollRequest({ ...k, name: "p10m-verified-flag" });
    expect(none.data).toMatchObject({ status: "enrolled", verified: false });
  });

  it("P10-29 the same key enrolling twice at once keeps its device", async () => {
    const name = dns("twice");
    machinePki("issue", name);
    const k = keys();
    const [a, b] = await Promise.all([
      enrollRequest({ ...k, name: "p10m-twice", machine: machine(name) }),
      enrollRequest({ ...k, name: "p10m-twice", machine: machine(name) }),
    ]);
    expect([(a.data as any).status, (b.data as any).status]).toEqual([
      "enrolled",
      "enrolled",
    ]);
    expect((a.data as any).deviceId).toBe((b.data as any).deviceId);
    expect(deviceRow(name, "status")).toBe("active");
  });

  it("P10-26 a queued machine that later presents a certificate enrolls", async () => {
    const k = keys();
    const queued = await enrollRequest({ ...k, name: "p10m-later" });
    expect((queued.data as any).status).toBe("pending");
    const name = dns("later");
    machinePki("issue", name);
    const res = await enrollRequest({
      ...k,
      name: "p10m-later",
      machine: machine(name),
    });
    expect((res.data as any).status).toBe("enrolled");
    expect(
      psql(`select status from device_enrollments where name = 'p10m-later'`),
    ).toBe("approved");
  });
});
