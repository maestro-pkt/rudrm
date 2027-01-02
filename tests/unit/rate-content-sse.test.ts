/**
 * @module tests/unit/rate-content-sse.test
 * Phase 1+ (T-31/T-32) unit tests: rate-limit groups/buckets, image caps,
 * font cache identity, SSE cap. Live behavior (429s over HTTP, quota 413)
 * stays in tests/api/p9-rate-limit.test.ts; here we pin the pure cores.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/server/db/index.ts", () => ({ db: {} }));
vi.mock("../../server/server/utils/metrics.ts", () => ({
  metrics: () => ({ auditEvents: { inc: () => {} } }),
  timed: (_op: string, fn: () => unknown) => fn(),
}));
// h3's createError is fine unmocked; middleware modules pull it in.

const { limitsFor, take } =
  await import("../../server/server/middleware/rate-limit.ts");
const { IMAGE_LIMITS, segmentImage } =
  await import("../../server/server/utils/segmenting.ts");

describe("rate-limit limitsFor (T-16/T-31/T-32)", () => {
  it("a draft update that carries something big is charged like content", () => {
    const path = "/api/drafts/abc/updates";
    expect(limitsFor("POST", path, 2000)?.group).toBe("draft");
    expect(limitsFor("POST", path, 300 * 1024)?.group).toBe("content");
    expect(limitsFor("POST", path, undefined)?.group, "no declared size").toBe(
      "content",
    );
  });

  it("rights POSTs keep the shared budget; content gets its own small one", () => {
    expect(limitsFor("POST", "/api/license")?.group).toBe("license");
    expect(limitsFor("POST", "/api/me/certs")?.group).toBe("me-certs");
    expect(limitsFor("POST", "/api/attest/nonce")?.group).toBe("attest");
    expect(limitsFor("POST", "/api/clip/redeem")?.group).toBe("clip");
    expect(limitsFor("POST", "/api/content")).toMatchObject({
      group: "content",
    });
    expect(limitsFor("POST", "/api/content")?.limits.perMin).toBe(20);
    // Deleting an item revokes its licenses/shares, so it shares the revoke budget.
    expect(limitsFor("DELETE", "/api/content/abc")).toMatchObject({
      group: "revoke",
    });
  });

  it("expensive GETs are grouped (segment large, font small)", () => {
    expect(limitsFor("GET", "/api/segment/abc")).toMatchObject({
      group: "segment",
    });
    expect(limitsFor("GET", "/api/segment/abc")?.limits.burst).toBe(600);
    expect(limitsFor("GET", "/api/lease/abc/font")).toMatchObject({
      group: "font",
    });
    expect(limitsFor("GET", "/api/lease/abc/font")?.limits.burst).toBe(10);
  });

  it("unlisted routes and wrong methods are unlimited", () => {
    expect(limitsFor("GET", "/api/license")).toBeUndefined();
    expect(limitsFor("POST", "/api/segment/abc")).toBeUndefined();
    expect(limitsFor("GET", "/api/content")).toBeUndefined();
    expect(limitsFor("GET", "/api/events")).toBeUndefined();
    expect(limitsFor("DELETE", "/api/license/x/revoke")).toBeUndefined();
  });

  it("trailing slashes normalize", () => {
    expect(limitsFor("POST", "/api/license/")?.group).toBe("license");
  });
});

describe("rate-limit take() token bucket", () => {
  const L = { burst: 3, perMin: 60 }; // 1 token/sec refill

  it("allows burst, then 429s with a positive wait, refills over time", () => {
    const key = `test-bucket-${Math.random()}`;
    const t0 = 1_700_000_000_000;
    expect(take(key, L, t0)).toBe(0);
    expect(take(key, L, t0)).toBe(0);
    expect(take(key, L, t0)).toBe(0);
    expect(take(key, L, t0)).toBeGreaterThan(0);
    expect(take(key, L, t0 + 1100)).toBe(0); // ~1.1 tokens refilled
    expect(take(key, L, t0 + 1100)).toBeGreaterThan(0);
  });

  it("disabled group (burst 0) never blocks", () => {
    expect(take("off-bucket", { burst: 0, perMin: 0 }, Date.now())).toBe(0);
  });

  it("keys are independent", () => {
    const t0 = Date.now();
    expect(take("k-a", L, t0)).toBe(0);
    expect(take("k-b", L, t0)).toBe(0);
    expect(take("k-a", L, t0)).toBe(0);
    expect(take("k-b", L, t0)).toBe(0);
  });
});

describe("segmenting image caps (T-31)", () => {
  it("defaults mirror document limits (40M pixels, 1000 tiles)", () => {
    expect(IMAGE_LIMITS.maxPixels).toBe(40_000_000);
    expect(IMAGE_LIMITS.maxTiles).toBe(1000);
  });

  it("refuses over-pixel and over-tile images before tiling (tiny stand-in PNG)", async () => {
    // Minimal valid PNG via the test helper's encoder would be heavy here;
    // sharp rejects garbage before metadata, so use the fixture image.
    const { readFileSync } = await import("node:fs");
    const { FIXTURES } = await import("../lib/drm.mjs");
    const img = readFileSync(`${FIXTURES}/test-image.png`);
    // Fixture is 1200x800 (960k pixels, 6 tiles at 512) - fine under defaults.
    const tiles = await segmentImage(img);
    expect(tiles.length).toBeGreaterThan(0);
    await expect(
      segmentImage(img, 512, { maxPixels: 1000, maxTiles: 1000 }),
    ).rejects.toThrow(/pixels/);
    await expect(
      segmentImage(img, 512, { maxPixels: 40_000_000, maxTiles: 2 }),
    ).rejects.toThrow(/tiles/);
    // 0 disables a cap.
    await expect(
      segmentImage(img, 512, { maxPixels: 0, maxTiles: 2 }),
    ).rejects.toThrow(/tiles/);
    const ok = await segmentImage(img, 512, { maxPixels: 0, maxTiles: 0 });
    expect(ok.length).toBe(tiles.length);
  });
});

describe("events SSE cap + glyphfont cache (T-32 pure cores)", () => {
  it("subscribe refuses past SSE_MAX_PER_USER and frees on unsubscribe", async () => {
    const { subscribe, connectionCount, SSE_MAX_PER_USER } =
      await import("../../server/server/utils/events.ts");
    expect(SSE_MAX_PER_USER).toBeGreaterThan(0);
    const user = `cap-user-${Math.random()}`;
    const unsubs: (() => void)[] = [];
    for (let i = 0; i < SSE_MAX_PER_USER; i++) {
      const un = subscribe(user, () => {});
      expect(un, `connection ${i + 1}`).not.toBeNull();
      unsubs.push(un!);
    }
    expect(connectionCount(user)).toBe(SSE_MAX_PER_USER);
    expect(subscribe(user, () => {})).toBeNull();
    unsubs[0]();
    expect(connectionCount(user)).toBe(SSE_MAX_PER_USER - 1);
    expect(subscribe(user, () => {})).not.toBeNull();
    // Other users unaffected.
    expect(connectionCount("someone-else")).toBe(0);
  });

  it("generateSessionFont caches by seed: same promise/bytes on repeat", async () => {
    const { generateSessionFont, seededPermutation } =
      await import("../../server/server/utils/glyphfont.ts");
    // Needs the base font; on hosts without DejaVu this throws at read -
    // treat that as skip-worthy by probing the same path the module uses.
    const { existsSync } = await import("node:fs");
    const path =
      process.env.BASE_FONT_PATH ??
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
    if (!existsSync(path)) {
      // Still pin the permutation core (font-independent).
      expect(seededPermutation(5, "s").length).toBe(5);
      return;
    }
    const mark = Buffer.alloc(32, 1);
    const a = generateSessionFont("lease-cache-test", mark);
    const b = generateSessionFont("lease-cache-test", mark);
    expect(a).toBe(b); // same cached promise
    const [fa, fb] = await Promise.all([a, b]);
    expect(fa.woff2.equals(fb.woff2)).toBe(true);
    expect(fa.charMap).toEqual(fb.charMap);
    const other = await generateSessionFont("lease-cache-other", mark);
    expect(other.charMap).not.toEqual(fa.charMap);
  });
});
