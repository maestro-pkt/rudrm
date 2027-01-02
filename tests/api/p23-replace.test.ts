/**
 * @module tests/api/p23-replace.test
 * site/verify/test-plan.md phase 23: replacing an item's content with a new version. Nothing issued
 * or chosen on the old text may end up showing other text.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  aesGcmDecrypt,
  deviceKeyFor,
  deviceSigned,
  emails,
  http,
  lease,
  openEvents,
} from "../lib/drm.mjs";
import {
  createContent,
  deviceId,
  expectStatus,
  getJson,
  license,
  psql,
  sleep,
  type Who,
} from "./util";

const TEXT = ["one", "two", "three"];
const rules = [
  {
    tier: "D",
    canView: true,
    canShare: true,
    canClipWord: true,
    canClipOutlook: true,
    canRequestPrint: true,
  },
];

/** A new item of alice's with these paragraphs, addressed to bob. */
const make = (paragraphs = TEXT) =>
  createContent("alice", "text-basic.json", {
    title: `P23 replace ${Date.now()}`,
    text: paragraphs.join("\n\n"),
    allowedTiers: ["D"],
    policies: rules,
    recipients: [{ email: emails.bob(), allowedTiers: ["D"] }],
  });
const replace = (id: string, paragraphs: string[], who: Who = "alice") =>
  http(who, "PUT", `/api/content/${id}/body`, {
    contentType: "text",
    text: paragraphs.join("\n\n"),
  });
const segmentsOf = async (who: Who, id: string) =>
  (await getJson(who, `/api/content/${id}`)).segments as {
    id: string;
    segmentIndex: number;
  }[];

/** License and lease on all `who` can see. */
async function open(who: Who, id: string) {
  const lic = await license(who, id);
  expectStatus(lic, 200);
  const licenseId = (lic.data as any).licenseId as string;
  const l: any = await lease(
    who,
    licenseId,
    (await segmentsOf(who, id)).map((s) => s.id),
  );
  expect(l.status, l.error).toBe(200);
  return { ...l, licenseId };
}

describe("P23 a new version", () => {
  let dev: string;
  beforeAll(async () => {
    dev = await deviceId();
  });

  it("P23-50 is the creator's to send, keeps the type, and the same content changes nothing", async () => {
    const item = await make();
    expectStatus(await replace(item.id, ["x"], "bob"), 403);
    expectStatus(
      await http("alice", "PUT", `/api/content/${item.id}/body`, {
        contentType: "document",
        html: "<p>x</p>",
      }),
      400,
      "must stay",
    );
    expectStatus(await replace(randomUUID(), ["x"]), 404);
    const held = await open("bob", item.id);
    const same = await replace(item.id, TEXT);
    expectStatus(same, 200);
    expect(same.data).toMatchObject({
      version: 1,
      unchanged: true,
      revokedLicenses: [],
    });
    const again: any = await lease(
      "bob",
      held.licenseId,
      (await segmentsOf("bob", item.id)).map((s) => s.id),
    );
    expect(again.status, again.error).toBe(200);
  });

  it("P23-51 ends open copies, keeps unchanged paragraphs, and shows the new text", async () => {
    const item = await make();
    const held = await open("bob", item.id);
    const before = await segmentsOf("alice", item.id);
    const events = openEvents("bob");
    await events.ready;

    const res = await replace(item.id, ["one", "TWO", "three", "four"]);
    expectStatus(res, 200);
    expect(res.data).toMatchObject({
      version: 2,
      unchanged: false,
      segments: 4,
      keptSegments: 2,
    });
    expect((res.data as any).revokedLicenses).toContain(held.licenseId);
    await sleep(1000);
    events.close();
    expect(events.events.map((e: any) => e.type)).toEqual(
      expect.arrayContaining(["revoke", "content-updated"]),
    );

    const after = await segmentsOf("alice", item.id);
    expect(after.map((s) => s.segmentIndex)).toEqual([0, 1, 2, 3]);
    expect([after[0]!.id, after[2]!.id]).toEqual([
      before[0]!.id,
      before[2]!.id,
    ]);
    expect(after[1]!.id).not.toBe(before[1]!.id);
    const refused: any = await lease("bob", held.licenseId, [before[0]!.id]);
    expect(refused.status).toBe(401);
    expect((await getJson("alice", `/api/content/${item.id}`)).version).toBe(2);

    const row = async () =>
      (await getJson("alice", `/api/content/${item.id}/readers`)).readers[0];
    expect((await row()).openedThisVersion).toBe(false);
    const now = await open("bob", item.id);
    expect((await row()).openedThisVersion).toBe(true);
    const fresh = await http(
      "bob",
      "GET",
      `/api/segment/${after[1]!.id}?leaseId=${now.leaseId}`,
      undefined,
      { raw: true },
    );
    expectStatus(fresh, 200);
    expect(
      aesGcmDecrypt(
        now.deks.get(after[1]!.id),
        fresh.data as Buffer,
      ).toString(),
    ).toBe("TWO");
  });

  it("P23-52 a shared paragraph follows its text, and is revoked when the text changes", async () => {
    const [kept, changed] = [await make(), await make()];
    const shareOf = async (id: string, index: number) => {
      const res = await http("bob", "POST", "/api/share", {
        contentId: id,
        sharedToEmail: emails.carol(),
        tier: "D",
        range: { kind: "range", startIndex: index, endIndex: index },
      });
      expectStatus(res, 200);
      return (res.data as any).shareId as string;
    };
    await shareOf(kept.id, 2);
    const lost = await shareOf(changed.id, 1);
    const wanted = (await segmentsOf("carol", kept.id))[0]!.id;

    expectStatus(await replace(kept.id, ["new first", ...TEXT]), 200);
    expect(await segmentsOf("carol", kept.id)).toMatchObject([
      { id: wanted, segmentIndex: 3 },
    ]);
    await open("carol", kept.id);

    const res = await replace(changed.id, ["one", "TWO", "three"]);
    expect((res.data as any).revokedShares).toEqual([lost]);
    expectStatus(await license("carol", changed.id), 403);
  });

  it("P23-53 a Word copy asked for on the old version is refused", async () => {
    const item = await make();
    const grant = await http("bob", "POST", "/api/clip", {
      contentId: item.id,
      tier: "D",
      targetApp: "word",
      range: { kind: "range", startIndex: 1, endIndex: 1 },
    });
    expectStatus(grant, 200);
    expectStatus(await replace(item.id, ["new first", ...TEXT]), 200);
    const grantId = (grant.data as any).grantId;
    const fields = await deviceSigned(
      dev,
      deviceKeyFor(),
      `clip-redeem\n${grantId}`,
    );
    expectStatus(
      await http("bob", "POST", "/api/clip/redeem", { ...fields, grantId }),
      409,
      "newer version",
    );
  });

  it("P23-54 an email reference names its version, and an old one shows nothing", async () => {
    const item = await make();
    const copy = async () => {
      const res = await http("alice", "POST", "/api/clip", {
        contentId: item.id,
        tier: "D",
        targetApp: "outlook",
      });
      expectStatus(res, 200);
      return (res.data as any).ref as string;
    };
    const read = async (ref: string) => {
      const fields = await deviceSigned(
        dev,
        deviceKeyFor(),
        `clip-read\n${ref}`,
      );
      return http("bob", "POST", "/api/clip/read", { ...fields, ref });
    };
    const first = await copy();
    expect(first).toBe(`${item.id}:whole`);
    expectStatus(await read(first), 200);
    expectStatus(await replace(item.id, ["one", "TWO"]), 200);
    expectStatus(await read(first), 409, "another version");
    const second = await copy();
    expect(second).toBe(`${item.id}:v2:whole`);
    expectStatus(await read(second), 200);
  });

  it("P23-55 declines a print approved for the old text", async () => {
    const item = await make();
    expectStatus(
      await http("bob", "POST", "/api/print-requests", {
        contentId: item.id,
        justification: "x",
        clean: false,
      }),
      200,
    );
    const [request] = (
      await getJson("bob", `/api/print-requests?contentId=${item.id}`)
    ).outgoing;
    expectStatus(
      await http("alice", "POST", `/api/print-requests/${request.id}/decide`, {
        decision: "approve",
      }),
      200,
    );
    expectStatus(await replace(item.id, ["other"]), 200);
    expectStatus(
      await http("bob", "POST", `/api/print-requests/${request.id}/use`, {}),
      409,
    );
  });

  it("P23-56 deletes annotations on text that was replaced, and keeps the rest", async () => {
    const item = await make();
    const held = await open("bob", item.id);
    const ids = (await segmentsOf("bob", item.id)).map((s) => s.id);
    const note = (s: string) => ({
      k: "note",
      side: "l",
      color: "blue",
      text: "n",
      at: { s, o: 0 },
      dy: 0,
    });
    expectStatus(
      await http("bob", "POST", "/api/annotations", {
        leaseId: held.leaseId,
        put: [
          { id: randomUUID(), data: note(ids[0]!) },
          { id: randomUUID(), data: note(ids[1]!) },
        ],
        remove: [],
      }),
      200,
    );
    const count = () =>
      psql(
        `select count(*) from annotations a join annotation_layers l on l.id = a.layer_id where l.content_id = '${item.id}'`,
      );
    expect(count()).toBe("2");
    expectStatus(await replace(item.id, ["one", "TWO", "three"]), 200);
    expect(count()).toBe("1");
  });
});
