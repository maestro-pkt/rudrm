// Threat model T-46: switching a right off takes back what was already given
// under it. Before 2026-12-23 a policy edit only revoked access whose person or
// tier was gone, so an existing clip kept renewing after "Clip to Word" went
// off, and a share outlived the right to share.
import { beforeAll, describe, expect, it } from "vitest";
import { clipLease, deviceKeyFor, deviceSigned, emails, http, lease, openEvents } from "../lib/drm.mjs";
import { createContent, deviceId, expectStatus, getJson, license, psql } from "./util";

type Person = "bob" | "carol";
const rights = (off: Record<string, boolean> = {}) => [
  { tier: "D", canView: true, canClipWord: true, canClipPpt: true, canShare: true, canShareWhole: true, ...off },
];
const WHOLE = { kind: "whole" };
const part = (startIndex: number, endIndex: number) => ({ kind: "range", startIndex, endIndex });

const makeItem = () =>
  createContent("alice", "text-basic.json", {
    allowedTiers: ["D"],
    policies: rights(),
    recipients: [{ email: emails.bob(), allowedTiers: ["D"] }],
  });

async function edit(id: string, body: Record<string, unknown>) {
  const res = await http("alice", "PATCH", `/api/content/${id}`, body);
  expectStatus(res, 200);
  return res.data as { revokedLicenses: string[]; revokedShares: string[] };
}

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
});
