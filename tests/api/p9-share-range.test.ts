/**
 * @module tests/api/p9-share-range.test
 * A share's range is validated before any policy check, like POST /api/clip
 * (found by the automated review of the initial commit). Before, a range of
 * an unknown kind skipped both rights checks and failed only at the database
 * enum, as a 500; fractional indices did the same.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { beforeAll, describe, it } from "vitest";
import { http, emails} from "../lib/drm.mjs";
import { createContent, expectStatus } from "./util";

/** alice's item, which bob may share in part. */
let contentId = "";

describe("P9 share range validation", () => {
  beforeAll(async () => {
    contentId = (await createContent("alice", "text-basic.json")).id; // bob: tier D, canShare, not canShareWhole
  });

  for (const [label, range] of [
    ["unknown kind", { kind: "bogus" }],
    ["fractional index", { kind: "range", startIndex: 0.5, endIndex: 1 }],
    ["string index", { kind: "range", startIndex: "0", endIndex: 1 }],
    ["negative index", { kind: "range", startIndex: -1, endIndex: 1 }],
    ["missing index", { kind: "range", startIndex: 0 }],
    ["not an object", "whole"],
  ] as const) {
    it(`P9-43 a malformed range is a 400 before any rights check: ${label}`, async () => {
      const r = await http("bob", "POST", "/api/share", {
        contentId, sharedToEmail: emails.carol(), tier: "D", range,
      });
      expectStatus(r, 400, "range");
    });
  }

  it("P9-43 a well-formed range still works", async () => {
    const r = await http("bob", "POST", "/api/share", {
      contentId, sharedToEmail: emails.carol(), tier: "D", range: { kind: "range", startIndex: 0, endIndex: 1 },
    });
    expectStatus(r, 200);
  });

  it("P9-44 an address is matched whatever its letters' case", async () => {
    const r = await http("alice", "POST", "/api/share", {
      contentId, sharedToEmail: ` ${emails.carol().toUpperCase()} `, tier: "D", range: { kind: "range", startIndex: 0, endIndex: 0 },
    });
    expectStatus(r, 200);
  });
});
