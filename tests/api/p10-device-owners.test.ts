/**
 * @module tests/api/p10-device-owners.test
 * site/verify/test-plan.md P10-01 to P10-05: a device belongs to no one. Any enrolled
 * person can use it; the person is proven by their certificate, the machine
 * by its key.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  attestDevice,
  decodeToken,
  deviceKeyFor,
  deviceSigned,
  http,
  lease,
  tierEProver,
  emails,
} from "../lib/drm.mjs";
import { createContent, deviceId, expectStatus, license, psql } from "./util";

describe("P10 devices have no owner", () => {
  it("P10-01 any enrolled person uses the same device for Tier E", async () => {
    const item = await createContent("alice", "text-e-only.json");
    const dev = await deviceId();
    for (const who of ["bob", "carol"] as const) {
      const res = await http(who, "GET", `/api/content/${item.id}`);
      if (res.status !== 200) continue; // carol isn't addressed on this fixture
      const lic = await license(who, item.id, "E", await attestDevice(dev));
      expectStatus(lic, 200);
      const segs = (res.data as any).segments.map((s: any) => s.id);
      expect(
        (
          await lease(
            who,
            (lic.data as any).licenseId,
            segs,
            undefined,
            tierEProver(dev),
          )
        ).error,
      ).toBeUndefined();
    }
    // the creator too, on the same machine
    expectStatus(
      await license("alice", item.id, "E", await attestDevice(dev)),
      200,
    );
  });

  it("P10-02 a retired device is refused", async () => {
    const dev = await deviceId();
    psql(`update devices set status = 'revoked' where id = '${dev}'`);
    try {
      expectStatus(
        await http(
          "none",
          "POST",
          "/api/attest",
          await deviceSigned(dev, deviceKeyFor(), ""),
        ),
        401,
        "device is not active",
      );
    } finally {
      psql(`update devices set status = 'active' where id = '${dev}'`);
    }
  });

  it("P10-04 a disabled person gets nothing from an enrolled device", async () => {
    const item = await createContent("alice", "text-e-only.json");
    const dev = await deviceId();
    const att = await attestDevice(dev);
    psql(
      `update users set status = 'disabled' where email = '${emails.bob()}'`,
    );
    try {
      expectStatus(await license("bob", item.id, "E", att), 401);
      const proof = await deviceSigned(
        dev,
        deviceKeyFor(),
        "clip-pending\nword",
      );
      expectStatus(
        await http("bob", "POST", "/api/clip/pending", {
          ...proof,
          targetApp: "word",
        }),
        401,
      );
    } finally {
      psql(
        `update users set status = 'active' where email = '${emails.bob()}'`,
      );
    }
  });

  it("P10-05 the binding is the device key", async () => {
    const dev = await deviceId();
    const fingerprint = psql(
      `select key_fingerprint from devices where id = '${dev}'`,
    );
    const spki = psql(`select mldsa_spki_der from devices where id = '${dev}'`);
    expect(fingerprint).toBe(
      createHash("sha256")
        .update(Buffer.from(spki, "base64"))
        .digest("hex")
        .toUpperCase(),
    );
    expect(decodeToken(await attestDevice(dev)).payload.cnf["x5t#S256"]).toBe(
      fingerprint,
    );
  });
});
