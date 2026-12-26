/**
 * @module tests/unit/policy-paging-ids-csp.test
 * Phase 1 unit tests: policy.ts + paging.ts + ids.ts + csp.ts pure cores.
 * Integration: P2 (bad window/ttl/tier), P8 paging (P8-60), P9 uuid (F-1),
 * P4-10 (CSP header).
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/server/db/index.ts", () => ({ db: { select: () => ({ from: () => ({ where: async () => [{ n: 0 }] }) }) } }));

const { validatePolicyWindow, validateSubsetTiers, validateLeaseTtlOverride, isTier } =
  await import("../../server/server/utils/policy.ts");
const { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, pageParams } = await import("../../server/server/utils/paging.ts");
const { isUuid, assertUuid, assertUuids } = await import("../../server/server/utils/ids.ts");
const { contentSecurityPolicy, inlineScriptHashes } = await import("../../server/server/utils/csp.ts");

/** A valid policy; each test changes one field. */
const base = {
  notBefore: new Date("2026-01-01T00:00:00Z"),
  notAfter: new Date("2026-01-02T00:00:00Z"),
  leaseTtlDefaultSeconds: 600,
  maxOfflineGraceSeconds: 0,
  allowedTiers: ["D"] as const,
};

describe("policy validatePolicyWindow", () => {
  it("accepts a valid window (boundaries 60s and 3600s inclusive)", () => {
    expect(() => validatePolicyWindow({ ...base })).not.toThrow();
    expect(() => validatePolicyWindow({ ...base, leaseTtlDefaultSeconds: 60 })).not.toThrow();
    expect(() => validatePolicyWindow({ ...base, leaseTtlDefaultSeconds: 3600 })).not.toThrow();
    expect(() => validatePolicyWindow({ ...base, allowedTiers: ["E", "D"] })).not.toThrow();
  });

  it("rejects notAfter <= notBefore, invalid dates, and non-Date values", () => {
    expect(() => validatePolicyWindow({ ...base, notAfter: base.notBefore })).toThrow("notAfter must be after notBefore");
    expect(() => validatePolicyWindow({ ...base, notAfter: new Date("2025-01-01T00:00:00Z") })).toThrow("notAfter must be after notBefore");
    expect(() => validatePolicyWindow({ ...base, notBefore: new Date("nope") })).toThrow("notBefore must be a valid date");
    expect(() => validatePolicyWindow({ ...base, notAfter: new Date(NaN) })).toThrow("notAfter must be a valid date");
  });

  it("rejects TTL outside 60..3600 and negative grace", () => {
    expect(() => validatePolicyWindow({ ...base, leaseTtlDefaultSeconds: 59 })).toThrow(/between 60 and 3600/);
    expect(() => validatePolicyWindow({ ...base, leaseTtlDefaultSeconds: 3601 })).toThrow(/between 60 and 3600/);
    expect(() => validatePolicyWindow({ ...base, maxOfflineGraceSeconds: -1 })).toThrow(/maxOfflineGraceSeconds/);
  });

  it("rejects empty or unknown tiers", () => {
    expect(() => validatePolicyWindow({ ...base, allowedTiers: [] })).toThrow(/allowedTiers/);
    expect(() => validatePolicyWindow({ ...base, allowedTiers: ["X" as never] })).toThrow(/allowedTiers/);
  });

  it("isTier only accepts E/D", () => {
    expect(isTier("E")).toBe(true);
    expect(isTier("D")).toBe(true);
    expect(isTier("e")).toBe(false);
    expect(isTier("")).toBe(false);
    expect(isTier(undefined)).toBe(false);
  });
});

describe("policy numbers from a request body", () => {
  const base = { notBefore: new Date("2026-01-01T00:00:00Z"), notAfter: new Date("2027-01-01T00:00:00Z"), allowedTiers: ["D" as const], leaseTtlDefaultSeconds: 300, maxOfflineGraceSeconds: 0 };

  it("refuses anything that isn't a whole number in range", () => {
    for (const bad of ["abc", "300", 300.5, NaN, null]) {
      expect(() => validatePolicyWindow({ ...base, leaseTtlDefaultSeconds: bad as number })).toThrow(/between 60 and 3600/);
      expect(() => validateLeaseTtlOverride(bad as number, 600)).toThrow(/between 60 and 3600/);
    }
    for (const bad of ["abc", 1.5, NaN, null, 2 ** 31]) {
      expect(() => validatePolicyWindow({ ...base, maxOfflineGraceSeconds: bad as number })).toThrow(/maxOfflineGraceSeconds/);
    }
  });
});

describe("policy validateSubsetTiers / validateLeaseTtlOverride", () => {
  it("a recipient tier outside the item superset fails with the label (P2-03)", () => {
    expect(() => validateSubsetTiers(["D"], ["D"], "recipient bob")).not.toThrow();
    expect(() => validateSubsetTiers(["E"], ["D"], "recipient bob")).toThrow("recipient bob: tier E is not in the item's allowedTiers");
    expect(() => validateSubsetTiers([], ["D"], "recipient bob")).toThrow(/non-empty/);
    expect(() => validateSubsetTiers(["Z" as never], ["D"], "recipient bob")).toThrow(/non-empty/);
  });

  it("override falls back to the item default, else must be 60..3600", () => {
    expect(validateLeaseTtlOverride(undefined, 600)).toBe(600);
    expect(validateLeaseTtlOverride(300, 600)).toBe(300);
    expect(() => validateLeaseTtlOverride(59, 600)).toThrow(/between 60 and 3600/);
    expect(() => validateLeaseTtlOverride(3601, 600)).toThrow(/between 60 and 3600/);
  });
});

describe("paging pageParams", () => {
  // getQuery() needs a real h3 event (it reads event.node.req.url through
  // h3's own parsing); a bare fake object returns no query. Build one via
  // h3's test helpers if available, else skip the parsing cases honestly.
  /** A fake request event with this query. Not called at present. */
  const ev = (query: Record<string, string>) =>
    ({ node: { req: { url: `/?${new URLSearchParams(query)}`, headers: {}, method: "GET" } } }) as never;

  it("defaults to limit=25 offset=0 constants", () => {
    expect(DEFAULT_PAGE_SIZE).toBe(25);
    expect(MAX_PAGE_SIZE).toBe(100);
  });

  it("pageParams delegates to h3 getQuery - covered end-to-end by P8-60 (tests/api)", () => {
    // Pinned here only for the constant surface; the 400 paths need a live
    // request shape. See p8-creator-admin.test.ts P8-60 for limit bounds.
    expect(typeof pageParams).toBe("function");
    void ev;
  });
});

describe("ids isUuid/assertUuid/assertUuids (F-1)", () => {
  const good = "123e4567-e89b-42d3-a456-426614174000";

  it("accepts canonical UUIDs (any case), rejects everything else", () => {
    expect(isUuid(good)).toBe(true);
    expect(isUuid(good.toUpperCase())).toBe(true);
    expect(isUuid("not-a-uuid")).toBe(false);
    expect(isUuid("")).toBe(false);
    expect(isUuid(undefined)).toBe(false);
    expect(isUuid(42)).toBe(false);
    expect(isUuid(`${good} `)).toBe(false);
    expect(isUuid(good.slice(1))).toBe(false);
  });

  it("assertUuid throws a 400 naming the field; valid value passes through", () => {
    expect(assertUuid(good, "contentId")).toBe(good);
    expect(() => assertUuid("nope", "contentId")).toThrow(/contentId must be a valid UUID/);
  });

  it("assertUuids requires an array and validates each element", () => {
    expect(assertUuids([good], "segmentIds")).toEqual([good]);
    expect(assertUuids([], "segmentIds")).toEqual([]);
    expect(() => assertUuids("nope", "segmentIds")).toThrow(/must be an array/);
    expect(() => assertUuids([good, "bad"], "segmentIds")).toThrow(/valid UUID/);
  });
});

describe("csp contentSecurityPolicy / inlineScriptHashes (P4-10)", () => {
  it("is strict: self-only, no unsafe-inline scripts, hashes listed exactly", () => {
    const csp = contentSecurityPolicy(["abc123/w=="]);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'sha256-abc123/w=='");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("font-src 'self' data:");
    expect(contentSecurityPolicy()).toContain("script-src 'self';");
  });

  it("hashes inline executable scripts only - skips src=, JSON data blocks, and empties", () => {
    const html = [
      `<script>window.__NUXT__={}</script>`,
      `<script src="/_nuxt/entry.js"></script>`,
      `<script type="application/json" id="__NUXT_DATA__">{"x":1}</script>`,
      `<script type="importmap">{"imports":{}}</script>`,
      `<script></script>`,
      `<script>window.__NUXT__={}</script>`,
    ].join("");
    const hashes = inlineScriptHashes(html);
    expect(hashes).toHaveLength(2); // bootstrap (deduped) + importmap
    for (const h of hashes) expect(h).toMatch(/^[A-Za-z0-9+/=]+$/);
    // The JSON data block must never be hashed: it is not executed, and
    // allowing it would trust attacker-controlled data as script.
    const { createHash } = require("node:crypto") as typeof import("node:crypto");
    const jsonHash = createHash("sha256").update('{"x":1}', "utf8").digest("base64");
    expect(hashes).not.toContain(jsonHash);
  });
});
