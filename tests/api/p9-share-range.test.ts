// A share's range is validated before any policy check, like POST /api/clip
// (found by the automated review of the initial commit). Before, a range of
// an unknown kind skipped both rights checks and failed only at the database
// enum, as a 500; fractional indices did the same.
import { beforeAll, describe, it } from "vitest";
import { http } from "../lib/drm.mjs";
import { createContent, expectStatus } from "./util";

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
        contentId, sharedToEmail: "carol@pq-drm.test", tier: "D", range,
      });
      expectStatus(r, 400, "range");
    });
  }

  it("P9-43 a well-formed range still works", async () => {
    const r = await http("bob", "POST", "/api/share", {
      contentId, sharedToEmail: "carol@pq-drm.test", tier: "D", range: { kind: "range", startIndex: 0, endIndex: 1 },
    });
    expectStatus(r, 200);
  });
});
