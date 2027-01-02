/**
 * @module tests/api/p3-licenses-leases.test
 * site/verify/test-plan.md phase 3 - licenses + leases. P3-13/P3-14 wait out real
 * timers (70 s / 95 s) and only run with `npm run test:slow`.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { verify } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  aesGcmDecrypt,
  b64url,
  certFingerprint,
  decodeToken,
  fixture,
  http,
  lease,
  licenseSignerKey,
  openEvents,
  pngSize,
} from "../lib/drm.mjs";
import {
  createContent,
  dockerAvailable,
  expectStatus,
  getJson,
  license,
  psql,
  sleep,
  SLOW,
  withDevice,
} from "./util";

/** The fixture's text, one entry per segment. */
const paragraphs = (fixture("text-basic.json").text as string).split("\n\n");
/** Shared text item, addressed to bob on Tier D. */
let content: Awaited<ReturnType<typeof createContent>>;
/** Its metadata as bob sees it. */
let meta: any;

beforeAll(async () => {
  content = await createContent("alice", "text-basic.json");
  meta = await getJson("bob", `/api/content/${content.id}`);
});

/**
 * license -> lease -> fetch -> decrypt, as the viewer does. Returns plaintexts by index.
 * Called by: P3-05, P3-15 and P3-16.
 *
 * @param attestation - a device's token, for Tier E.
 * @param prove - the device's prover, for Tier E's lease.
 */
async function view(
  who: "alice" | "bob",
  contentId: string,
  tier: "D" | "E" = "D",
  attestation?: string,
  prove?: Parameters<typeof lease>[4],
) {
  const lic = await license(who, contentId, tier, attestation);
  expectStatus(lic, 200);
  const m = await getJson(who, `/api/content/${contentId}`);
  const l = await lease(
    who,
    lic.data.licenseId,
    m.segments.map((s: any) => s.id),
    undefined,
    prove,
  );
  expect(l.error).toBeUndefined();
  const out: Buffer[] = [];
  for (const seg of m.segments) {
    const res = await http(
      who,
      "GET",
      `/api/segment/${seg.id}?leaseId=${l.leaseId}`,
      undefined,
      { raw: true },
    );
    expectStatus(res, 200);
    out[seg.segmentIndex] = aesGcmDecrypt(l.deks.get(seg.id), res.data);
  }
  return { license: lic.data, lease: l, plaintexts: out, meta: m };
}

describe("P3 licenses", () => {
  it("P3-01 license is ML-DSA-87 signed; a tampered copy doesn't verify", async () => {
    const res = await license("bob", content.id, "D");
    expectStatus(res, 200);
    const t = decodeToken(res.data.license);
    expect(t.header.alg).toBe("ML-DSA-87");
    expect(
      verify(null, t.signingInput, await licenseSignerKey(), t.signature),
    ).toBe(true);
    const forged = Buffer.from(
      `${t.parts[0]}.${b64url(JSON.stringify({ ...t.payload, tier: "E" }))}`,
      "ascii",
    );
    expect(verify(null, forged, await licenseSignerKey(), t.signature)).toBe(
      false,
    );
  });

  it("P3-02 license is bound to the requester's cert (cnf.x5t#S256)", async () => {
    const t = decodeToken((await license("bob", content.id)).data.license);
    expect(t.payload.cnf["x5t#S256"]).toBe(certFingerprint("bob"));
    expect(t.payload.cnf["x5t#S256"]).toBe(
      (await getJson("bob", "/api/whoami")).fingerprint,
    );
  });

  it("P3-03 a tier the recipient wasn't given is refused", async () => {
    expectStatus(
      await license("bob", content.id, "E"),
      403,
      "tier E is not available to you for this content",
    );
  });

  it("P3-04 an unaddressed user is refused", async () => {
    expectStatus(
      await license("carol", content.id),
      403,
      "not addressed on this content",
    );
  });
});

describe("P3 leases", () => {
  it("P3-05 view decrypts every paragraph; Tier D lease capped at 300 s", async () => {
    const v = await view("bob", content.id);
    expect(v.plaintexts.map((b) => b.toString("utf8"))).toEqual(paragraphs);
    expect(
      new Date(v.lease.expiresAt).getTime() - Date.now(),
    ).toBeLessThanOrEqual(300_000);
  });

  it.skipIf(!dockerAvailable())(
    "P3-06 renewal chains the lease and supersedes the old one",
    async () => {
      const lic = (await license("bob", content.id)).data;
      const ids = meta.segments.map((s: any) => s.id);
      const first = await lease("bob", lic.licenseId, ids);
      const second = await lease("bob", lic.licenseId, ids, first.leaseId);
      expect(second.error).toBeUndefined();
      expect(
        psql(`select renewal_count from leases where id='${second.leaseId}'`),
      ).toBe("1");
      expect(
        psql(
          `select revoked_at is not null from leases where id='${first.leaseId}'`,
        ),
      ).toBe("t");
    },
  );

  describe("theft, bad segments, revocation (one bob license)", () => {
    /** bob's license, which P3-11 revokes. */
    let lic: string;
    /** The id of the first segment. */
    let seg0: string;
    /** bob's live events, open for the whole block. */
    let events: ReturnType<typeof openEvents>;

    beforeAll(async () => {
      lic = (await license("bob", content.id)).data.licenseId;
      seg0 = meta.segments.find((s: any) => s.segmentIndex === 0).id;
      events = openEvents("bob");
      expect(await events.ready).toBe(200);
      await events.next("ready");
    });
    afterAll(() => events?.close());

    it("P3-07 alice can't lease bob's license", async () => {
      const l = await lease("alice", lic, [seg0]);
      expect(l.status).toBe(403);
      expect(l.error).toContain("license does not belong to you");
    });

    it("P3-08 bob can (control)", async () => {
      expect((await lease("bob", lic, [seg0])).error).toBeUndefined();
    });

    it("P3-09 segment ids must belong to the content", async () => {
      const l = await lease("bob", lic, [
        "00000000-0000-0000-0000-000000000000",
      ]);
      expect(l.status).toBe(400);
      expect(l.error).toContain(
        "one or more segmentIds do not belong to this content",
      );
    });

    it("P3-10 a non-creator can't revoke, and no event is pushed", async () => {
      expectStatus(
        await http("carol", "POST", `/api/license/${lic}/revoke`),
        403,
        "only the content creator or an admin can revoke this license",
      );
      await sleep(500);
      expect(events.events.filter((e) => e.type === "revoke")).toHaveLength(0);
    });

    it("P3-11 the creator revokes; bob's SSE stream gets it immediately", async () => {
      const t0 = Date.now();
      expectStatus(
        await http("alice", "POST", `/api/license/${lic}/revoke`),
        200,
      );
      const ev = await events.next("revoke", 3000);
      expect(ev.json).toMatchObject({
        type: "revoke",
        licenseId: lic,
        contentId: content.id,
      });
      expect(Date.now() - t0).toBeLessThan(3000);
    });

    it("P3-12 a revoked license can't be leased", async () => {
      const l = await lease("bob", lic, [seg0]);
      expect(l.status).toBe(401);
      expect(l.error).toContain("license revoked");
    });
  });

  it("P3-15 an E-only item: tier D refused; tier E needs an attested device, then works", async () => {
    const eonly = await createContent("alice", "text-e-only.json");
    expectStatus(
      await license("bob", eonly.id, "D"),
      403,
      "tier D is not available to you",
    );
    expectStatus(
      await license("bob", eonly.id, "E"),
      403,
      "tier E needs a managed device",
    );
    const v = await withDevice("bob", (att, prove) =>
      view("bob", eonly.id, "E", att, prove),
    );
    expect(v.plaintexts.length).toBeGreaterThan(0);
  });

  it("P3-16/P3-17 image tiles decrypt to PNGs of the right size, watermarked per viewer", async () => {
    const image = await createContent("alice", "image-basic.json");
    const bob = await view("bob", image.id);
    const alice = await view("alice", image.id);
    for (const seg of bob.meta.segments) {
      expect(pngSize(bob.plaintexts[seg.segmentIndex])).toEqual({
        width: seg.tileWidth,
        height: seg.tileHeight,
      });
      // Same tile, different viewer: the burned-in watermark differs.
      expect(
        bob.plaintexts[seg.segmentIndex].equals(
          alice.plaintexts[seg.segmentIndex],
        ),
      ).toBe(false);
    }
  });
});

describe.skipIf(!SLOW)("P3 timed checks (npm run test:slow)", () => {
  it("P3-13 a lease expires; a new lease on the same license still works", async () => {
    const short = await createContent("alice", "text-short-ttl.json");
    const m = await getJson("bob", `/api/content/${short.id}`);
    const lic = (await license("bob", short.id)).data.licenseId;
    const ids = m.segments.map((s: any) => s.id);
    const l = await lease("bob", lic, ids);
    expectStatus(
      await http(
        "bob",
        "GET",
        `/api/segment/${ids[0]}?leaseId=${l.leaseId}`,
        undefined,
        { raw: true },
      ),
      200,
    );
    await sleep(70_000);
    expectStatus(
      await http(
        "bob",
        "GET",
        `/api/segment/${ids[0]}?leaseId=${l.leaseId}`,
        undefined,
        { raw: true },
      ),
      401,
      "lease expired",
    );
    expect((await lease("bob", lic, ids)).error).toBeUndefined();
  });

  it("P3-14 licensing stops when the access window closes", async () => {
    const closing = await createContent("alice", "text-closing-window.json");
    expectStatus(await license("bob", closing.id), 200);
    await sleep(95_000);
    expectStatus(
      await license("bob", closing.id),
      403,
      "content is outside its access window",
    );
  });
});
