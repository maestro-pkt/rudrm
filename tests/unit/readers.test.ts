/**
 * @module tests/unit/readers.test
 * "Who has read it" (server/utils/readers.ts) and the reading figures behind it
 * (utils/reading.ts), against an in-process Postgres.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));

import {
  address,
  db,
  makeContent,
  makeLicense,
  makeUser,
  schema,
  share,
} from "./pg.ts";
import { readersOf } from "../../server/server/utils/readers.ts";
import {
  cappedSeconds,
  purgeOldReading,
  recordReading,
} from "../../server/server/utils/reading.ts";

const ago = (s: number) => new Date(Date.now() - s * 1000);

describe("cappedSeconds", () => {
  it("allows no more than the time passed, or one report's worth", () => {
    const now = new Date();
    expect(cappedSeconds(3600, ago(10), now)).toBeLessThanOrEqual(10);
    expect(cappedSeconds(3600, ago(3600), now)).toBe(60);
    expect(cappedSeconds(5, ago(3600), now)).toBe(5);
    expect(cappedSeconds(-5, ago(3600), now)).toBe(0);
    expect(cappedSeconds(5, new Date(now.getTime() + 5000), now)).toBe(0);
  });
});

describe("readersOf", () => {
  it("lists addressed and shared people with how they opened it, and never the creator", async () => {
    const alice = await makeUser({ displayName: "Alice" });
    const bob = await makeUser({ displayName: "Bob" });
    const carol = await makeUser({ displayName: "Carol" });
    const item = await makeContent(alice.id);
    await address(item.id, bob.id, alice.id);
    await share(item.id, bob.id, carol.id);
    await makeLicense(item.id, alice.id);
    await makeLicense(item.id, bob.id);
    const clip = await makeLicense(item.id, bob.id);
    await db.insert(schema.clipGrants).values({
      contentId: item.id,
      userId: bob.id,
      targetApp: "outlook",
      tier: "D",
      rangeKind: "whole",
      certFingerprint: "F".repeat(64),
      nonce: "n",
      signature: "s",
      expiresAt: new Date(),
      licenseId: clip.id,
    });
    await db.insert(schema.printRequests).values({
      contentId: item.id,
      requestedBy: bob.id,
      justification: "j",
      status: "used",
    });
    // two segments of one block, and one more block
    for (const [segmentIndex, blockIndex] of [
      [0, 0],
      [1, 0],
      [2, 1],
    ] as const) {
      await db.insert(schema.segments).values({
        contentId: item.id,
        segmentIndex,
        blockIndex,
        kind: "image_tile",
        objectKey: `k${segmentIndex}`,
        wrappedDek: "w",
        sizeBytes: 1,
      });
    }
    await recordReading(
      item.id,
      bob.id,
      [
        { segmentIndex: 0, seconds: 10 },
        { segmentIndex: 1, seconds: 8 },
      ],
      ago(30),
    );

    const [first, second, ...rest] = await readersOf(item);
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      displayName: "Bob",
      via: ["addressed"],
      openCount: 2,
      channels: ["outlook", "viewer"],
      printed: 1,
      secondsViewed: 10,
      partsSeen: 1,
      partsTotal: 2,
    });
    expect(second).toMatchObject({
      displayName: "Carol",
      via: ["shared"],
      openCount: 0,
      firstOpened: null,
      secondsViewed: 0,
    });
  });

  it("counts time once, and forgets it after the retention period", async () => {
    const alice = await makeUser();
    const bob = await makeUser();
    const item = await makeContent(alice.id);
    const report = [{ segmentIndex: 0, seconds: 30 }];
    expect(await recordReading(item.id, bob.id, report, ago(3600))).toBe(30);
    expect(await recordReading(item.id, bob.id, report, ago(3600))).toBe(0);
    expect(await purgeOldReading()).toBe(0);
    expect(
      await purgeOldReading(new Date(Date.now() + 200 * 86_400_000)),
    ).toBeGreaterThan(0);
    expect(await db.select().from(schema.readingActivity)).toEqual([]);
  });
});
