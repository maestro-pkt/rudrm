/**
 * @module tests/unit/new-version.test
 * utils/new-version: which segments survive a replacement, and where a paragraph range moves to.
 */
import { describe, expect, it } from "vitest";
import {
  matchSegments,
  movedRange,
  segmentKey,
} from "../../server/server/utils/new-version";

const match = (before: string, after: string) =>
  matchSegments([...before], [...after]);

describe("matching segments", () => {
  it("keeps what is unchanged through inserts, deletes and edits", () => {
    expect(match("abc", "abc")).toEqual([0, 1, 2]);
    expect(match("abc", "xabc")).toEqual([-1, 0, 1, 2]);
    expect(match("abcd", "acd")).toEqual([0, 2, 3]);
    expect(match("abc", "aXc")).toEqual([0, -1, 2]);
    expect(match("abc", "cab")).toEqual([2, 0, 1]);
    expect(match("abc", "xyz")).toEqual([-1, -1, -1]);
  });

  it("uses each old segment once, and keeps repeated ones in place around an edit", () => {
    expect(match("a*b", "a**b")).toEqual([0, 1, -1, 2]);
    expect(match("**", "***")).toEqual([0, 1, -1]);
    expect(match("x*y*z", "x*Y*z")).toEqual([0, 1, -1, 3, 4]);
  });

  it("tells segments apart by kind, tile and bytes", () => {
    const a = segmentKey("image_tile", Buffer.from("p"), {
      left: 0,
      top: 0,
      width: 1,
      height: 1,
    });
    expect(a).not.toBe(
      segmentKey("image_tile", Buffer.from("p"), {
        left: 1,
        top: 0,
        width: 1,
        height: 1,
      }),
    );
    expect(segmentKey("rich_text", Buffer.from("p"))).not.toBe(
      segmentKey("text_paragraph", Buffer.from("p")),
    );
  });
});

describe("moving a range", () => {
  it("moves it only when all of it is kept, together and in order", () => {
    expect(movedRange(match("abcd", "xabcd"), 1, 2)).toEqual({
      start: 2,
      end: 3,
    });
    expect(movedRange(match("abcd", "abXcd"), 1, 2)).toBeUndefined();
    expect(movedRange(match("abcd", "aBcd"), 1, 2)).toBeUndefined();
    expect(movedRange(match("abcd", "acbd"), 1, 2)).toBeUndefined();
    expect(movedRange(match("abcd", "abc"), 3, 3)).toBeUndefined();
    expect(movedRange(match("abcd", "cd"), 2, 3)).toEqual({ start: 0, end: 1 });
  });
});
