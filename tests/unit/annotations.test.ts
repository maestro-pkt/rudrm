/**
 * @module tests/unit/annotations.test
 * The annotation format (server/shared/annotations.ts) and retention dates
 * (server/server/utils/annotations.ts). Integration: p19-annotations.test.ts.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../server/server/db/index.ts", () => ({ db: {} }));
const { annotationProblem, annotationSegments, ANNOTATION_LIMITS } =
  await import("../../server/shared/annotations.ts");
const { keptUntil, parseChanges, retentionDays } =
  await import("../../server/server/utils/annotations.ts");

/** Two segment ids, and a place in the first. */
const s = "11111111-1111-4111-8111-111111111111";
const t = "22222222-2222-4222-8222-222222222222";
const at = { s, o: 3 };
/** One valid annotation of each kind. */
const good: any[] = [
  { k: "mark", style: "underline", color: "red", from: at, to: { s: t, o: 9 } },
  {
    k: "callout",
    color: "blue",
    text: "Louder",
    from: at,
    to: at,
    dx: 40,
    dy: -60,
  },
  {
    k: "callout",
    color: "blue",
    text: "",
    from: at,
    to: at,
    at: { ...at, x: 5, y: 6 },
    dx: 0,
    dy: 0,
  },
  { k: "note", side: "r", color: "green", text: "Cue 12", at, dy: 0 },
  { k: "ink", shape: "pen", color: "purple", w: 2, at, pts: [0, 0, 5.5, -3] },
  { k: "space", color: "amber", text: "", at, lines: 3 },
  { k: "margins", l: 240, r: 0 },
];

describe("annotation format", () => {
  it("accepts every kind", () => {
    for (const a of good)
      expect(annotationProblem(a), JSON.stringify(a)).toBeUndefined();
  });

  it("refuses each kind with a field missing, or one too many", () => {
    for (const a of good) {
      for (const f of Object.keys(a).filter(
        (f) => !(a.k === "callout" && f === "at"),
      )) {
        const { [f]: _, ...rest } = a;
        expect(annotationProblem(rest), `${a.k} without ${f}`).toBeTruthy();
      }
      expect(annotationProblem({ ...a, onclick: "x" })).toContain(
        "unexpected field",
      );
    }
  });

  it("refuses values that aren't on the lists or are out of range", () => {
    const [mark, , , note, ink, space] = good;
    expect(annotationProblem(null)).toBeTruthy();
    expect(annotationProblem([])).toBeTruthy();
    expect(annotationProblem({ k: "constructor" })).toContain("unknown kind");
    expect(annotationProblem({ ...mark, style: "blink" })).toContain(
      "bad style",
    );
    expect(annotationProblem({ ...mark, from: { s: "x", o: 0 } })).toContain(
      "bad from",
    );
    expect(annotationProblem({ ...mark, from: { s, o: -1 } })).toContain(
      "bad from",
    );
    expect(annotationProblem({ ...note, dy: Infinity })).toContain("bad dy");
    expect(annotationProblem({ ...ink, pts: [0, 0, 1] })).toContain("bad pts");
    expect(annotationProblem({ ...ink, pts: [0, 0, 1, "1"] })).toContain(
      "bad pts",
    );
    expect(
      annotationProblem({ ...space, lines: ANNOTATION_LIMITS.spaceLines + 1 }),
    ).toContain("bad lines");
  });

  it("names every segment an annotation touches", () => {
    expect(good.map((a) => annotationSegments(a).length)).toEqual([
      2, 2, 3, 1, 1, 1, 0,
    ]);
    expect(annotationSegments(good[0])).toEqual([s, t]);
  });
});

describe("saving", () => {
  it("allows only annotations about the lease's segments", () => {
    const put = [{ id: s, data: good[0] }];
    expect(() => parseChanges({ put }, [s])).toThrow(/outside this lease/);
    expect(parseChanges({ put }, [s, t]).put).toHaveLength(1);
    expect(parseChanges(undefined, [])).toEqual({ put: [], remove: [] });
  });
});

describe("retention", () => {
  it("defaults to 90 days, and never to less through a bad setting", () => {
    expect(
      ["", undefined, "0", "-5", "soon"].map((v) => retentionDays(v)),
    ).toEqual([90, 90, 90, 90, 90]);
    expect(retentionDays("30")).toBe(30);
    expect(keptUntil(new Date("2026-01-01T00:00:00Z")).toISOString()).toBe(
      "2026-04-01T00:00:00.000Z",
    );
  });
});
