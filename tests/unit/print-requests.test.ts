/** Clean-print tile access (utils/print-requests.ts) against a real schema (unit/pg.ts). */
import { describe, expect, it, vi } from "vitest";
import { db, makeContent, makeUser, schema } from "./pg.ts";

vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));

const { cleanPrintOpen, CLEAN_WINDOW_MS, MAX_JUSTIFICATION } =
  await import("../../server/server/utils/print-requests.ts");

describe("cleanPrintOpen", () => {
  it("is open only for a used, clean approval inside the short window, for that person and item", async () => {
    const [creator, requester, other] = await Promise.all([
      makeUser(),
      makeUser(),
      makeUser(),
    ]);
    const [item, second] = await Promise.all([
      makeContent(creator.id),
      makeContent(creator.id),
    ]);
    const row = (
      fields: Partial<typeof schema.printRequests.$inferInsert>,
    ) => ({
      contentId: item.id,
      requestedBy: requester.id,
      clean: true,
      justification: "why",
      status: "used" as const,
      usedAt: new Date(),
      ...fields,
    });
    await db
      .insert(schema.printRequests)
      .values([
        row({}),
        row({ requestedBy: other.id, usedAt: new Date() }),
        row({ usedAt: new Date(Date.now() - CLEAN_WINDOW_MS - 1_000) }),
        row({ clean: false, usedAt: new Date() }),
        row({ status: "approved", decidedAt: new Date(), usedAt: null }),
        row({ status: "pending", usedAt: null }),
        row({ contentId: second.id, usedAt: new Date() }),
      ]);
    expect(await cleanPrintOpen(item.id, requester.id)).toBe(true);
    expect(await cleanPrintOpen(item.id, other.id)).toBe(true);
    expect(await cleanPrintOpen(second.id, requester.id)).toBe(true);
    expect(
      await cleanPrintOpen(
        "11111111-1111-4111-8111-111111111111",
        requester.id,
      ),
    ).toBe(false);
    // Only the one combination with a live row answers true: each denial above had another row that matched.
    const [onlyCreator, onlyRequester, laterItem] = await Promise.all([
      makeUser(),
      makeUser(),
      makeContent(creator.id),
    ]);
    expect(await cleanPrintOpen(item.id, onlyCreator.id)).toBe(false);
    expect(await cleanPrintOpen(laterItem.id, onlyRequester.id)).toBe(false);
    expect(CLEAN_WINDOW_MS).toBe(120_000);
    expect(MAX_JUSTIFICATION).toBe(500);
  });

  it("closes after the window", async () => {
    const [creator, requester] = await Promise.all([makeUser(), makeUser()]);
    const item = await makeContent(creator.id);
    await db.insert(schema.printRequests).values({
      contentId: item.id,
      requestedBy: requester.id,
      clean: true,
      justification: "why",
      status: "used",
      usedAt: new Date(Date.now() - CLEAN_WINDOW_MS - 5_000),
    });
    expect(await cleanPrintOpen(item.id, requester.id)).toBe(false);
  });
});
