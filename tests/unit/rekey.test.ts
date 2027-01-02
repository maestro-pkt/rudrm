/**
 * @module tests/unit/rekey.test
 * Who has moved off a user CA that is being replaced (utils/rekey.ts).
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { describe, expect, it } from "vitest";
import { movement, outgoing } from "../../server/server/utils/rekey.ts";

/** A people's CA on its way out, its successor, and a services CA that doesn't count. */
const cas = [
  { id: "users-g1", role: "users", state: "retiring" },
  { id: "users-g2", role: "users", state: "issuing" },
  { id: "services", role: "services", state: "retiring" },
];

describe("moving to a new user CA", () => {
  it("counts who holds a certificate of the new one, and names who doesn't", () => {
    expect(
      movement(
        [
          { email: "cat@x.test", issuers: ["users-g1"] },
          { email: "ann@x.test", issuers: ["users-g1", "users-g2"] },
          { email: "ben@x.test", issuers: ["users-g1"] },
          { email: "new@x.test", issuers: ["users-g2"] },
          { email: "none@x.test", issuers: [] },
        ],
        cas,
      ),
    ).toEqual([
      { issuer: "users-g1", moved: 1, waiting: ["ben@x.test", "cat@x.test"] },
    ]);
  });

  it("says nothing when no user CA is on its way out", () => {
    expect(
      movement(
        [{ email: "ann@x.test", issuers: ["users-g2"] }],
        [cas[1]!, cas[2]!],
      ),
    ).toEqual([]);
  });

  it("knows which certificates are on their way out: a user CA's that is retiring", () => {
    expect(outgoing("users-g1", cas)).toBe(true);
    expect(outgoing("users-g2", cas)).toBe(false);
    expect(outgoing("services", cas)).toBe(false);
    expect(outgoing("unknown", cas)).toBe(false);
  });
});
