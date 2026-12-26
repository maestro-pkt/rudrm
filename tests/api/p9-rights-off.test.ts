/**
 * @module tests/api/p9-rights-off.test
 * Threat model T-46: switching a right off takes back what was already given
 * under it. Before 2026-12-23 a policy edit only revoked access whose person or
 * tier was gone, so an existing clip kept renewing after "Clip to Word" went
 * off, and a share outlived the right to share.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { spawn } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { clipLease, CONTAINERS, deviceKeyFor, deviceSigned, emails, http, lease, openEvents } from "../lib/drm.mjs";
import { createContent, deviceId, expectStatus, getJson, license, psql } from "./util";

/** Those whom things are shared with. */
type Person = "bob" | "carol";
/**
 * Tier D with every right on, except those changed by `off`.
 * Called by: makeItem(), P9-108, P9-110, P9-111, P9-113 and P9-115.
 */
const rights = (off: Record<string, boolean> = {}) => [
  { tier: "D", canView: true, canClipWord: true, canClipPpt: true, canShare: true, canShareWhole: true, ...off },
];
/** The range of a whole item. */
const WHOLE = { kind: "whole" };
/**
 * The range of some segments, both ends included.
 * Called by: P9-110, P9-112 and P9-115.
 */
const part = (startIndex: number, endIndex: number) => ({ kind: "range", startIndex, endIndex });

/**
 * An item with every right on, addressed to bob on Tier D.
 * Called by: P9-108, P9-109, P9-110, P9-111, P9-112 and other tests here.
 */
const makeItem = () =>
  createContent("alice", "text-basic.json", {
    allowedTiers: ["D"],
    policies: rights(),
    recipients: [{ email: emails.bob(), allowedTiers: ["D"] }],
  });

/**
 * Edits alice's item; returns what that revoked.
 * Called by: P9-108, P9-110, P9-111, P9-112, P9-113 and other tests here.
 */
async function edit(id: string, body: Record<string, unknown>) {
  const res = await http("alice", "PATCH", `/api/content/${id}`, body);
  expectStatus(res, 200);
  return res.data as { revokedLicenses: string[]; revokedShares: string[] };
}

/**
 * Shares an item on Tier D; returns the share's id.
 * Called by: P9-110, P9-112, P9-113, P9-114 and P9-115.
 */
async function share(from: "alice" | "bob", to: Person, contentId: string, range: object): Promise<string> {
  const res = await http(from, "POST", "/api/share", { contentId, sharedToEmail: emails[to](), tier: "D", range });
  expectStatus(res, 200);
  return res.data.shareId;
}

describe("P9 switching a right off", () => {
  let dev = "";
  beforeAll(async () => {
    dev = await deviceId();
  });

  /**
   * bob clips the whole item to an app.
   * Called by: P9-108, P9-109 and P9-113.
   *
   * @returns the clip license's id, and `renew`, which asks for a lease on it.
   */
  async function clip(contentId: string, targetApp: "word" | "ppt") {
    const grant = await http("bob", "POST", "/api/clip", { contentId, tier: "D", targetApp, range: WHOLE });
    expectStatus(grant, 200);
    const { grantId } = grant.data;
    const fields = await deviceSigned(dev, deviceKeyFor(), `clip-redeem\n${grantId}`);
    const res = await http("bob", "POST", "/api/clip/redeem", { ...fields, grantId });
    expectStatus(res, 200);
    const segmentIds = res.data.segments.map((s: any) => s.segmentId);
    return {
      licenseId: res.data.licenseId as string,
      renew: () => clipLease(dev, deviceKeyFor(), res.data.licenseId, segmentIds, undefined, "bob") as Promise<any>,
    };
  }

  it("P9-108 clipping to one app: its clips are revoked, another app's clips and the view are not", async () => {
    const item = await makeItem();
    const view = await license("bob", item.id);
    expectStatus(view, 200);
    const word = await clip(item.id, "word");
    const ppt = await clip(item.id, "ppt");
    expect((await word.renew()).error).toBeUndefined();

    const out = await edit(item.id, { policies: rights({ canClipWord: false }) });
    expect(out.revokedLicenses).toEqual([word.licenseId]);
    expect((await word.renew()).error).toMatch(/401 license revoked/);
    expect((await ppt.renew()).error).toBeUndefined();
  });

  it("P9-109 the clip lease checks the app's right itself, not only the revocation", async () => {
    const item = await makeItem();
    const word = await clip(item.id, "word");
    psql(`update policies set can_clip_word = false where content_id = '${item.id}'`);
    expect((await word.renew()).error).toMatch(/403 .*no longer allows clipping to word/);
  });

  it("P9-110 sharing: recipients' shares of that kind end, with their licenses; the creator's own stay", async () => {
    const item = await makeItem();
    const whole = await share("bob", "carol", item.id, WHOLE);
    const carol = await license("carol", item.id);
    expectStatus(carol, 200);

    // Snippet sharing off: a whole-item share doesn't depend on it.
    expect((await edit(item.id, { policies: rights({ canShare: false }) })).revokedShares).toEqual([]);
    const out = await edit(item.id, { policies: rights({ canShareWhole: false }) });
    expect(out.revokedShares).toEqual([whole]);
    expect(out.revokedLicenses).toEqual([carol.data.licenseId]);
    expectStatus(await license("carol", item.id), 403);

    const snippet = await share("bob", "carol", item.id, part(0, 0));
    expect((await edit(item.id, { policies: rights({ canShare: false }) })).revokedShares).toEqual([snippet]);

    const other = await makeItem();
    await share("alice", "carol", other.id, WHOLE);
    const kept = await edit(other.id, { policies: rights({ canShare: false, canShareWhole: false }) });
    expect(kept.revokedShares).toEqual([]);
    expectStatus(await license("carol", other.id), 200);
  });

  it("P9-111 viewing: live licenses are revoked and pushed, not left to the next lease", async () => {
    const item = await makeItem();
    const lic = await license("bob", item.id);
    expectStatus(lic, 200);
    const events = openEvents("bob");
    try {
      expect(await events.ready).toBe(200);
      await events.next("ready");
      const out = await edit(item.id, { policies: rights({ canView: false }) });
      expect(out.revokedLicenses).toEqual([lic.data.licenseId]);
      expect(((await events.next("revoke")) as any).json.licenseId).toBe(lic.data.licenseId);
    } finally {
      events.close();
    }
  });

  it("P9-112 a sharer cut back to a snippet: their wider share ends, one inside the snippet stays", async () => {
    const wide = await makeItem();
    const whole = await share("bob", "carol", wide.id, WHOLE);
    await share("alice", "bob", wide.id, part(0, 0));
    expect((await edit(wide.id, { recipients: [] })).revokedShares).toEqual([whole]);
    expectStatus(await http("carol", "GET", `/api/content/${wide.id}`), 403);

    const inside = await makeItem();
    await share("bob", "carol", inside.id, part(0, 0));
    await share("alice", "bob", inside.id, part(0, 1));
    expect((await edit(inside.id, { recipients: [] })).revokedShares).toEqual([]);
  });

  it("P9-113 an edit that removes no right revokes nothing", async () => {
    const item = await makeItem();
    const word = await clip(item.id, "word");
    await share("bob", "carol", item.id, WHOLE);
    const lic = await license("carol", item.id);
    expectStatus(lic, 200);
    expect(await edit(item.id, { title: "renamed", policies: rights() })).toMatchObject({ revokedLicenses: [], revokedShares: [] });
    expect((await word.renew()).error).toBeUndefined();
    const segs = (await getJson("carol", `/api/content/${item.id}`)).segments.map((s: any) => s.id);
    expect((await lease("carol", lic.data.licenseId, segs)).error).toBeUndefined();
  });

  it("P9-114 two people sharing with each other can't keep access alive once the source is gone", async () => {
    const item = await makeItem();
    const there = await share("bob", "carol", item.id, WHOLE);
    const back = await share("carol", "bob", item.id, WHOLE);
    const out = await edit(item.id, { recipients: [] });
    expect([...out.revokedShares].sort()).toEqual([there, back].sort());
    expectStatus(await license("bob", item.id), 403);
    expectStatus(await license("carol", item.id), 403);
  });

  it("P9-115 a newer, narrower share to a sharer doesn't end what their wider one allows", async () => {
    const item = await createContent("alice", "text-basic.json", { allowedTiers: ["D"], policies: rights(), recipients: [] });
    await share("alice", "bob", item.id, WHOLE);
    await share("bob", "carol", item.id, WHOLE);
    await share("carol", "bob", item.id, part(0, 0));
    expect((await edit(item.id, { title: "renamed" })).revokedShares).toEqual([]);
  });

  it("P9-116 a share made while an edit is being saved waits for it and follows the new rules", async () => {
    const item = await makeItem();
    // Stands in for a slow PATCH: the item's row is locked and sharing goes off.
    const sql = `begin; update content set updated_at = now() where id = '${item.id}';
      update policies set can_share_whole = false where content_id = '${item.id}';
      \\echo locked
      select pg_sleep(2); commit;`;
    const edit = spawn("docker", ["exec", "-i", CONTAINERS.postgres, "psql", "-U", "drm", "-d", "drm", "-v", "ON_ERROR_STOP=1"]);
    const done = new Promise<number | null>((resolve) => edit.on("close", resolve));
    const locked = new Promise<void>((resolve) => edit.stdout.on("data", (d) => String(d).includes("locked") && resolve()));
    // psql reads a backslash command only at the start of a line.
    edit.stdin.end(sql.replace(/^ +/gm, ""));
    await Promise.race([locked, done.then((code) => Promise.reject(new Error(`psql ended early (${code})`)))]);
    const res = await http("bob", "POST", "/api/share", { contentId: item.id, sharedToEmail: emails.carol(), tier: "D", range: WHOLE });
    expect(await done).toBe(0);
    expectStatus(res, 403, "sharing the whole item is not permitted");
  });

  it("P9-117 a refused redemption leaves the grant unspent; a share cut back since the grant refuses it", async () => {
    const item = await makeItem();
    const shareId = await share("bob", "carol", item.id, WHOLE);
    const grant = await http("carol", "POST", "/api/clip", { contentId: item.id, tier: "D", targetApp: "word", range: WHOLE });
    expectStatus(grant, 200);
    const { grantId } = grant.data;
    const redeem = async () =>
      http("carol", "POST", "/api/clip/redeem", { ...(await deviceSigned(dev, deviceKeyFor(), `clip-redeem\n${grantId}`)), grantId });

    psql(`update shares set source_range_kind = 'range', source_range_start = 0, source_range_end = 0 where id = '${shareId}'`);
    expectStatus(await redeem(), 403, "outside the shared range");
    psql(`update shares set source_range_kind = 'whole', source_range_start = null, source_range_end = null where id = '${shareId}'`);
    psql(`update policies set can_clip_word = false where content_id = '${item.id}'`);
    expectStatus(await redeem(), 403, "no longer allows clipping");
    psql(`update policies set can_clip_word = true where content_id = '${item.id}'`);
    expectStatus(await redeem(), 200);
    expectStatus(await redeem(), 409);
  });
});
