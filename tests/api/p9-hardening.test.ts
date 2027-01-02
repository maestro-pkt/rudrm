/**
 * @module tests/api/p9-hardening.test
 * site/verify/test-plan.md phase 9 - fixes from the milestone 9 threat-model review
 * (site/security/threat-model.md). Each test is named after its finding ID.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  attestDevice,
  decodeToken,
  deviceKeyFor,
  deviceSigned,
  fixture,
  http,
  lease,
  tierEProver,
  emails,
} from "../lib/drm.mjs";
import {
  createContent,
  deviceId,
  expectStatus,
  getJson,
  license,
  psql,
  withDevice,
} from "./util";

describe("P9 hardening", () => {
  it("T-01 Tier E needs an attestation token from the caller's own active device, for the license and every lease", async () => {
    const item = await createContent("alice", "text-e-only.json");
    const segs = (
      await getJson("alice", `/api/content/${item.id}`)
    ).segments.map((s: any) => s.id);
    const dev = await deviceId();

    // no token, junk, a token of the wrong type
    expectStatus(
      await license("alice", item.id, "E"),
      403,
      "tier E needs a managed device",
    );
    expectStatus(
      await license("alice", item.id, "E", "a.b.c"),
      403,
      "attestation token is not valid",
    );
    const d = await license("alice", item.id, "D");
    expectStatus(d, 403); // E-only item
    const att = await attestDevice(dev);
    const t = decodeToken(att);
    expect(t.header).toMatchObject({
      alg: "ML-DSA-87",
      typ: "DRM-ATTESTATION",
    });
    expect(t.payload).toMatchObject({ deviceId: dev });
    expect(
      new Date(t.payload.exp).getTime() - new Date(t.payload.iat).getTime(),
    ).toBe(300_000);

    // a forged token (payload edited, signature kept) fails
    const parts = att.split(".");
    const forged = [
      parts[0],
      Buffer.from(
        JSON.stringify({ ...t.payload, exp: "2099-01-01T00:00:00Z" }),
      ).toString("base64url"),
      parts[2],
    ].join(".");
    expectStatus(
      await license("alice", item.id, "E", forged),
      403,
      "not valid",
    );

    // with it: a license recorded against the device; each lease needs the device too
    const lic = await license("alice", item.id, "E", att);
    expectStatus(lic, 200);
    expect(
      psql(
        `select attested_device_id from licenses where id = '${lic.data.licenseId}'`,
      ),
    ).toBe(dev);
    const prove = tierEProver(dev);
    expect((await lease("alice", lic.data.licenseId, segs)).error).toMatch(
      /tier E lease needs a device proof/,
    );
    expect(
      (await lease("alice", lic.data.licenseId, segs, undefined, prove)).error,
    ).toBeUndefined();

    // a device that has since been revoked is refused
    psql(`update devices set status = 'revoked' where id = '${dev}'`);
    try {
      expect(
        (await lease("alice", lic.data.licenseId, segs, undefined, prove))
          .error,
      ).toMatch(/device is not active/);
    } finally {
      psql(`update devices set status = 'active' where id = '${dev}'`);
    }
  });

  it("T-01 a Tier E license's leases need the same device that got it", async () => {
    const item = await createContent("alice", "text-e-only.json");
    const segs = (await getJson("bob", `/api/content/${item.id}`)).segments.map(
      (s: any) => s.id,
    );
    const dev = await deviceId();
    const lic = await withDevice("bob", (att) =>
      license("bob", item.id, "E", att),
    );
    expectStatus(lic, 200);
    // pretend bob's license came from another device
    const other = psql(
      "insert into devices (name) values ('bob-other') returning id",
    ).split("\n")[0];
    psql(
      `update licenses set attested_device_id = '${other}' where id = '${lic.data.licenseId}'`,
    );
    await withDevice("bob", async (_att, prove) => {
      expect(
        (await lease("bob", lic.data.licenseId, segs, undefined, prove)).error,
      ).toMatch(/different device/);
    });
    psql(
      `update licenses set attested_device_id = '${dev}' where id = '${lic.data.licenseId}'`,
    );
    psql(`delete from devices where id = '${other}'`);
    await withDevice("bob", async (_att, prove) => {
      expect(
        (await lease("bob", lic.data.licenseId, segs, undefined, prove)).error,
      ).toBeUndefined();
    });
  });

  it("T-02 a tier whose View right is off gets no license, and turning it off stops the next lease", async () => {
    const off = fixture("text-basic.json");
    off.policies = off.policies.map((p: any) => ({ ...p, canView: false }));
    const item = await http("alice", "POST", "/api/content", off);
    expectStatus(item, 200);
    expectStatus(
      await license("bob", item.data.id),
      403,
      "viewing isn't allowed on tier D",
    );

    const on = await createContent("alice", "text-basic.json");
    const lic = await license("bob", on.id);
    expectStatus(lic, 200);
    const segs = (await getJson("bob", `/api/content/${on.id}`)).segments.map(
      (s: any) => s.id,
    );
    expect(
      (await lease("bob", lic.data.licenseId, segs)).error,
    ).toBeUndefined();
    const policies = on.policies ?? fixture("text-basic.json").policies;
    const edited = policies.map((p: any) => ({
      ...p,
      canView: p.tier === "D" ? false : p.canView,
    }));
    expectStatus(
      await http("alice", "PATCH", `/api/content/${on.id}`, {
        policies: edited,
      }),
      200,
    );
    // The edit revokes the license (T-46)...
    expect((await lease("bob", lic.data.licenseId, segs)).error).toMatch(
      /license revoked/,
    );
    // ...and the lease checks View itself, should a license ever be missed.
    psql(
      `update licenses set revoked_at = null where id = '${lic.data.licenseId}'`,
    );
    expect((await lease("bob", lic.data.licenseId, segs)).error).toMatch(
      /viewing isn't allowed on tier D/,
    );
  });

  it("T-03 request bodies are size-capped before they're buffered; chunked bodies are refused", async () => {
    const big = await http("bob", "POST", "/api/share", {
      pad: "a".repeat(2 * 1024 * 1024),
    });
    expectStatus(big, 413, "request body over 1 MB");
    const chunked = await http("bob", "POST", "/api/share", undefined, {
      headers: {
        "content-type": "application/json",
        "transfer-encoding": "chunked",
      },
    });
    expectStatus(chunked, 411);
    // the content route allows documents with images, up to 48 MB
    const doc = await http("alice", "POST", "/api/content", {
      pad: "a".repeat(2 * 1024 * 1024),
    });
    expect(doc.status).toBe(400); // past the limit check, refused by the route itself
  });

  it("T-04 outstanding nonces are capped per device; the oldest is dropped", async () => {
    const dev = await deviceId();
    const first = await http("none", "POST", "/api/attest/nonce", {
      deviceId: dev,
    });
    expectStatus(first, 200);
    for (let i = 0; i < 8; i++)
      expectStatus(
        await http("none", "POST", "/api/attest/nonce", { deviceId: dev }),
        200,
      );
    const signature = sign(
      null,
      Buffer.from(first.data.nonce, "utf8"),
      deviceKeyFor(),
    ).toString("base64");
    expectStatus(
      await http("none", "POST", "/api/attest", {
        deviceId: dev,
        nonce: first.data.nonce,
        signature,
      }),
      401,
      "reused nonce",
    );
    // a fresh one still works
    const fresh = await deviceSigned(dev, deviceKeyFor(), "");
    expectStatus(await http("none", "POST", "/api/attest", fresh), 200);
  });

  it("T-06 people who can't sign in (mallory: cert on the CRL) aren't offered and can't be sent content", async () => {
    const dir = await getJson("alice", "/api/users/directory");
    const dirEmails = dir.map((u: any) => u.email);
    expect(dirEmails).toContain(emails.bob());
    expect(dirEmails).not.toContain(emails.mallory());

    const body = fixture("text-basic.json");
    body.recipients = [{ email: emails.mallory(), allowedTiers: ["D"] }];
    expectStatus(
      await http("alice", "POST", "/api/content", body),
      400,
      `${emails.mallory()} can't receive content`,
    );

    const shareable = fixture("text-basic.json");
    shareable.policies = shareable.policies.map((p: any) => ({
      ...p,
      canShare: true,
      canShareWhole: true,
    }));
    const item = (await http("alice", "POST", "/api/content", shareable)).data;
    expectStatus(
      await http("alice", "PATCH", `/api/content/${item.id}`, {
        recipients: [
          { email: emails.bob(), allowedTiers: ["D"] },
          { email: emails.mallory(), allowedTiers: ["D"] },
        ],
      }),
      400,
      "can't receive content",
    );
    expectStatus(
      await http("alice", "POST", "/api/share", {
        contentId: item.id,
        sharedToEmail: emails.mallory(),
        tier: "D",
      }),
      403,
      "not allowed to receive shares",
    );
    // canReceive off is refused at creation too (before, only edits checked it)
    const carol = psql(
      `select id from users where email = '${emails.carol()}'`,
    );
    try {
      psql(`update users set can_receive = false where id = '${carol}'`);
      const b2 = fixture("text-basic.json");
      b2.recipients = [{ email: emails.carol(), allowedTiers: ["D"] }];
      expectStatus(
        await http("alice", "POST", "/api/content", b2),
        400,
        "can't receive content",
      );
    } finally {
      psql(`update users set can_receive = true where id = '${carol}'`);
    }
  });

  it("T-10 the server refuses a classical-only key exchange; the hybrid PQ one works", async () => {
    await expect(
      http("alice", "GET", "/api/whoami", undefined, { ecdhCurve: "X25519" }),
    ).rejects.toThrow(/handshake|group|alert/i);
    const pq = await http("alice", "GET", "/api/whoami", undefined, {
      ecdhCurve: "X25519MLKEM768",
    });
    expectStatus(pq, 200);
    expect(pq.group).toBe("X25519MLKEM768");
  });

  it("T-09 responses carry the hardening headers", async () => {
    for (const path of ["/", "/api/whoami"]) {
      const r = await http("alice", "GET", path, undefined, { raw: true });
      expect(r.headers["strict-transport-security"]).toMatch(/max-age=\d+/);
      expect(r.headers["strict-transport-security"]).toContain(
        "includeSubDomains",
      );
      expect(r.headers["x-frame-options"]).toBe("DENY");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["permissions-policy"]).toContain("display-capture=()");
      expect(r.headers["cross-origin-opener-policy"]).toBe("same-origin");
      expect(r.headers["content-security-policy"]).toContain(
        "frame-ancestors 'none'",
      );
    }
    // Refusals from earlier middleware carry them too.
    const refused = await http("alice", "POST", "/api/share", "x", {
      raw: true,
      headers: { "content-type": "text/plain" },
    });
    expect(refused.status).toBe(415);
    expect(refused.headers["x-frame-options"]).toBe("DENY");
    expect(refused.headers["x-content-type-options"]).toBe("nosniff");
  });
});
