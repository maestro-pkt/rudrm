import { describe, expect, it } from "vitest";
import { watermarkStyle } from "../../server/app/utils/text-watermark";

describe("text watermark ring", () => {
  // A long item is far taller than any run of text: the sides must repeat, not be written out once.
  it("tiles the number down both sides, so they cover any height, in both themes and in print", () => {
    const css = watermarkStyle("1234567");
    const rule = css.match(/\.wm-left, \.wm-right \{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("background-repeat: repeat-y");
    expect(rule).toContain("print-color-adjust: exact");
    expect(decodeURIComponent(rule)).toContain(">1234567");
    expect(css).toContain(":host-context(html.rudrm-dark) :is(.wm-left, .wm-right)");
  });
});
