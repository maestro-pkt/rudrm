/**
 * @module utils/text-watermark
 * Visible text watermark for Tier D and the agent's protected viewer: the
 * viewer's 7-digit user number down both sides of the text, and the same
 * number in Morse under every line, at a lighter shade of the text colour.
 * Both are injected into the closed shadow root with the text, so a
 * screenshot or photo carries who it was shown to. Deterrence only — anyone
 * who can edit the page (DevTools on a Tier D browser) can remove it. No
 * forensic (invisible) mark here; image tiles keep their server-side
 * burned-in watermark (server/utils/watermark.ts).
 *
 * Invariants that make this work:
 *
 * - PUA glyphs: the shadow-root text is rendered through the per-lease
 *   scrambled font (utils/glyphfont.ts), which remaps printable ASCII onto
 *   Private Use Area code points — so the DOM/copy holds PUA gibberish.
 * - Line-height == tile height: the Morse is an SVG background-image
 *   repeating once per line box, styled `background-size: <width>px ${LINE}em`
 *   with `line-height: ${LINE}` on the same paragraphs. If one moves without
 *   the other the Morse drifts off the line gaps. The 0-100 viewBox y=93
 *   strip sits at the bottom of each line box, in the gap above the next.
 * - Space stays U+0020: glyphfont.ts deliberately keeps the plain space,
 *   because a PUA space is not a line-break opportunity and long paragraphs
 *   would never wrap (user's choice 2026-12-09; see glyphfont.ts). Every
 *   other printable ASCII character is still PUA, so word boundaries are
 *   visible but a copy still yields gibberish.
 */
// Text watermark (Tier D and the protected viewer): the viewer's 7-digit user
// number, written vertically down both sides of the text, and the same number
// in Morse code in the gap under every line, a lighter shade of the text
// colour. Both are drawn inside the closed shadow root with the text, so a
// screenshot or photo of the text carries who it was shown to.
//
// This is a visible deterrent, not a forensic mark: anyone who can edit the
// page (DevTools on a Tier D browser) can remove it. Image tiles keep their
// server-side burned-in watermark (server/utils/watermark.ts).

const MORSE_DIGITS: Record<string, string> = {
  "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-",
  "5": ".....", "6": "-....", "7": "--...", "8": "---..", "9": "----.",
};

/** ".---- ..--- ..." for a string of digits (anything else is dropped). */
export function toMorse(digits: string): string {
  return [...digits].map((d) => MORSE_DIGITS[d]).filter(Boolean).join(" ");
}

// Standard Morse timing in units: dot 1, dash 3, gap inside a digit 1,
// between digits 3, between repeats 7. One unit is UNIT px wide.
const UNIT = 3;

/** An SVG strip with the number in Morse, as a data: URL, plus its width in px. */
export function morseStrip(userNumber: string, colour: string): { url: string; width: number } {
  const rects: string[] = [];
  let x = 0;
  const digits = [...userNumber].filter((d) => MORSE_DIGITS[d]);
  digits.forEach((d, i) => {
    [...MORSE_DIGITS[d]].forEach((sym, j) => {
      const w = (sym === "." ? 1 : 3) * UNIT;
      // y and height in a 0-100 viewBox stretched to one line box: the strip
      // sits at the bottom of each line, in the gap above the next one.
      rects.push(`<rect x="${x}" y="93" width="${w}" height="4"/>`);
      x += w + (j < 4 ? UNIT : 0);
    });
    x += (i < digits.length - 1 ? 3 : 7) * UNIT;
  });
  const width = Math.max(x, UNIT);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="100" viewBox="0 0 ${width} 100" preserveAspectRatio="none"><g fill="${colour}">${rects.join("")}</g></svg>`;
  return { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, width };
}

// The marks use the text colour (--pq-ink in assets/console.css) at lower
// opacity. An SVG data: URL can't read a custom property, so the Morse strip
// is built once per theme.
const INK = { light: "17, 17, 17", dark: "242, 242, 238" };
const LINE = 1.9; // unitless line-height of watermarked text; the Morse tile is one line box tall

/** CSS for the frame and the Morse lines, for a <style> inside the shadow root. */
export function watermarkStyle(userNumber: string): string {
  const light = morseStrip(userNumber, `rgba(${INK.light}, 0.38)`);
  const dark = morseStrip(userNumber, `rgba(${INK.dark}, 0.38)`);
  return `
.wm { position: relative; padding: 0 2.4rem; }
/* Spaces stay real spaces (glyphfont.ts), so lines wrap between words.
   A single over-long "word" (a URL) may still break inside itself. */
.wm-body { overflow-wrap: break-word; }
.wm-side { position: absolute; top: 0; bottom: 0; width: 1.4rem; overflow: hidden; writing-mode: vertical-rl;
  font: 600 0.72rem/1.4rem ui-monospace, Consolas, monospace; letter-spacing: 0.35em; white-space: nowrap;
  color: rgba(var(--pq-ink-rgb, ${INK.light}), 0.32); user-select: none; pointer-events: none; }
.wm-left { left: 0; transform: rotate(180deg); }
.wm-right { right: 0; }
.wm-body p, .wm-body .li, .wm-body blockquote {
  line-height: ${LINE};
  background-image: url("${light.url}");
  background-repeat: repeat;
  background-size: ${light.width}px ${LINE}em;
  /* The Morse lines are a background image: without this, Chromium drops
     them when printing ("Background graphics" off) while the side user
     numbers and the overlay text still print. */
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
:host-context(html.rudrm-dark) .wm-body :is(p, .li, blockquote) { background-image: url("${dark.url}"); }
`;
}

/** The text of one side column: the number, repeated past any page height. */
export function sideText(userNumber: string): string {
  return Array.from({ length: 80 }, () => userNumber).join("  ·  ");
}
