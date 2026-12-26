/**
 * @module tests/api/p5-inbox.test
 * site/verify/test-plan.md phase 5: what a recipient can find and open.
 * P5-13: someone holding a snippet share is shown only the segments it
 * covers, so the viewer leases just those (before, it leased all of them and
 * got "segment is outside the shared range"). P5-14: items addressed to you
 * are listed in the inbox (before, only shares were; addressed items opened
 * only from their ID).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { http, lease, emails} from "../lib/drm.mjs";
import { createContent, expectStatus, getJson, license } from "./util";

/** alice's item: addressed to bob, who shares paragraphs 2 and 3 with carol. */
let item: Awaited<ReturnType<typeof createContent>>;

describe("P5 recipient view", () => {
  beforeAll(async () => {
    item = await createContent("alice", "text-basic.json", { title: `P5-13 snippet ${Date.now()}` }); // bob, tier D, 4 paragraphs
    expectStatus(await http("bob", "POST", "/api/share", {
      contentId: item.id, sharedToEmail: emails.carol(), tier: "D",
      range: { kind: "range", startIndex: 1, endIndex: 2 }, contextNote: "paragraphs 2 and 3",
    }), 200);
  });

  it("P5-13 a snippet holder's metadata lists only the shared segments, and leasing exactly those works", async () => {
    const meta = await getJson("carol", `/api/content/${item.id}`);
    expect(meta.segments.map((s: any) => s.segmentIndex).sort()).toEqual([1, 2]);
    expect(meta.yourShareRange).toEqual({ kind: "range", startIndex: 1, endIndex: 2 });
    const lic = await license("carol", item.id, "D");
    expectStatus(lic, 200);
    const l: any = await lease("carol", (lic.data as any).licenseId, meta.segments.map((s: any) => s.id));
    expect(l.status).toBe(200);
    // The creator and an addressed recipient still see every segment.
    expect((await getJson("alice", `/api/content/${item.id}`)).segments).toHaveLength(4);
    expect((await getJson("bob", `/api/content/${item.id}`)).segments).toHaveLength(4);
  });

  it("P5-14 items addressed to you are listed under Sent to you, with who sent them; shares and other people's items aren't", async () => {
    const bob = (await getJson("bob", "/api/content/received")).rows;
    const row = bob.find((r: any) => r.contentId === item.id);
    expect(row).toMatchObject({
      title: expect.stringContaining("P5-13 snippet"),
      fromEmail: emails.alice(),
      allowedTiers: ["D"],
      status: "active",
    });
    expect(row.fromName).toBeTruthy();
    // carol only holds a share: it's in her share inbox, not her received list.
    expect((await getJson("carol", "/api/content/received")).rows.some((r: any) => r.contentId === item.id)).toBe(false);
    expect((await getJson("carol", "/api/shares/inbox")).rows.some((r: any) => r.contentId === item.id)).toBe(true);
    // alice made it; it isn't "sent to" her.
    expect((await getJson("alice", "/api/content/received")).rows.some((r: any) => r.contentId === item.id)).toBe(false);
    // No client cert, no list.
    expectStatus(await http("none", "GET", "/api/content/received"), 401);
  });
});
