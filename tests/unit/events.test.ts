/**
 * @module tests/unit/events
 *
 * server/utils/events.ts publish(): what it puts in Postgres. Draft text is encrypted at rest and
 * must not sit in the event table in the clear, and NOTIFY carries only a row id.
 */
import { describe, expect, it, vi } from "vitest";

const rows: any[] = [];
const notified: string[] = [];
const tx = {
  delete: () => ({ where: async () => {} }),
  insert: () => ({
    values: (v: any) => ({
      returning: async () => (rows.push(v.notice), [{ id: "row-1" }]),
    }),
  }),
  execute: async (q: any) =>
    void notified.push(
      q.queryChunks.filter((c: unknown) => typeof c === "string").at(-1),
    ),
};
vi.mock("../../server/server/db/index.ts", () => ({
  db: { transaction: (fn: any) => fn(tx) },
}));
vi.mock("../../server/server/utils/drafts.ts", () => ({
  sealText: async () => "SEALED",
  openText: async () => "{}",
}));
const { publish } = await import("../../server/server/utils/events.ts");

/** publish() doesn't wait for the database; this does. */
async function stored(event: Parameters<typeof publish>[1]) {
  rows.length = notified.length = 0;
  publish("user-1", event);
  await vi.waitFor(() => expect(notified).toEqual(["row-1"]));
  return rows[0];
}

describe("publish()", () => {
  const draft = {
    type: "draft" as const,
    draftId: "d1",
    client: 1,
    update: "SECRET-UPDATE",
    awareness: "SECRET-CARET",
  };

  it("seals a draft's update and caret", async () => {
    const row = await stored({ ...draft, wrappedDek: "wrapped" });
    expect(row.sealed).toBe("SEALED");
    expect(JSON.stringify(row)).not.toContain("SECRET");
  });

  it("stores no content without the draft's key", async () => {
    const row = await stored(draft);
    expect(JSON.stringify(row)).not.toContain("SECRET");
    expect(row.event.reload).toBe(true);
  });
});
