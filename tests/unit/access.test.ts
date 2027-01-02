/**
 * @module tests/unit/access.test
 * server/utils/access.ts and extensions.ts against a real schema (unit/pg.ts): who may open an item,
 * that a share is never broader than its source, and that an extension moves only the access it was
 * approved for (T-22). Integration coverage: tests/api/p5-*.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { eq } from "../../server/node_modules/drizzle-orm/index.js";
import {
  address,
  db,
  inHours,
  makeContent,
  makeUser,
  schema,
  share,
} from "./pg.ts";

vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));

const { getEffectiveAccess, liveShares } =
  await import("../../server/server/utils/access.ts");
const ext = await import("../../server/server/utils/extensions.ts");

/** An item with one addressed recipient who may share. */
async function setup(
  rights: { canShare?: boolean; canShareWhole?: boolean } = {
    canShare: true,
    canShareWhole: true,
  },
) {
  const [creator, alice, bob, carol] = await Promise.all([
    makeUser(),
    makeUser(),
    makeUser(),
    makeUser(),
  ]);
  const item = await makeContent(creator.id, {}, rights);
  await address(item.id, alice.id, creator.id);
  return { creator, alice, bob, carol, item };
}

const range = (start: number, end: number) => ({
  sourceRangeKind: "range" as const,
  sourceRangeStart: start,
  sourceRangeEnd: end,
});

describe("getEffectiveAccess", () => {
  it("gives the creator every tier of the item", async () => {
    const { creator, item } = await setup();
    expect(await getEffectiveAccess(item, creator.id)).toEqual({
      via: "creator",
      allowedTiers: ["D", "E"],
    });
  });

  it("gives a recipient their own tiers and lease time, not the item's", async () => {
    const { creator, bob, item } = await setup();
    await address(item.id, bob.id, creator.id, {
      allowedTiers: ["E"],
      leaseTtlOverrideSeconds: 60,
    });
    expect(await getEffectiveAccess(item, bob.id)).toEqual({
      via: "recipient",
      allowedTiers: ["E"],
      leaseTtlOverrideSeconds: 60,
    });
  });

  it("refuses a stranger", async () => {
    const { carol, item } = await setup();
    expect(await getEffectiveAccess(item, carol.id)).toBeNull();
  });

  it("refuses everyone, the creator too, once the item is deleted", async () => {
    const { creator, alice, item } = await setup();
    const deleted = { ...item, deletedAt: new Date() };
    expect(await getEffectiveAccess(deleted, creator.id)).toBeNull();
    expect(await getEffectiveAccess(deleted, alice.id)).toBeNull();
  });

  it("gives a share holder only the shared tier, range and end", async () => {
    const { alice, bob, item } = await setup();
    const made = await share(item.id, alice.id, bob.id, range(2, 4));
    expect(await getEffectiveAccess(item, bob.id)).toEqual({
      via: "share",
      allowedTiers: ["D"],
      shareRange: { kind: "range", startIndex: 2, endIndex: 4 },
      shareNotAfter: made.notAfter,
      shareId: made.id,
    });
  });

  it("refuses a share that has expired or been revoked", async () => {
    const { alice, bob, carol, item } = await setup();
    await share(item.id, alice.id, bob.id, { notAfter: inHours(-1) });
    await share(item.id, alice.id, carol.id, { revokedAt: new Date() });
    expect(await getEffectiveAccess(item, bob.id)).toBeNull();
    expect(await getEffectiveAccess(item, carol.id)).toBeNull();
  });
});

describe("liveShares: a share is never broader than its source", () => {
  it("drops a share whose sharer lost the right to share that way", async () => {
    const { alice, bob, carol, item } = await setup({
      canShare: true,
      canShareWhole: false,
    });
    await share(item.id, alice.id, bob.id);
    await share(item.id, alice.id, carol.id, range(0, 1));
    const { standing, fallen } = await liveShares(item);
    expect(standing.map((s) => s.sharedTo)).toEqual([carol.id]);
    expect(fallen.map((s) => s.sharedTo)).toEqual([bob.id]);
  });

  it("lets the creator share whatever the rules say", async () => {
    const { creator, bob, item } = await setup({});
    await share(item.id, creator.id, bob.id);
    expect((await liveShares(item)).standing).toHaveLength(1);
  });

  it("drops a share made by someone no longer addressed, and the shares made from it", async () => {
    const { alice, bob, carol, item } = await setup();
    await share(item.id, alice.id, bob.id);
    await share(item.id, bob.id, carol.id, { notAfter: inHours(6) });
    expect((await liveShares(item)).standing).toHaveLength(2);
    await db
      .delete(schema.contentRecipients)
      .where(eq(schema.contentRecipients.userId, alice.id));
    expect((await liveShares(item)).standing).toEqual([]);
  });

  it("drops a share for a tier the item no longer allows", async () => {
    const { creator, bob, item } = await setup();
    await share(item.id, creator.id, bob.id);
    expect(
      (await liveShares({ ...item, allowedTiers: ["E"] })).standing,
    ).toEqual([]);
  });

  it.each([
    ["a range inside the held one", range(2, 3), true],
    ["a range outside the held one", range(3, 6), false],
    ["the whole item from a range", {}, false],
    [
      "a later end than the held share's",
      { ...range(2, 3), notAfter: inHours(20) },
      false,
    ],
    [
      "another tier than the held share's",
      { ...range(2, 3), tier: "E" as const },
      false,
    ],
  ])("re-sharing %s", async (_name, again, allowed) => {
    const { alice, bob, carol, item } = await setup();
    await share(item.id, alice.id, bob.id, range(1, 5));
    await share(item.id, bob.id, carol.id, { notAfter: inHours(6), ...again });
    expect(
      (await liveShares(item)).standing.some((s) => s.sharedTo === carol.id),
    ).toBe(allowed);
  });
});

describe("liveShares: a disabled person's shares", () => {
  const disable = (id: string) =>
    db
      .update(schema.users)
      .set({ status: "disabled" })
      .where(eq(schema.users.id, id));

  it("fall, with the shares made from them", async () => {
    const { alice, bob, carol, item } = await setup();
    await share(item.id, alice.id, bob.id);
    await share(item.id, bob.id, carol.id, { notAfter: inHours(6) });
    await disable(alice.id);
    const { standing, fallen } = await liveShares(item);
    expect(standing).toEqual([]);
    expect(fallen).toHaveLength(2);
    expect(await getEffectiveAccess(item, bob.id)).toBeNull();
  });

  it("fall when the creator is the one disabled", async () => {
    const { creator, bob, item } = await setup();
    await share(item.id, creator.id, bob.id);
    await disable(creator.id);
    expect((await liveShares(item)).standing).toEqual([]);
  });

  it("stand where the creator approved an extension of that share", async () => {
    const { alice, bob, item } = await setup();
    const until = inHours(48);
    const made = await share(item.id, alice.id, bob.id, { notAfter: until });
    await db.insert(schema.extensionRequests).values({
      contentId: item.id,
      requestedBy: bob.id,
      kind: "share",
      shareId: made.id,
      status: "approved",
      extendedUntil: until,
    });
    await disable(alice.id);
    expect((await liveShares(item)).standing).toHaveLength(1);
  });
});

describe("extensions (T-22)", () => {
  const approve = (
    contentId: string,
    requestedBy: string,
    until: Date,
    fields: object = {},
  ) =>
    db.insert(schema.extensionRequests).values({
      contentId,
      requestedBy,
      kind: "recipient",
      status: "approved",
      extendedUntil: until,
      ...fields,
    });

  it("takes the later of the item's end and the extension", () => {
    const end = inHours(1);
    expect(ext.windowEndFromExtension(end, null)).toBe(end);
    expect(ext.windowEndFromExtension(end, inHours(-1))).toBe(end);
    expect(
      ext.windowEndFromExtension(end, inHours(2)).getTime(),
    ).toBeGreaterThan(end.getTime());
  });

  it("extends an addressed person's window to their latest approval", async () => {
    const { alice, bob, item } = await setup();
    const latest = inHours(72);
    await approve(item.id, alice.id, inHours(48));
    await approve(item.id, alice.id, latest);
    const access = await getEffectiveAccess(item, alice.id);
    expect(await ext.accessWindowEnd(item, alice.id, access)).toEqual(latest);
    // Nobody else's window moves.
    expect(await ext.accessWindowEnd(item, bob.id, access)).toEqual(
      item.notAfter,
    );
    expect(await ext.approvedExtensionsFor(alice.id, [item.id])).toEqual(
      new Map([[item.id, latest]]),
    );
    expect(await ext.approvedExtensionsFor(alice.id, [])).toEqual(new Map());
  });

  it("ignores a request that isn't approved", async () => {
    const { alice, item } = await setup();
    for (const status of ["pending", "declined", "ended"])
      await approve(item.id, alice.id, inHours(48), { status });
    expect(await ext.approvedExtensionUntil(item.id, alice.id)).toBeNull();
  });

  it("does not move the creator's window", async () => {
    const { creator, item } = await setup();
    await approve(item.id, creator.id, inHours(72));
    const access = await getEffectiveAccess(item, creator.id);
    expect(await ext.accessWindowEnd(item, creator.id, access)).toEqual(
      item.notAfter,
    );
  });

  it("extends a share only through its own approval, which then no longer depends on the sharer", async () => {
    const { alice, bob, item } = await setup({});
    const until = inHours(48);
    const made = await share(item.id, alice.id, bob.id, { notAfter: until });
    // alice may not share under these rules, so the share stands only once the creator approved it.
    expect(await getEffectiveAccess(item, bob.id)).toBeNull();
    await approve(item.id, bob.id, until, { kind: "share", shareId: made.id });
    const access = await getEffectiveAccess(item, bob.id);
    expect(access?.shareId).toBe(made.id);
    expect(await ext.accessWindowEnd(item, bob.id, access)).toEqual(until);
    // A share's approval says nothing about access by address.
    await address(item.id, bob.id, item.createdBy);
    expect(
      await ext.accessWindowEnd(
        item,
        bob.id,
        await getEffectiveAccess(item, bob.id),
      ),
    ).toEqual(item.notAfter);
  });

  it("reports the newest request per item and per share", async () => {
    const { alice, item } = await setup();
    await approve(item.id, alice.id, inHours(1), {
      status: "declined",
      createdAt: inHours(-2),
    });
    await approve(item.id, alice.id, inHours(2), {
      status: "approved",
      createdAt: inHours(-1),
    });
    const { byContent, byShare } = await ext.latestRequestsBy(alice.id);
    expect(byContent.get(item.id)?.status).toBe("approved");
    expect(byShare.size).toBe(0);
  });
});
