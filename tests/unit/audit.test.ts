/**
 * @module tests/unit/audit.test
 * Phase 1 unit tests: server/server/utils/audit.ts pure core (T-13).
 * The load-bearing invariant is the jsonb trap (audit.ts header): Postgres
 * reorders jsonb keys on SELECT, so canonicalJson must sort recursively or
 * verifyAuditChain false-positives on honest rows. Integration coverage:
 * P5-10/P8-19/P9-42 in tests/api/.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { describe, expect, it, vi } from "vitest";

// Mock the DB/metrics edges before importing the util (vi.mock is hoisted). Static
// imports would evaluate audit.ts (and its Pool) first, so import lazily.
vi.mock("../../server/server/db/index.ts", () => ({
  db: {
    transaction: async (fn: (t: unknown) => unknown) => fn({}),
    select: () => ({ from: () => ({ orderBy: async () => [] }) }),
  },
}));
vi.mock("../../server/server/utils/metrics.ts", () => ({
  metrics: () => ({ auditEvents: { inc: () => {} } }),
  timed: (_op: string, fn: () => unknown) => fn(),
}));

const { canonicalJson, rowHash, GENESIS_HASH } =
  await import("../../server/server/utils/audit.ts");

describe("audit canonicalJson (T-13 jsonb trap)", () => {
  it("sorts object keys recursively, so key insertion order never changes the hash input", () => {
    const a = canonicalJson({
      b: 1,
      a: { d: 4, c: 3 },
      list: [{ z: 1, y: 2 }],
    });
    const b = canonicalJson({
      a: { c: 3, d: 4 },
      list: [{ y: 2, z: 1 }],
      b: 1,
    });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"c":3,"d":4},"b":1,"list":[{"y":2,"z":1}]}');
  });

  it("ignores undefined fields, which jsonb never stores", () => {
    const written = {
      deviceId: "d",
      identity: undefined,
      nested: { x: undefined, y: 1 },
    };
    expect(canonicalJson(written)).toBe(
      canonicalJson(JSON.parse(JSON.stringify(written))),
    );
  });

  it("keeps array order (arrays are ordered in jsonb; objects inside them still sort)", () => {
    expect(canonicalJson([3, 1, 2])).toBe("[3,1,2]");
    expect(canonicalJson([{ b: 1, a: 2 }, { a: 9 }])).toBe(
      '[{"a":2,"b":1},{"a":9}]',
    );
  });

  it("handles primitives exactly like JSON.stringify", () => {
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson("x")).toBe('"x"');
    expect(canonicalJson(42)).toBe("42");
    expect(canonicalJson(true)).toBe("true");
  });

  it("escapes strings and keys as JSON", () => {
    expect(canonicalJson({ 'a"b': "line\nbreak" })).toBe(
      '{"a\\"b":"line\\nbreak"}',
    );
  });
});

describe("audit rowHash / GENESIS_HASH", () => {
  const row = {
    eventType: "user.created",
    actorUserId: "u1",
    contentId: null,
    detail: { email: "a@b.test" },
    prevHash: GENESIS_HASH,
  };

  it("is deterministic and 64-hex", () => {
    expect(rowHash(row)).toMatch(/^[0-9a-f]{64}$/);
    expect(rowHash({ ...row })).toBe(rowHash(row));
  });

  it("changes when any hashed field changes (incl. prevHash chaining)", () => {
    const base = rowHash(row);
    expect(rowHash({ ...row, eventType: "user.deleted" })).not.toBe(base);
    expect(rowHash({ ...row, actorUserId: "u2" })).not.toBe(base);
    expect(rowHash({ ...row, contentId: "c1" })).not.toBe(base);
    expect(rowHash({ ...row, detail: { email: "other@b.test" } })).not.toBe(
      base,
    );
    expect(rowHash({ ...row, prevHash: "f".repeat(64) })).not.toBe(base);
  });

  it("is key-order independent in detail (Postgres jsonb reordering)", () => {
    const r1 = rowHash({ ...row, detail: { a: 1, b: 2 } });
    const r2 = rowHash({ ...row, detail: { b: 2, a: 1 } });
    expect(r1).toBe(r2);
  });

  it("GENESIS_HASH is 64 zeroes", () => {
    expect(GENESIS_HASH).toBe("0".repeat(64));
  });
});
