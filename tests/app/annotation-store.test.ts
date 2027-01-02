/** The viewer's notes while it is open (utils/annotations/store): undo, and what is saved when. */
import { describe, expect, it, vi } from "vitest";
import { AnnotationStore } from "../../server/app/utils/annotations/store";
import { fakeServer } from "./setup";

const note = (text: string) => ({ type: "note", text }) as any;

function store() {
  const statuses: string[] = [];
  const s = new AnnotationStore({
    leaseId: () => "lease",
    onChange: () => {},
    onStatus: (st) => statuses.push(st),
  });
  return { s, statuses };
}

/** A server that numbers revisions as the real one does. */
function server() {
  const revs = new Map<string, number>();
  return fakeServer({
    "POST /api/annotations": (body: any) => {
      const out: Record<string, number> = {};
      for (const { id } of body.put)
        revs.set(id, (out[id] = (revs.get(id) ?? 0) + 1));
      return { revs: out, keptUntil: "2027-01-01" };
    },
  });
}

describe("annotation store", () => {
  it("undoes and redoes whole steps", () => {
    vi.useFakeTimers();
    const { s } = store();
    s.change([
      { id: "a", after: note("1") },
      { id: "b", after: note("2") },
    ]);
    s.change([{ id: "a", after: note("3") }]);
    s.undo();
    expect(s.items.get("a")).toEqual(note("1"));
    s.undo();
    expect([s.items.size, s.canUndo, s.canRedo]).toEqual([0, false, true]);
    s.redo();
    expect(s.items.size).toBe(2);
    s.change([{ id: "c", after: note("4") }]);
    expect(s.canRedo).toBe(false);
  });

  it("saves once after a pause, each annotation as it is by then", async () => {
    vi.useFakeTimers();
    const calls = server();
    const { s, statuses } = store();
    s.draft("a", note("h"), true);
    s.draft("a", note("hi"), true);
    expect(s.unsaved).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.map((c) => c.body)).toEqual([
      { leaseId: "lease", put: [{ id: "a", data: note("hi") }], remove: [] },
    ]);
    expect([s.unsaved, statuses.at(-1), s.keptUntil]).toEqual([
      false,
      "saved",
      "2027-01-01",
    ]);
  });

  it("tells the server to remove only what it was sent, with its revision", async () => {
    vi.useFakeTimers();
    const calls = server();
    const { s } = store();
    s.load([{ id: "old", rev: 4, data: note("x") }]);
    s.change([{ id: "new", after: note("y") }]);
    s.change([{ id: "new" }, { id: "old" }]); // "new" never reached the server
    await s.save();
    expect(calls[0]!.body).toMatchObject({
      put: [],
      remove: [{ id: "old", rev: 4 }],
    });
  });

  it("tries again after a server error, and gives up on a refusal until the next change", async () => {
    vi.useFakeTimers();
    let status = 503;
    const calls = fakeServer({
      "POST /api/annotations": () =>
        new Response(JSON.stringify({ statusMessage: "too many", revs: {} }), {
          status,
        }),
    });
    const { s, statuses } = store();
    s.change([{ id: "a", after: note("1") }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(statuses.at(-1)).toBe("retrying");
    status = 400;
    await vi.advanceTimersByTimeAsync(5000);
    expect([calls.length, statuses.at(-1), s.unsaved]).toEqual([
      2,
      "failed",
      true,
    ]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(2);
  });

  it("splits a large save into batches", async () => {
    vi.useFakeTimers();
    const calls = server();
    const { s } = store();
    s.change(
      ["a", "b", "c"].map((id) => ({ id, after: note("x".repeat(100_000)) })),
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls.map((c) => c.body.put.length)).toEqual([2, 1]);
  });

  it("saves once more at the end and then forgets everything", async () => {
    const calls = server();
    const { s } = store();
    s.load([{ id: "a", rev: 1, data: note("x") }]);
    expect(await s.finish()).toBe("2027-01-01");
    expect([calls.length, s.items.size]).toEqual([1, 0]);
  });

  it("says so when the last changes couldn't be saved", async () => {
    vi.useFakeTimers();
    fakeServer({});
    const { s } = store();
    s.change([{ id: "a", after: note("1") }]);
    await expect(s.finish()).rejects.toThrow("no route");
    const empty = store().s;
    expect(await empty.finish()).toBeNull(); // nothing was lost
  });

  it("starts empty after everything was deleted", () => {
    vi.useFakeTimers();
    const { s, statuses } = store();
    s.change([{ id: "a", after: note("1") }]);
    s.reset();
    expect([s.items.size, s.canUndo, s.unsaved, statuses.at(-1)]).toEqual([
      0,
      false,
      false,
      "saved",
    ]);
  });
});
