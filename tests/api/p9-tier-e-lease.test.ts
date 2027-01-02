/**
 * @module tests/api/p9-tier-e-lease.test
 * site/verify/test-plan.md phase 9 - a browser Tier E lease needs the licensed device
 * to sign for the key the lease is wrapped to, on every request.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { generateKeyPairSync } from "node:crypto";
import { beforeAll, describe, it } from "vitest";
import {
  attestDevice,
  deviceKeyFor,
  deviceSigned,
  http,
  tierELeasePurpose,
} from "../lib/drm.mjs";
import {
  createContent,
  deviceId,
  expectStatus,
  getJson,
  license,
  psql,
} from "./util";

describe("P9 Tier E leases are proven by the device", () => {
  /** device-01's id. */
  let dev: string;
  /** Its attestation token. */
  let token: string;
  /** alice's Tier E license, bound to that device. */
  let licenseId: string;
  let segmentIds: string[];

  beforeAll(async () => {
    const item = await createContent("alice", "text-e-only.json");
    segmentIds = (
      await getJson("alice", `/api/content/${item.id}`)
    ).segments.map((s: any) => s.id);
    dev = await deviceId();
    token = await attestDevice(dev);
    const lic = await license("alice", item.id, "E", token);
    expectStatus(lic, 200);
    licenseId = lic.data.licenseId;
  });

  /**
   * A fresh ML-KEM-1024 public key, as a JWK.
   * Called by: P9-80, P9-81, P9-82, P9-83, P9-84 and P9-85.
   */
  const kemKey = () =>
    generateKeyPairSync("ml-kem-1024").publicKey.export({
      format: "jwk",
    }) as any;
  /**
   * The device's proof for a lease to this key.
   * Called by: P9-80, P9-82, P9-83, P9-84 and P9-85.
   *
   * @param previousLeaseId - the lease it renews.
   */
  const prove = (kem: any, previousLeaseId?: string) =>
    deviceSigned(
      dev,
      deviceKeyFor(),
      tierELeasePurpose(licenseId, kem.pub, segmentIds, previousLeaseId),
    );
  /**
   * Asks for the lease; returns the response unchecked.
   * Called by: P9-80, P9-81, P9-82, P9-83, P9-84 and P9-85.
   */
  const post = (kem: any, extra: Record<string, unknown>) =>
    http("alice", "POST", "/api/lease", {
      licenseId,
      clientKemPub: kem,
      segmentIds,
      ...extra,
    });

  it("P9-80 a device proof over the lease key gets a lease", async () => {
    const kem = kemKey();
    expectStatus(await post(kem, { deviceProof: await prove(kem) }), 200);
  });

  it("P9-81 an attestation token alone gets none", async () => {
    expectStatus(
      await post(kemKey(), { attestation: token }),
      403,
      "tier E lease needs a device proof",
    );
  });

  it("P9-82 a proof over another key is refused", async () => {
    const deviceProof = await prove(kemKey());
    expectStatus(
      await post(kemKey(), { deviceProof }),
      401,
      "signature does not verify",
    );
  });

  it("P9-83 a renewal's proof covers the lease it renews", async () => {
    const first = kemKey();
    const lease = await post(first, { deviceProof: await prove(first) });
    expectStatus(lease, 200);
    const previousLeaseId = lease.data.leaseId;
    const kem = kemKey();
    expectStatus(
      await post(kem, { previousLeaseId, deviceProof: await prove(kem) }),
      401,
      "signature does not verify",
    );
    expectStatus(
      await post(kem, {
        previousLeaseId,
        deviceProof: await prove(kem, previousLeaseId),
      }),
      200,
    );
  });

  it("P9-84 a proof works once", async () => {
    const kem = kemKey();
    const deviceProof = await prove(kem);
    expectStatus(await post(kem, { deviceProof }), 200);
    expectStatus(await post(kem, { deviceProof }), 401, "reused nonce");
  });

  it("P9-85 a device other than the license's is refused", async () => {
    const other = psql(
      "insert into devices (name) values ('p9-85') returning id",
    ).split("\n")[0];
    psql(
      `update licenses set attested_device_id = '${other}' where id = '${licenseId}'`,
    );
    try {
      const kem = kemKey();
      expectStatus(
        await post(kem, { deviceProof: await prove(kem) }),
        403,
        "different device",
      );
    } finally {
      psql(
        `update licenses set attested_device_id = '${dev}' where id = '${licenseId}'`,
      );
      psql(`delete from devices where id = '${other}'`);
    }
  });
});
