// docs/test-plan.md phase 6 (API-level attestation) and phase 7 (clip grants,
// API level): device-signed requests built exactly as drm-agent builds them.
// The agent binary, its pipe and the Office add-ins have their own checks
// (cargo test, tests/manual/{word,ppt}-phase7.ps1).
import { sign, verify } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  aesGcmDecrypt, certFingerprint, clipLease, decodeToken, deviceKeyFor, deviceSigned, fixture, http, lease, licenseSignerKey,
} from "../lib/drm.mjs";
import { createContent, deviceId, expectStatus, getJson, SLOW, sleep } from "./util";

async function attest(devId: string, { wrongKey = false, delayMs = 0 } = {}) {
  const n = await http("none", "POST", "/api/attest/nonce", { deviceId: devId });
  if (n.status !== 200) return { nonceRes: n };
  if (delayMs) await sleep(delayMs);
  const body = { deviceId: devId, nonce: n.data.nonce, signature: sign(null, Buffer.from(n.data.nonce, "utf8"), deviceKeyFor({ wrongKey })).toString("base64") };
  return { body, res: await http("none", "POST", "/api/attest", body) };
}

describe("P6 attestation (no client cert, device-signed nonce)", () => {
  let dev: string;
  beforeAll(async () => {
    dev = await deviceId();
  });

  it("P6-01 a fresh nonce attests; replaying it is refused", async () => {
    const { body, res } = await attest(dev);
    expectStatus(res!, 200);
    expect(res!.data).toMatchObject({ attested: true, deviceId: dev });
    expectStatus(await http("none", "POST", "/api/attest", body), 401, "invalid, expired, or reused nonce");
  });

  it("P6-02 a signature from another key is refused", async () => {
    expectStatus((await attest(dev, { wrongKey: true })).res!, 401, "signature does not verify");
  });

  it("P6-03 an unknown device is refused", async () => {
    expectStatus((await attest("00000000-0000-0000-0000-000000000000")).nonceRes!, 404, "device not enrolled");
  });

  it.skipIf(!SLOW)("P6-04 a nonce older than 60 s is refused (slow)", async () => {
    expectStatus((await attest(dev, { delayMs: 65_000 })).res!, 401, "invalid, expired, or reused nonce");
  }, 120_000);
});

describe("P7 clip grants (API level)", () => {
  const paragraphs = (fixture("text-clip.json").text as string).split("\n\n");
  let clip: Awaited<ReturnType<typeof createContent>>;
  let dev: string;
  let segByIndex: string[];

  const requestClip = (who: "alice" | "bob" | "carol", body: Record<string, unknown>) =>
    http(who, "POST", "/api/clip", { contentId: clip.id, tier: "E", targetApp: "word", ...body });

  async function pending(app = "word") {
    const fields = await deviceSigned(dev, deviceKeyFor(), `clip-pending\n${app}`);
    const res = await http("none", "POST", "/api/clip/pending", { ...fields, targetApp: app });
    expectStatus(res, 200);
    return res.data.grants as any[];
  }

  async function redeem(grantId: string, opts: { wrongKey?: boolean } = {}) {
    const fields = await deviceSigned(dev, deviceKeyFor(opts), `clip-redeem\n${grantId}`);
    return http("none", "POST", "/api/clip/redeem", { ...fields, grantId });
  }

  beforeAll(async () => {
    dev = await deviceId();
    clip = await createContent("bob", "text-clip.json");
    const meta = await getJson("bob", `/api/content/${clip.id}`);
    segByIndex = [...meta.segments].sort((a: any, b: any) => a.segmentIndex - b.segmentIndex).map((s: any) => s.id);
  });

  it("P7-01 the tier's policy must allow the clip", async () => {
    expectStatus(await requestClip("alice", { tier: "D" }), 403, "tier D policy does not allow clipping to word");
  });

  it("P7-02 the caller must have the tier", async () => {
    expectStatus(await requestClip("carol", {}), 403, "tier E is not available to you for this content");
  });

  describe("one grant, redeemed by alice's device", () => {
    let grantId: string;
    let redeemed: any;

    it("P7-03 a grant is ML-DSA signed and carries app, range, nonce, cert binding, short expiry", async () => {
      const res = await requestClip("alice", { range: { kind: "range", startIndex: 0, endIndex: 1 } });
      expectStatus(res, 200);
      grantId = res.data.grantId;
      const t = decodeToken(res.data.grant);
      expect(verify(null, t.signingInput, licenseSignerKey(), t.signature)).toBe(true);
      expect(t.payload).toMatchObject({ targetApp: "word", range: { kind: "range", startIndex: 0, endIndex: 1 } });
      expect(t.payload.nonce).toBeTruthy();
      expect(t.payload.cnf["x5t#S256"]).toBe(certFingerprint("alice"));
      expect(new Date(t.payload.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    });

    it("P7-04 it shows up as pending for alice's device", async () => {
      expect((await pending()).map((g) => g.grantId)).toContain(grantId);
    });

    it("P7-05 a wrong device key is refused, and doesn't use the grant up", async () => {
      expectStatus(await redeem(grantId, { wrongKey: true }), 401, "signature does not verify");
      expect((await pending()).map((g) => g.grantId)).toContain(grantId);
    });

    it("P7-06 redeem: device-bound license, ciphertext for 0-1 only, single use", async () => {
      const res = await redeem(grantId);
      expectStatus(res, 200);
      redeemed = res.data;
      expect(decodeToken(redeemed.license).payload.cnf["x5t#S256"]).toBe(certFingerprint("device-01"));
      expect(redeemed.segments.map((s: any) => s.index)).toEqual([0, 1]);

      const l = await clipLease(dev, deviceKeyFor(), redeemed.licenseId, redeemed.segments.map((s: any) => s.segmentId));
      expect(l.error).toBeUndefined();
      for (const s of redeemed.segments) {
        expect(aesGcmDecrypt(l.deks.get(s.segmentId), Buffer.from(s.ciphertext, "base64")).toString("utf8")).toBe(paragraphs[s.index]);
      }

      expectStatus(await redeem(grantId), 409, "already redeemed or expired");
      const outside = await clipLease(dev, deviceKeyFor(), redeemed.licenseId, [segByIndex[2]]);
      expect(outside.status).toBe(403);
      expect(outside.error).toContain("segment is outside the clipped range");
    });

    it("P7-07 a redeemed grant is no longer pending", async () => {
      expect((await pending()).map((g) => g.grantId)).not.toContain(grantId);
    });

    it("P7-09 alice's browser cert can't use the device-bound clip license", async () => {
      const l = await lease("alice", redeemed.licenseId, [segByIndex[0]]);
      expect(l.status).toBe(401);
      expect(l.error).toContain("license is bound to a different certificate");
    });

    it("P7-10 revoking the clip license stops clip leases", async () => {
      expectStatus(await http("bob", "POST", `/api/license/${redeemed.licenseId}/revoke`), 200);
      const l = await clipLease(dev, deviceKeyFor(), redeemed.licenseId, [segByIndex[0]]);
      expect(l.status).toBe(401);
      expect(l.error).toContain("license revoked");
    });
  });

  it("P7-08 a device can't redeem another user's grant", async () => {
    const res = await requestClip("bob", {});
    expectStatus(res, 200);
    expectStatus(await redeem(res.data.grantId), 403, "clip grant belongs to a different user");
  });

  it("P7-12 a device-signed purpose can't be replayed as another action", async () => {
    const res = await requestClip("alice", {});
    const fields = await deviceSigned(dev, deviceKeyFor(), "clip-pending\nword"); // signed for a different action
    expectStatus(await http("none", "POST", "/api/clip/redeem", { ...fields, grantId: res.data.grantId }), 401, "signature does not verify");
  });

  it("P7-13 POST /api/clip itself still needs a user cert (only the device routes are exempt)", async () => {
    expectStatus(await http("none", "POST", "/api/clip", { contentId: clip.id, tier: "E", targetApp: "word" }), 401, "client certificate required");
  });
});
