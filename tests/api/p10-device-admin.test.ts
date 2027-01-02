/**
 * @module tests/api/p10-device-admin.test
 * site/verify/test-plan.md P10-30 to P10-34: the console queue. An administrator
 * approves or rejects waiting machines and retires enrolled ones.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { deviceSigned, enrollRequest, http, emails } from "../lib/drm.mjs";
import { createContent, expectStatus, license, psql } from "./util";

/** Makes this run's device names unique; an earlier run's rows may still be there. */
const stamp = Date.now();
/** Names queue() gave out, for the cleanup. */
const made: string[] = [];

/**
 * A new machine's key pairs: ML-DSA-87, and P-256 as its TPM would hold.
 * Called by: queue().
 */
const keys = () => ({
  mlDsa: generateKeyPairSync("ml-dsa-87"),
  tpm: generateKeyPairSync("ec", { namedCurve: "P-256" }),
});
/** What keys() returns. */
type Keys = ReturnType<typeof keys>;

/**
 * Sends an enrollment request that has to wait for approval (nothing vouches for the machine).
 * Called by: P10-30, P10-31, P10-32, P10-33 and P10-34.
 *
 * @param label - goes into the device's name.
 * @param k - the machine's keys.
 * @returns the keys, the device name and the request's id in device_enrollments.
 */
async function queue(label: string, k: Keys = keys()) {
  const name = `p10a-${label}-${stamp}`;
  made.push(name);
  const res = await enrollRequest({ ...k, name });
  expectStatus(res, 200);
  expect((res.data as any).status).toBe("pending");
  const id = psql(`select id from device_enrollments where name = '${name}'`);
  return { k, name, id };
}
/**
 * Request fields signed by an enrolled machine with both of its keys.
 * Called by: P10-31 and P10-34.
 *
 * @param purpose - what is signed for; empty means attestation.
 */
const sign = (k: Keys, deviceId: string, purpose = "") =>
  deviceSigned(deviceId, k.mlDsa.privateKey, purpose, k.tpm.privateKey);

describe("P10 approving and retiring devices", () => {
  afterAll(() => {
    // Rows that refer to a device go, or let go of it, before the device itself.
    for (const name of made) {
      psql(
        `delete from revocations where target_type = 'device' and target_id in (select id from devices where name = '${name}')`,
      );
      psql(
        `update device_enrollments set device_id = null where name = '${name}'`,
      );
      psql(
        `update licenses set attested_device_id = null where attested_device_id in (select id from devices where name = '${name}')`,
      );
      psql(
        `update clip_grants set redeemed_by_device_id = null where redeemed_by_device_id in (select id from devices where name = '${name}')`,
      );
      psql(`delete from device_enrollments where name = '${name}'`);
      psql(`delete from devices where name = '${name}'`);
    }
  });

  it("P10-30 only an administrator", async () => {
    const q = await queue("auth");
    const dev = "00000000-0000-0000-0000-000000000000";
    for (const [method, path] of [
      ["GET", "/api/admin/devices"],
      ["POST", `/api/admin/device-enrollments/${q.id}/approve`],
      ["POST", `/api/admin/device-enrollments/${q.id}/reject`],
      ["POST", `/api/admin/devices/${dev}/retire`],
    ] as const) {
      expectStatus(
        await http("bob", method, path, method === "POST" ? {} : undefined),
        403,
      );
    }
    expect(
      psql(`select status from device_enrollments where id = '${q.id}'`),
    ).toBe("pending");
  });

  it("P10-36 administrators are told how many machines wait", async () => {
    const path = "/api/admin/device-enrollments/pending-count";
    const count = async () =>
      ((await http("alice", "GET", path)).data as any).pending as number;
    const pushes = () =>
      Number(
        psql(`select count(*) from drm_events where notice->'event'->>'type' = 'device-queue'
      and notice->>'userId' = (select id::text from users where email = '${emails.alice()}') and created_at > now() - interval '5 seconds'`),
      );
    expectStatus(await http("bob", "GET", path), 403);
    const before = await count();
    const q = await queue("badge");
    expect(await count()).toBe(before + 1);
    await expect.poll(pushes).toBeGreaterThan(0);
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${q.id}/reject`,
        {},
      ),
      200,
    );
    expect(await count()).toBe(before);
  });

  it("P10-31 approving admits the machine", async () => {
    const q = await queue("approve");
    const list = await http("alice", "GET", "/api/admin/devices");
    expectStatus(list, 200);
    const row = (list.data as any).pending.find((p: any) => p.id === q.id);
    expect(row).toMatchObject({
      name: q.name,
      reason: "the TPM could not be verified",
    });
    expect(row.code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(row.fingerprint).toMatch(/^[0-9A-F]{64}$/); // shown beside the code

    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${q.id}/approve`,
        {},
      ),
      200,
    );
    const again = await enrollRequest({ ...q.k, name: q.name });
    expect((again.data as any).status).toBe("enrolled");
    const id = (again.data as any).deviceId;
    expect(
      psql(
        `select method || '|' || status || '|' || (approved_by = (select id from users where email = '${emails.alice()}'))::text from devices where id = '${id}'`,
      ),
    ).toBe("approval|active|true");
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.enrolled' and detail->>'deviceId' = '${id}' and detail->>'method' = 'approval'`,
      ),
    ).toBe("1");
    expectStatus(
      await http("none", "POST", "/api/attest", await sign(q.k, id)),
      200,
    );
    // approved machines appear as devices
    const after = (await http("alice", "GET", "/api/admin/devices"))
      .data as any;
    expect(after.pending.some((p: any) => p.id === q.id)).toBe(false);
    expect(after.devices.find((d: any) => d.id === id)).toMatchObject({
      method: "approval",
      status: "active",
      keyStorage: "tpm",
    });
  });

  it("P10-32 deciding twice is a 409, an unknown request a 404", async () => {
    const q = await queue("twice");
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${q.id}/approve`,
        {},
      ),
      200,
    );
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${q.id}/approve`,
        {},
      ),
      409,
    );
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${q.id}/reject`,
        {},
      ),
      409,
    );
    expectStatus(
      await http(
        "alice",
        "POST",
        "/api/admin/device-enrollments/00000000-0000-0000-0000-000000000000/approve",
        {},
      ),
      404,
    );
  });

  it("P10-33 rejecting keeps the machine out", async () => {
    const q = await queue("reject");
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${q.id}/reject`,
        {},
      ),
      200,
    );
    expect(
      ((await enrollRequest({ ...q.k, name: q.name })).data as any).status,
    ).toBe("rejected");
    expect(psql(`select count(*) from devices where name = '${q.name}'`)).toBe(
      "0",
    );
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.rejected' and detail->>'enrollmentId' = '${q.id}'`,
      ),
    ).toBe("1");
  });

  it("P10-34 retiring ends the device and revokes what it holds", async () => {
    const q = await queue("retire");
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/admin/device-enrollments/${q.id}/approve`,
        {},
      ),
      200,
    );
    const id = ((await enrollRequest({ ...q.k, name: q.name })).data as any)
      .deviceId as string;

    // a Tier E license from this device
    const item = await createContent("alice", "text-e-only.json");
    const att = await http("none", "POST", "/api/attest", await sign(q.k, id));
    const lic = await license(
      "alice",
      item.id,
      "E",
      (att.data as any).attestationToken,
    );
    expectStatus(lic, 200);
    // and a clip license redeemed by it
    const clipItem = await createContent("bob", "text-clip.json");
    const grant = await http("alice", "POST", "/api/clip", {
      contentId: clipItem.id,
      tier: "E",
      targetApp: "word",
      range: { kind: "range", startIndex: 0, endIndex: 1 },
    });
    expectStatus(grant, 200);
    const gid = (grant.data as any).grantId;
    const redeemed = await http("alice", "POST", "/api/clip/redeem", {
      ...(await sign(q.k, id, `clip-redeem\n${gid}`)),
      grantId: gid,
    });
    expectStatus(redeemed, 200);
    const licenseIds = [
      (lic.data as any).licenseId,
      (redeemed.data as any).licenseId,
    ];

    const res = await http(
      "alice",
      "POST",
      `/api/admin/devices/${id}/retire`,
      {},
    );
    expectStatus(res, 200);
    expect((res.data as any).revokedLicenses.sort()).toEqual(
      [...licenseIds].sort(),
    );
    for (const l of licenseIds)
      expect(
        psql(`select revoked_at is not null from licenses where id = '${l}'`),
      ).toBe("t");
    expect(psql(`select status from devices where id = '${id}'`)).toBe(
      "revoked",
    );
    expectStatus(
      await http("none", "POST", "/api/attest", await sign(q.k, id)),
      401,
      "device is not active",
    );
    expect(
      ((await enrollRequest({ ...q.k, name: q.name })).data as any).status,
    ).toBe("rejected");
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'device.retired' and detail->>'deviceId' = '${id}'`,
      ),
    ).toBe("1");
  });
});
