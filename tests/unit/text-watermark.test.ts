import { describe, expect, it } from "vitest";
import {
  sideText,
  watermarkStyle,
} from "../../server/app/utils/text-watermark";
import { DIGIT_PATHS, morseMarks } from "../../server/shared/visible-mark";

describe("text watermark ring", () => {
  // A long item is far taller than any run of text: the sides must repeat, not be written out once.
  it("tiles the number down both sides, so they cover any height, in both themes and in print", () => {
    const css = watermarkStyle({ userNumber: "1234567", viewCode: "301544" });
    const rule = css.match(/\.wm-left, \.wm-right \{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("background-repeat: repeat-y");
    expect(rule).toContain("print-color-adjust: exact");
    for (const d of "1234567-301544")
      expect(decodeURIComponent(rule)).toContain(`d="${DIGIT_PATHS[d]}"`);
    expect(css).toContain(
      ":host-context(html.rudrm-dark) :is(.wm-left, .wm-right)",
    );
  });

  it("gives number and code a line each, in a tile exactly two lines tall", () => {
    const css = watermarkStyle({ userNumber: "1234567", viewCode: "301544" });
    const rule = css.match(/\.wm-body p, [^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("line-height: 1.9;");
    expect(rule).toMatch(
      /background-size: \d+px calc\(2em \* var\(--wm-line, 1\.9\)\), \d+px calc\(2em \* var\(--wm-line, 1\.9\)\);/,
    );
    expect(css).toContain(
      ":nth-child(even) { background-position: 0 calc(1em * var(--wm-line, 1.9)); }",
    );
    expect(sideText({ userNumber: "1234567", viewCode: "301544" })).toMatch(
      /^1234567-301544 {2}· {2}1234567-301544/,
    );
  });

  it("fits the longest number and the longest code on one line of text", () => {
    // 0 is five dashes, the widest digit; the text column is 736 px and a unit 3 px.
    expect(morseMarks("0000000").units * 3).toBeLessThan(736);
    expect(morseMarks("000000").units * 3).toBeLessThan(736);
  });
});
