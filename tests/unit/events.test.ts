/**
 * @module tests/unit/events
 *
 * server/utils/events.ts publish(): what it hands to Postgres NOTIFY. Draft text is encrypted at
 * rest and must not travel through the database in the clear.
 */
import { describe, expect, it, vi } from "vitest";

const sent: string[] = [];
vi.mock("../../server/server/db/index.ts", () => ({
  db: { execute: vi.fn(async (q: any) => void sent.push(q.queryChunks.filter((c: unknown) => typeof c === "string").at(-1))) },
}));
vi.mock("../../server/server/utils/drafts.ts", () => ({
  sealText: async () => "SEALED",
  openText: async () => "{}",
}));
const { publish } = await import("../../server/server/utils/events.ts");

/** publish() doesn't wait for the database; this does. */
async function payload(event: Parameters<typeof publish>[1]): Promise<string> {
  sent.length = 0;
  publish("user-1", event);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  return sent[0];
}

describe("publish()", () => {
  const draft = { type: "draft" as const, draftId: "d1", client: 1, update: "SECRET-UPDATE", awareness: "SECRET-CARET" };

  it("seals a draft's update and caret", async () => {
    const p = await payload({ ...draft, wrappedDek: "wrapped" });
    expect(p).toContain("SEALED");
    expect(p).not.toContain("SECRET");
  });

  it("sends no content without the draft's key", async () => {
    const p = await payload(draft);
    expect(p).not.toContain("SECRET");
    expect(JSON.parse(p).event.reload).toBe(true);
  });
});
