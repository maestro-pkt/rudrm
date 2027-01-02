/**
 * @module tests/api/p5-sharing-audit.test
 * site/verify/test-plan.md phase 5 - sharing + audit. text-basic.json gives Tier D
 * canShare (ranges) but not canShareWhole, and addresses bob for Tier D only.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { aesGcmDecrypt, fixture, http, lease, emails } from "../lib/drm.mjs";
import {
  createContent,
  dockerAvailable,
  expectStatus,
  getJson,
  license,
  psql,
} from "./util";

/** The fixture's text, one entry per segment. */
const paragraphs = (fixture("text-basic.json").text as string).split("\n\n");
/** The shared item. The tests build on each other: bob shares with carol, who re-shares. */
let content: Awaited<ReturnType<typeof createContent>>;
let segIds: string[]; // by segmentIndex

/**
 * Shares the item, on Tier D unless `body` says otherwise.
 * Called by: P5-02, P5-03, P5-04, P5-08 and P5-09.
 */
const share = (who: "alice" | "bob" | "carol", body: Record<string, unknown>) =>
  http(who, "POST", "/api/share", {
    contentId: content.id,
    tier: "D",
    ...body,
  });

beforeAll(async () => {
  content = await createContent("alice", "text-basic.json");
  const meta = await getJson("alice", `/api/content/${content.id}`);
  segIds = [...meta.segments]
    .sort((a: any, b: any) => a.segmentIndex - b.segmentIndex)
    .map((s: any) => s.id);
});

describe("P5 sharing", () => {
  it("P5-01 the directory lists other users, never the caller", async () => {
    const directoryEmails = (await getJson("bob", "/api/users/directory")).map(
      (u: any) => u.email,
    );
    expect(directoryEmails).toEqual(
      expect.arrayContaining([emails.alice(), emails.carol()]),
    );
    expect(directoryEmails).not.toContain(emails.bob());
  });

  it("P5-02 bob can't share the whole item (tier D has no canShareWhole)", async () => {
    expectStatus(
      await share("bob", {
        sharedToEmail: emails.carol(),
        range: { kind: "whole" },
      }),
      403,
      "sharing the whole item is not permitted for this tier",
    );
  });

  it("P5-03 bob can't share at a tier he doesn't have", async () => {
    expectStatus(
      await share("bob", {
        sharedToEmail: emails.carol(),
        tier: "E",
        range: { kind: "range", startIndex: 0, endIndex: 1 },
      }),
      403,
      "tier E is not available to you for this content",
    );
  });

  it("P5-04 bob shares paragraphs 0-1 with a note", async () => {
    expectStatus(
      await share("bob", {
        sharedToEmail: emails.carol(),
        contextNote: "Carol - see the first two paragraphs",
        range: { kind: "range", startIndex: 0, endIndex: 1 },
      }),
      200,
    );
  });

  it("P5-05 carol's inbox shows it, active, with range and note", async () => {
    const entry = (await getJson("carol", "/api/shares/inbox")).rows.find(
      (s: any) => s.contentId === content.id,
    );
    expect(entry).toMatchObject({
      status: "active",
      sourceRangeKind: "range",
      sourceRangeStart: 0,
      sourceRangeEnd: 1,
      contextNote: "Carol - see the first two paragraphs",
    });
  });

  it("P5-06 carol can view paragraphs 0-1 via the share", async () => {
    expect(
      (await getJson("carol", `/api/content/${content.id}`)).accessVia,
    ).toBe("share");
    const lic = await license("carol", content.id);
    expectStatus(lic, 200);
    const l = await lease("carol", lic.data.licenseId, segIds.slice(0, 2));
    expect(l.error).toBeUndefined();
    for (const i of [0, 1]) {
      const res = await http(
        "carol",
        "GET",
        `/api/segment/${segIds[i]}?leaseId=${l.leaseId}`,
        undefined,
        { raw: true },
      );
      expect(
        aesGcmDecrypt(l.deks.get(segIds[i]), res.data).toString("utf8"),
      ).toBe(paragraphs[i]);
    }
  });

  it("P5-07 the range is enforced at lease time", async () => {
    const lic = (await license("carol", content.id)).data.licenseId;
    const l = await lease("carol", lic, segIds);
    expect(l.status).toBe(403);
    expect(l.error).toContain("segment is outside the shared range");
  });

  it("P5-08 carol can't re-share beyond her range", async () => {
    expectStatus(
      await share("carol", {
        sharedToEmail: emails.alice(),
        range: { kind: "range", startIndex: 0, endIndex: 2 },
      }),
      403,
      "you can't re-share outside the range you were given",
    );
  });

  it("P5-09 carol can re-share inside her range", async () => {
    expectStatus(
      await share("carol", {
        sharedToEmail: emails.alice(),
        range: { kind: "range", startIndex: 1, endIndex: 1 },
      }),
      200,
    );
  });
});

describe("P5 audit chain", () => {
  it("P5-10 the chain verifies", async () => {
    expect(await getJson("alice", "/api/admin/audit/verify")).toMatchObject({
      ok: true,
    });
  });

  it.skipIf(!dockerAvailable())(
    "P5-11/P5-12 tampering is caught at the exact row, and undoing it heals the chain",
    async () => {
      const id = psql(
        "select min(id) from audit_log where event_type='share.created'",
      );
      expect(id).not.toBe("");
      psql(
        `update audit_log set detail = detail || '{"tampered": true}' where id = ${id}`,
      );
      try {
        const broken = await http("alice", "GET", "/api/admin/audit/verify");
        // Known issue 3 in the test plan: still HTTP 200, the body says it's broken.
        expect(broken.status).toBe(200);
        expect(broken.data).toMatchObject({
          ok: false,
          brokenAtId: Number(id),
          reason: "hash mismatch",
        });
      } finally {
        psql(
          `update audit_log set detail = detail - 'tampered' where id = ${id}`,
        );
      }
      expect(await getJson("alice", "/api/admin/audit/verify")).toMatchObject({
        ok: true,
      });
    },
  );
});
