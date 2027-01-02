/**
 * @module tests/unit/page-setup
 * A document's page setup as the server accepts it (server/shared/page.ts).
 */
import { describe, expect, it } from "vitest";
import {
  PAGE_TEXT_MAX,
  pageGeometry,
  parsePage,
} from "../../server/shared/page";

const ok = { size: "a4", landscape: false, margin: "normal" };

describe("page setup", () => {
  it("keeps the setup and the header and footer apart", () => {
    expect(parsePage({ ...ok, header: "h", extra: 1 })).toEqual({
      setup: ok,
      text: { header: "h", footer: "" },
    });
  });
  it.each([
    null,
    { ...ok, size: "a0" },
    { ...ok, size: "toString" },
    { ...ok, margin: "none" },
    { ...ok, landscape: "no" },
    { ...ok, header: 5 },
    { ...ok, footer: "x".repeat(PAGE_TEXT_MAX + 1) },
  ])("refuses %o", (page) => expect(typeof parsePage(page)).toBe("string"));
  it("keeps line numbering with the setup", () => {
    const lines = { restart: "page", start: 5, countBy: 2, distance: 0.5 };
    expect(parsePage({ ...ok, lines: { ...lines, extra: 1 } })).toMatchObject({
      setup: { ...ok, lines },
    });
  });
  it.each([
    "on",
    { restart: "section", start: 1, countBy: 1, distance: 0 },
    { restart: "page", start: 0, countBy: 1, distance: 0 },
    { restart: "page", start: 1, countBy: 1.5, distance: 0 },
    { restart: "page", start: 1, countBy: 101, distance: 0 },
    { restart: "page", start: 1, countBy: 1, distance: 3 },
  ])("refuses line numbering %o", (lines) =>
    expect(typeof parsePage({ ...ok, lines })).toBe("string"),
  );
  it("swaps the sides in landscape", () => {
    expect(
      pageGeometry({ size: "letter", landscape: true, margin: "narrow" }),
    ).toMatchObject({ width: 1056, contentHeight: 816 - 96 });
  });
});
