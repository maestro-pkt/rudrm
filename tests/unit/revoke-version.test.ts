/** Revocation on a new version and when a person is disabled's onward shares (utils/revoke.ts). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "../../server/node_modules/drizzle-orm/index.js";
import {
  db,
  inHours,
  makeContent,
  makeLicense,
  makeUser,
  schema,
  share,
} from "./pg.ts";

const publish = vi.fn();
vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));
vi.mock("../../server/server/utils/events.ts", () => ({ publish }));

const revoke = await import("../../server/server/utils/revoke.ts");

beforeEach(() => publish.mockClear());

describe("revokeForNewVersion", () => {
  it("revokes live licenses, moves or revokes paragraph shares, moves reading places and declines print asks", async () => {
    const [creator, reader, other] = await Promise.all([
      makeUser(),
      makeUser(),
      makeUser(),
    ]);
    const item = await makeContent(creator.id, {}, { canShareWhole: true });
    const live = await makeLicense(item.id, reader.id);
    const expired = await makeLicense(item.id, reader.id, {
      expiresAt: inHours(-1),
    });
    const gone = await makeLicense(item.id, reader.id, {
      revokedAt: new Date(),
    });
    const movedShare = await share(item.id, creator.id, reader.id, {
      sourceRangeKind: "range",
      sourceRangeStart: 1,
      sourceRangeEnd: 2,
    });
    const droppedShare = await share(item.id, creator.id, other.id, {
      sourceRangeKind: "range",
      sourceRangeStart: 5,
      sourceRangeEnd: 6,
    });
    const wholeShare = await share(item.id, creator.id, other.id);
    const revokedShare = await share(item.id, creator.id, other.id, {
      revokedAt: new Date(),
    });
    await db.insert(schema.readingPositions).values([
      { contentId: item.id, userId: reader.id, segmentIndex: 1 },
      { contentId: item.id, userId: other.id, segmentIndex: 5 },
    ]);
    const prints = await db
      .insert(schema.printRequests)
      .values([
        {
          contentId: item.id,
          requestedBy: reader.id,
          clean: false,
          justification: "a",
          status: "pending",
        },
        {
          contentId: item.id,
          requestedBy: reader.id,
          clean: true,
          justification: "b",
          status: "approved",
        },
        {
          contentId: item.id,
          requestedBy: other.id,
          clean: false,
          justification: "c",
          status: "declined",
        },
        {
          contentId: item.id,
          requestedBy: other.id,
          clean: true,
          justification: "d",
          status: "used",
        },
      ])
      .returning();

    const moved = (start: number, end: number) =>
      start === 1 ? { start: 3, end: start === end ? 3 : 4 } : undefined;
    const out = await db.transaction((tx) =>
      revoke.revokeForNewVersion(tx, item.id, creator.id, { moved }),
    );
    expect(out.revokedLicenses).toEqual([live.id]);
    expect(out.revokedShares).toEqual([droppedShare.id]);
    expect(publish).not.toHaveBeenCalled();
    out.announce();
    expect(publish).toHaveBeenCalledExactlyOnceWith(reader.id, {
      type: "revoke",
      licenseId: live.id,
      contentId: item.id,
    });

    const licenseOf = async (id: string) =>
      (
        await db
          .select()
          .from(schema.licenses)
          .where(eq(schema.licenses.id, id))
      )[0]!;
    expect((await licenseOf(live.id)).revokedAt).not.toBeNull();
    expect((await licenseOf(expired.id)).revokedAt).toBeNull();
    expect((await licenseOf(gone.id)).revokedAt).toEqual(gone.revokedAt);

    const shareOf = async (id: string) =>
      (
        await db.select().from(schema.shares).where(eq(schema.shares.id, id))
      )[0]!;
    expect(await shareOf(movedShare.id)).toMatchObject({
      sourceRangeStart: 3,
      sourceRangeEnd: 4,
      revokedAt: null,
    });
    expect((await shareOf(droppedShare.id)).revokedAt).not.toBeNull();
    expect((await shareOf(wholeShare.id)).revokedAt).toBeNull();
    expect((await shareOf(revokedShare.id)).revokedAt).toEqual(
      revokedShare.revokedAt,
    );

    const places = await db
      .select()
      .from(schema.readingPositions)
      .where(eq(schema.readingPositions.contentId, item.id));
    expect(places.map((p) => [p.userId, p.segmentIndex])).toEqual([
      [reader.id, 3],
    ]);

    const after = await db
      .select()
      .from(schema.printRequests)
      .where(eq(schema.printRequests.contentId, item.id));
    const byId = new Map(after.map((p) => [p.id, p]));
    expect(byId.get(prints[0]!.id)).toMatchObject({
      status: "declined",
      decidedBy: creator.id,
    });
    expect(byId.get(prints[0]!.id)!.decidedAt).not.toBeNull();
    expect(byId.get(prints[1]!.id)).toMatchObject({
      status: "declined",
      decidedBy: creator.id,
    });
    expect(byId.get(prints[2]!.id)).toMatchObject({ status: "declined" });
    expect(byId.get(prints[3]!.id)).toMatchObject({ status: "used" });

    const revocations = await db.select().from(schema.revocations);
    expect(revocations.map((r) => r.targetId).sort()).toEqual(
      [live.id, droppedShare.id].sort(),
    );
    const audit = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.contentId, item.id));
    expect(audit.map((a) => a.eventType).sort()).toEqual([
      "license.revoked",
      "share.revoked",
    ]);
  });

  it("does nothing for an item with no live licenses, ranges or places", async () => {
    const creator = await makeUser();
    const item = await makeContent(creator.id);
    const out = await db.transaction((tx) =>
      revoke.revokeForNewVersion(tx, item.id, creator.id, {
        moved: () => undefined,
      }),
    );
    expect(out).toMatchObject({ revokedLicenses: [], revokedShares: [] });
    out.announce();
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("reconcileSharesBy", () => {
  it("revokes what no longer stands on each item a person shared, and nothing else", async () => {
    const [creator, sharer, reader, other] = await Promise.all([
      makeUser(),
      makeUser(),
      makeUser(),
      makeUser(),
    ]);
    const liveItem = await makeContent(sharer.id);
    const revokedItem = await makeContent(sharer.id, { status: "revoked" });
    const theirs = await makeContent(other.id);
    const fromLive = await share(liveItem.id, sharer.id, reader.id);
    const fromRevoked = await share(revokedItem.id, sharer.id, reader.id);
    const notOurs = await share(theirs.id, other.id, reader.id);
    const license = await makeLicense(liveItem.id, reader.id);

    const out = await revoke.reconcileSharesBy(
      sharer.id,
      creator.id,
      "sharer disabled",
    );
    expect(out.revokedShares).toEqual([fromRevoked.id]);
    expect(out.revokedLicenses).toEqual([]);
    const shareOf = async (id: string) =>
      (
        await db.select().from(schema.shares).where(eq(schema.shares.id, id))
      )[0]!;
    expect((await shareOf(fromLive.id)).revokedAt).toBeNull();
    expect((await shareOf(fromRevoked.id)).revokedAt).not.toBeNull();
    expect((await shareOf(notOurs.id)).revokedAt).toBeNull();
    expect(
      (
        await db
          .select()
          .from(schema.licenses)
          .where(eq(schema.licenses.id, license.id))
      )[0]!.revokedAt,
    ).toBeNull();
  });

  it("reports nothing for someone who shared nothing", async () => {
    expect(
      await revoke.reconcileSharesBy(
        (await makeUser()).id,
        (await makeUser()).id,
        "x",
      ),
    ).toEqual({ revokedLicenses: [], revokedShares: [] });
  });
});
