// site/verify/test-plan.md P10-30 to P10-34: the console queue. An administrator
// approves or rejects waiting machines and retires enrolled ones.
import { generateKeyPairSync } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { deviceSigned, enrollRequest, http, emails} from "../lib/drm.mjs";
import { createContent, expectStatus, license, psql } from "./util";

const stamp = Date.now();
const made: string[] = [];

const keys = () => ({
  mlDsa: generateKeyPairSync("ml-dsa-65"),
  tpm: generateKeyPairSync("ec", { namedCurve: "P-256" }),
});
type Keys = ReturnType<typeof keys>;

async function queue(label: string, k: Keys = keys()) {
  const name = `p10a-${label}-${stamp}`;
  made.push(name);
  const res = await enrollRequest({ ...k, name });
  expectStatus(res, 200);
  expect((res.data as any).status).toBe("pending");
  const id = psql(`select id from device_enrollments where name = '${name}'`);
  return { k, name, id };
}
const sign = (k: Keys, deviceId: string, purpose = "") => deviceSigned(deviceId, k.mlDsa.privateKey, purpose, k.tpm.privateKey);

describe("P10 approving and retiring devices", () => {
  afterAll(() => {
    for (const name of made) {
      psql(`delete from revocations where target_type = 'device' and target_id in (select id from devices where name = '${name}')`);
      psql(`update device_enrollments set device_id = null where name = '${name}'`);
      psql(`update licenses set attested_device_id = null where attested_device_id in (select id from devices where name = '${name}')`);
      psql(`update clip_grants set redeemed_by_device_id = null where redeemed_by_device_id in (select id from devices where name = '${name}')`);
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
      expectStatus(await http("bob", method, path, method === "POST" ? {} : undefined), 403);
    }
    expect(psql(`select status from device_enrollments where id = '${q.id}'`)).toBe("pending");
  });

  it("P10-31 approving admits the machine", async () => {
    const q = await queue("approve");
    const list = await http("alice", "GET", "/api/admin/devices");
    expectStatus(list, 200);
    const row = (list.data as any).pending.find((p: any) => p.id === q.id);
    expect(row).toMatchObject({ name: q.name, reason: "the TPM could not be verified" });
    expect(row.code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(row.fingerprint).toMatch(/^[0-9A-F]{64}$/); // shown beside the code

    expectStatus(await http("alice", "POST", `/api/admin/device-enrollments/${q.id}/approve`, {}), 200);
    const again = await enrollRequest({ ...q.k, name: q.name });
    expect((again.data as any).status).toBe("enrolled");
    const id = (again.data as any).deviceId;
    expect(psql(`select method || '|' || status || '|' || (approved_by = (select id from users where email = '${emails.alice()}'))::text from devices where id = '${id}'`))
      .toBe("approval|active|true");
    expect(psql(`select count(*) from audit_log where event_type = 'device.enrolled' and detail->>'deviceId' = '${id}' and detail->>'method' = 'approval'`)).toBe("1");
    expectStatus(await http("none", "POST", "/api/attest", await sign(q.k, id)), 200);
    // approved machines appear as devices
    const after = (await http("alice", "GET", "/api/admin/devices")).data as any;
    expect(after.pending.some((p: any) => p.id === q.id)).toBe(false);
    expect(after.devices.find((d: any) => d.id === id)).toMatchObject({ method: "approval", status: "active", keyStorage: "tpm" });
  });

  it("P10-32 deciding twice is a 409, an unknown request a 404", async () => {
    const q = await queue("twice");
    expectStatus(await http("alice", "POST", `/api/admin/device-enrollments/${q.id}/approve`, {}), 200);
    expectStatus(await http("alice", "POST", `/api/admin/device-enrollments/${q.id}/approve`, {}), 409);
    expectStatus(await http("alice", "POST", `/api/admin/device-enrollments/${q.id}/reject`, {}), 409);
    expectStatus(await http("alice", "POST", "/api/admin/device-enrollments/00000000-0000-0000-0000-000000000000/approve", {}), 404);
  });

  it("P10-33 rejecting keeps the machine out", async () => {
    const q = await queue("reject");
    expectStatus(await http("alice", "POST", `/api/admin/device-enrollments/${q.id}/reject`, {}), 200);
    expect(((await enrollRequest({ ...q.k, name: q.name })).data as any).status).toBe("rejected");
    expect(psql(`select count(*) from devices where name = '${q.name}'`)).toBe("0");
    expect(psql(`select count(*) from audit_log where event_type = 'device.rejected' and detail->>'enrollmentId' = '${q.id}'`)).toBe("1");
  });

  it("P10-34 retiring ends the device and revokes what it holds", async () => {
    const q = await queue("retire");
    expectStatus(await http("alice", "POST", `/api/admin/device-enrollments/${q.id}/approve`, {}), 200);
    const id = ((await enrollRequest({ ...q.k, name: q.name })).data as any).deviceId as string;

    // a Tier E license from this device
    const item = await createContent("alice", "text-e-only.json");
    const att = await http("none", "POST", "/api/attest", await sign(q.k, id));
    const lic = await license("alice", item.id, "E", (att.data as any).attestationToken);
    expectStatus(lic, 200);
    // and a clip license redeemed by it
    const clipItem = await createContent("bob", "text-clip.json");
    const grant = await http("alice", "POST", "/api/clip", {
      contentId: clipItem.id, tier: "E", targetApp: "word", range: { kind: "range", startIndex: 0, endIndex: 1 },
    });
    expectStatus(grant, 200);
    const gid = (grant.data as any).grantId;
    const redeemed = await http("alice", "POST", "/api/clip/redeem", { ...(await sign(q.k, id, `clip-redeem\n${gid}`)), grantId: gid });
    expectStatus(redeemed, 200);
    const licenseIds = [(lic.data as any).licenseId, (redeemed.data as any).licenseId];

    const res = await http("alice", "POST", `/api/admin/devices/${id}/retire`, {});
    expectStatus(res, 200);
    expect((res.data as any).revokedLicenses.sort()).toEqual([...licenseIds].sort());
    for (const l of licenseIds) expect(psql(`select revoked_at is not null from licenses where id = '${l}'`)).toBe("t");
    expect(psql(`select status from devices where id = '${id}'`)).toBe("revoked");
    expectStatus(await http("none", "POST", "/api/attest", await sign(q.k, id)), 401, "device is not active");
    expect(((await enrollRequest({ ...q.k, name: q.name })).data as any).status).toBe("rejected");
    expect(psql(`select count(*) from audit_log where event_type = 'device.retired' and detail->>'deviceId' = '${id}'`)).toBe("1");
  });
});
