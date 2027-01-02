/**
 * @module tests/api/p6-p7-device-clip.test
 * site/verify/test-plan.md phase 6 (API-level attestation) and phase 7 (clip grants,
 * API level): device-signed requests built exactly as rudrm-agent builds them.
 * The agent binary, its pipe and the Office add-ins have their own checks
 * (cargo test, tests/manual/{word,ppt}-phase7.ps1).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  aesGcmDecrypt,
  certFingerprint,
  clipLease,
  decodeToken,
  deviceKeyFor,
  deviceSigned,
  fixture,
  FIXTURES,
  http,
  lease,
  licenseSignerKey,
} from "../lib/drm.mjs";
import {
  createContent,
  deviceId,
  expectStatus,
  getJson,
  psql,
  SLOW,
  sleep,
} from "./util";

/**
 * Attests step by step, unlike attestDevice(), so that a test can use the wrong key or let the
 * nonce age.
 * Called by: P6-01, P6-02, P6-03 and P6-04.
 *
 * @param options.delayMs - wait between nonce and signature.
 * @returns the request's body and response, or `nonceRes` when no nonce was given.
 */
async function attest(devId: string, { wrongKey = false, delayMs = 0 } = {}) {
  const n = await http("none", "POST", "/api/attest/nonce", {
    deviceId: devId,
  });
  if (n.status !== 200) return { nonceRes: n };
  if (delayMs) await sleep(delayMs);
  const body = {
    deviceId: devId,
    nonce: n.data.nonce,
    signature: sign(
      null,
      Buffer.from(n.data.nonce, "utf8"),
      deviceKeyFor({ wrongKey }),
    ).toString("base64"),
  };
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
    expectStatus(
      await http("none", "POST", "/api/attest", body),
      401,
      "invalid, expired, or reused nonce",
    );
  });

  it("P6-02 a signature from another key is refused", async () => {
    expectStatus(
      (await attest(dev, { wrongKey: true })).res!,
      401,
      "signature does not verify",
    );
  });

  it("P6-03 an unknown device is refused", async () => {
    expectStatus(
      (await attest("00000000-0000-0000-0000-000000000000")).nonceRes!,
      404,
      "device not enrolled",
    );
  });

  it.skipIf(!SLOW)(
    "P6-04 a nonce older than 60 s is refused (slow)",
    async () => {
      expectStatus(
        (await attest(dev, { delayMs: 65_000 })).res!,
        401,
        "invalid, expired, or reused nonce",
      );
    },
    120_000,
  );
});

describe("P7 clip grants (API level)", () => {
  /** The fixture's text, one entry per segment. */
  const paragraphs = (fixture("text-clip.json").text as string).split("\n\n");
  /** bob's item, which Tier E may clip to Word. */
  let clip: Awaited<ReturnType<typeof createContent>>;
  let dev: string;
  /** Its segment ids, by segmentIndex. */
  let segByIndex: string[];

  /**
   * Asks for a clip grant, for Word on Tier E unless `body` says otherwise.
   * Called by: P7-01, P7-02, P7-03, P7-08, P7-12 and other tests here.
   */
  const requestClip = (
    who: "alice" | "bob" | "carol",
    body: Record<string, unknown>,
  ) =>
    http(who, "POST", "/api/clip", {
      contentId: clip.id,
      tier: "E",
      targetApp: "word",
      ...body,
    });

  /**
   * The grants waiting for this person in this app, as rudrm-agent asks for them. It sends the
   * person's certificate (from the Windows store) and signs with the device key: who, and which
   * machine.
   * Called by: P7-04, P7-05, P7-07, P7-60 and P7-61.
   */
  async function pending(
    app = "word",
    who: "alice" | "bob" | "carol" = "alice",
  ) {
    const fields = await deviceSigned(
      dev,
      deviceKeyFor(),
      `clip-pending\n${app}`,
    );
    const res = await http(who, "POST", "/api/clip/pending", {
      ...fields,
      targetApp: app,
    });
    expectStatus(res, 200);
    return res.data.grants as any[];
  }

  /**
   * Redeems a grant as rudrm-agent does.
   * Called by: P7-05, P7-06, P7-08, P7-60, P7-61 and P7-62.
   *
   * @param opts.wrongKey - sign with a key that isn't the device's.
   * @param opts.who - whose certificate goes with it; alice's by default.
   */
  async function redeem(
    grantId: string,
    opts: {
      wrongKey?: boolean;
      who?: "alice" | "bob" | "carol" | "none" | "device-01";
    } = {},
  ) {
    const fields = await deviceSigned(
      dev,
      deviceKeyFor(opts),
      `clip-redeem\n${grantId}`,
    );
    return http(opts.who ?? "alice", "POST", "/api/clip/redeem", {
      ...fields,
      grantId,
    });
  }

  beforeAll(async () => {
    dev = await deviceId();
    clip = await createContent("bob", "text-clip.json");
    const meta = await getJson("bob", `/api/content/${clip.id}`);
    segByIndex = [...meta.segments]
      .sort((a: any, b: any) => a.segmentIndex - b.segmentIndex)
      .map((s: any) => s.id);
  });

  it("P7-01 the tier's policy must allow the clip", async () => {
    expectStatus(
      await requestClip("alice", { tier: "D" }),
      403,
      "tier D policy does not allow clipping to word",
    );
  });

  it("P7-02 the caller must have the tier", async () => {
    expectStatus(
      await requestClip("carol", {}),
      403,
      "tier E is not available to you for this content",
    );
  });

  describe("one grant, redeemed by alice's device", () => {
    /** The grant these tests follow, made in P7-03. */
    let grantId: string;
    /** What P7-06 got for it. */
    let redeemed: any;

    it("P7-03 a grant is ML-DSA signed and carries app, range, nonce, cert binding, short expiry", async () => {
      const res = await requestClip("alice", {
        range: { kind: "range", startIndex: 0, endIndex: 1 },
      });
      expectStatus(res, 200);
      grantId = res.data.grantId;
      const t = decodeToken(res.data.grant);
      expect(
        verify(null, t.signingInput, await licenseSignerKey(), t.signature),
      ).toBe(true);
      expect(t.payload).toMatchObject({
        targetApp: "word",
        range: { kind: "range", startIndex: 0, endIndex: 1 },
      });
      expect(t.payload.nonce).toBeTruthy();
      expect(t.payload.cnf["x5t#S256"]).toBe(certFingerprint("alice"));
      expect(
        new Date(t.payload.expiresAt).getTime() - Date.now(),
      ).toBeLessThanOrEqual(10 * 60_000);
    });

    it("P7-04 it shows up as pending for alice's device", async () => {
      expect((await pending()).map((g) => g.grantId)).toContain(grantId);
    });

    it("P7-05 a wrong device key is refused, and doesn't use the grant up", async () => {
      expectStatus(
        await redeem(grantId, { wrongKey: true }),
        401,
        "signature does not verify",
      );
      expect((await pending()).map((g) => g.grantId)).toContain(grantId);
    });

    it("P7-06 redeem: license bound to the person and the device, ciphertext for 0-1 only, single use", async () => {
      const res = await redeem(grantId);
      expectStatus(res, 200);
      redeemed = res.data;
      const cnf = decodeToken(redeemed.license).payload.cnf;
      expect(cnf["x5t#S256"]).toBe(certFingerprint("alice"));
      expect(cnf["dev#S256"]).toBe(
        psql(
          `select key_fingerprint from devices where id = '${await deviceId()}'`,
        ),
      );
      expect(redeemed.segments.map((s: any) => s.index)).toEqual([0, 1]);

      const l = await clipLease(
        dev,
        deviceKeyFor(),
        redeemed.licenseId,
        redeemed.segments.map((s: any) => s.segmentId),
      );
      expect(l.error).toBeUndefined();
      for (const s of redeemed.segments) {
        expect(
          aesGcmDecrypt(
            l.deks.get(s.segmentId),
            Buffer.from(s.ciphertext, "base64"),
          ).toString("utf8"),
        ).toBe(paragraphs[s.index]);
      }

      expectStatus(await redeem(grantId), 409, "already redeemed or expired");
      const outside = await clipLease(dev, deviceKeyFor(), redeemed.licenseId, [
        segByIndex[2],
      ]);
      expect(outside.status).toBe(403);
      expect(outside.error).toContain("segment is outside the clipped range");
    });

    it("P7-07 a redeemed grant is no longer pending", async () => {
      expect((await pending()).map((g) => g.grantId)).not.toContain(grantId);
    });

    it("P7-09 alice's browser can't lease the clip license, and nobody else's cert can", async () => {
      const l = await lease("alice", redeemed.licenseId, [segByIndex[0]]);
      expect(l.status).toBe(403);
      expect(l.error).toContain(
        "a clip license can only be leased by rudrm-agent",
      );
      const other = await clipLease(
        dev,
        deviceKeyFor(),
        redeemed.licenseId,
        [segByIndex[0]],
        undefined,
        "bob",
      );
      expect(other.status).toBe(403);
      expect(other.error).toContain("license does not belong to you");
    });

    it("P7-10 revoking the clip license stops clip leases", async () => {
      expectStatus(
        await http("bob", "POST", `/api/license/${redeemed.licenseId}/revoke`),
        200,
      );
      const l = await clipLease(dev, deviceKeyFor(), redeemed.licenseId, [
        segByIndex[0],
      ]);
      expect(l.status).toBe(401);
      expect(l.error).toContain("license revoked");
    });
  });

  it("P7-08 one person's cert can't redeem another person's grant", async () => {
    const res = await requestClip("bob", {});
    expectStatus(res, 200);
    expectStatus(
      await redeem(res.data.grantId),
      403,
      "clip grant belongs to a different user",
    );
  });

  it("P7-60 the device is the machine's: bob clips on alice's device with his own cert", async () => {
    const res = await requestClip("bob", {});
    expectStatus(res, 200);
    // alice's pending list doesn't show bob's grant; bob's does.
    expect(
      (await pending("word", "alice")).map((g) => g.grantId),
    ).not.toContain(res.data.grantId);
    expect((await pending("word", "bob")).map((g) => g.grantId)).toContain(
      res.data.grantId,
    );
    const r = await redeem(res.data.grantId, { who: "bob" });
    expectStatus(r, 200);
    const cnf = decodeToken(r.data.license).payload.cnf;
    expect(cnf["x5t#S256"]).toBe(certFingerprint("bob"));
    expect(cnf["dev#S256"]).toBe(
      psql(
        `select key_fingerprint from devices where id = '${await deviceId()}'`,
      ),
    );
    const l = await clipLease(
      dev,
      deviceKeyFor(),
      r.data.licenseId,
      r.data.segments.map((s: any) => s.segmentId),
      undefined,
      "bob",
    );
    expect(l.error).toBeUndefined();
    expect(
      aesGcmDecrypt(
        l.deks.get(r.data.segments[0].segmentId),
        Buffer.from(r.data.segments[0].ciphertext, "base64"),
      ).toString("utf8"),
    ).toBe(paragraphs[r.data.segments[0].index]);
  });

  it("P7-62 a snippet clip: the grant keeps the selection's offsets and every clip lease returns them", async () => {
    // Validation: both offsets or neither, end after start in one segment.
    expectStatus(
      await requestClip("bob", {
        range: { kind: "range", startIndex: 0, endIndex: 0, startOffset: 3 },
      }),
      400,
      "must both be",
    );
    expectStatus(
      await requestClip("bob", {
        range: {
          kind: "range",
          startIndex: 0,
          endIndex: 0,
          startOffset: 5,
          endOffset: 5,
        },
      }),
      400,
      "after range.startOffset",
    );
    const res = await requestClip("bob", {
      range: {
        kind: "range",
        startIndex: 0,
        endIndex: 1,
        startOffset: 4,
        endOffset: 9,
        junk: 1,
      },
    });
    expectStatus(res, 200);
    // Signed into the grant, without the unknown field.
    expect(decodeToken(res.data.grant).payload.range).toEqual({
      kind: "range",
      startIndex: 0,
      endIndex: 1,
      startOffset: 4,
      endOffset: 9,
    });
    const r = await redeem(res.data.grantId, { who: "bob" });
    expectStatus(r, 200);
    expect(r.data.segments.map((s: any) => s.index)).toEqual([0, 1]);
    const ids = r.data.segments.map((s: any) => s.segmentId);
    const l = await clipLease(
      dev,
      deviceKeyFor(),
      r.data.licenseId,
      ids,
      undefined,
      "bob",
    );
    expect(l.error).toBeUndefined();
    expect(l.trim).toEqual({
      startIndex: 0,
      startOffset: 4,
      endIndex: 1,
      endOffset: 9,
    });
    // A renewal gets it again; a whole-paragraph clip gets none.
    const again = await clipLease(
      dev,
      deviceKeyFor(),
      r.data.licenseId,
      ids,
      l.leaseId,
      "bob",
    );
    expect(again.trim).toEqual(l.trim);
    const whole = await requestClip("bob", {
      range: { kind: "range", startIndex: 0, endIndex: 0 },
    });
    const rw = await redeem(whole.data.grantId, { who: "bob" });
    const lw = await clipLease(
      dev,
      deviceKeyFor(),
      rw.data.licenseId,
      rw.data.segments.map((s: any) => s.segmentId),
      undefined,
      "bob",
    );
    expect(lw.trim).toBeNull();
  });

  it("P7-101 a document's columns go along with the clip, text and pictures", async () => {
    const png = readFileSync(join(FIXTURES, "test-image.png")).toString(
      "base64",
    );
    const made = await http(
      "alice",
      "POST",
      "/api/content",
      fixture("text-basic.json", {
        title: "Columns to Word",
        contentType: "document",
        text: undefined,
        allowedTiers: ["D"],
        recipients: [],
        html: `<p>above</p><div data-columns><div data-column><p><img src="data:image/png;base64,${png}"></p><p>one</p></div><div data-column><p>two</p></div></div>`,
        policies: [{ tier: "D", canView: true, canClipWord: true }],
      }),
    );
    expectStatus(made, 200);
    const grant = await http("alice", "POST", "/api/clip", {
      contentId: made.data.id,
      tier: "D",
      targetApp: "word",
    });
    expectStatus(grant, 200);
    const r = await redeem(grant.data.grantId);
    expectStatus(r, 200);
    const places = (kind: string) =>
      r.data.segments
        .filter((s: any) => s.kind === kind)
        .map((s: any) => s.place?.slice(1));
    expect(places("rich_text")).toEqual([undefined, [0, 2], [1, 2]]);
    expect(places("image_tile").length).toBeGreaterThan(0);
    expect(
      places("image_tile").every((p: any) => p[0] === 0 && p[1] === 2),
    ).toBe(true);
  });

  it("P7-61 the clip routes need a person's cert as well as the device signature", async () => {
    const res = await requestClip("alice", {});
    expectStatus(res, 200);
    expectStatus(
      await redeem(res.data.grantId, { who: "none" }),
      401,
      "client certificate required",
    );
    // The device's own cert over mTLS doesn't stand in for a person.
    expectStatus(
      await redeem(res.data.grantId, { who: "device-01" }),
      401,
      "a user client certificate is required",
    );
    // Neither attempt used the grant up.
    expect((await pending()).map((g) => g.grantId)).toContain(res.data.grantId);
  });

  it("P7-12 a device-signed purpose can't be replayed as another action", async () => {
    const res = await requestClip("alice", {});
    const fields = await deviceSigned(
      dev,
      deviceKeyFor(),
      "clip-pending\nword",
    ); // signed for a different action
    expectStatus(
      await http("alice", "POST", "/api/clip/redeem", {
        ...fields,
        grantId: res.data.grantId,
      }),
      401,
      "signature does not verify",
    );
  });

  it("P7-13 POST /api/clip itself needs a user cert", async () => {
    expectStatus(
      await http("none", "POST", "/api/clip", {
        contentId: clip.id,
        tier: "E",
        targetApp: "word",
      }),
      401,
      "client certificate required",
    );
  });
});
