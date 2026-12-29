/**
 * @module utils/text-watermark
 * Visible text watermark for Tier D and the agent's protected viewer: the
 * viewer's 7-digit user number in a ring around the text, and the same
 * number in Morse under every line, at a lighter shade of the text color.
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
 *
 * Used by buildFrame() in pages/viewer/[id].vue.
 */
// Text watermark (Tier D and the protected viewer): the viewer's 7-digit user
// number, written in a ring around the text, and the same number
// in Morse code in the gap under every line, a lighter shade of the text
// color. Both are drawn inside the closed shadow root with the text, so a
// screenshot or photo of the text carries who it was shown to.
//
// This is a visible deterrent, not a forensic mark: anyone who can edit the
// page (DevTools on a Tier D browser) can remove it. Image tiles keep their
// server-side burned-in watermark (server/utils/watermark.ts).

/** International Morse: every digit is five symbols. */
const MORSE_DIGITS: Record<string, string> = {
  "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-",
  "5": ".....", "6": "-....", "7": "--...", "8": "---..", "9": "----.",
};

/**
 * ".---- ..--- ..." for a string of digits (anything else is dropped).
 * Not called at present: morseStrip() draws from MORSE_DIGITS itself.
 * @param digits - the number
 */
export function toMorse(digits: string): string {
  return [...digits].map((d) => MORSE_DIGITS[d]).filter(Boolean).join(" ");
}

// Standard Morse timing in units: dot 1, dash 3, gap inside a digit 1,
// between digits 3, between repeats 7. One unit is UNIT px wide.
const UNIT = 3;

/**
 * An SVG strip with the number in Morse, as a data: URL, plus its width in px.
 * Called by: watermarkStyle(), once per theme.
 * @param userNumber - the viewer's number
 * @param color - a CSS color for the marks
 */
export function morseStrip(userNumber: string, color: string): { url: string; width: number } {
  const rects: string[] = [];
  let x = 0;
  const digits = [...userNumber].filter((d) => MORSE_DIGITS[d]);
  digits.forEach((d, i) => {
    [...MORSE_DIGITS[d]].forEach((sym, j) => {
      const w = (sym === "." ? 1 : 3) * UNIT;
      // y and height in a 0-100 viewBox stretched to one line box: the strip
      // sits at the bottom of each line, in the gap above the next one.
      rects.push(`<rect x="${x}" y="93" width="${w}" height="4"/>`);
      x += w + (j < 4 ? UNIT : 0); // j is 4 on a digit's last symbol
    });
    x += (i < digits.length - 1 ? 3 : 7) * UNIT;
  });
  const width = Math.max(x, UNIT);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="100" viewBox="0 0 ${width} 100" preserveAspectRatio="none"><g fill="${color}">${rects.join("")}</g></svg>`;
  return { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, width };
}

// The marks use the text color (--pq-ink in assets/console.css) at lower
// opacity. An SVG data: URL can't read a custom property, so the Morse strip
// is built once per theme.
const INK = { light: "17, 17, 17", dark: "242, 242, 238" };
const LINE = 1.9; // unitless line-height of watermarked text; the Morse tile is one line box tall

/**
 * One tile of a side strip: the number reading down, then a dot. A background tile
 * covers any height; a run of text ends, and a long item is taller than it.
 * Called by: watermarkStyle(), once per theme.
 */
function sideTile(userNumber: string, color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="21" height="120">`
    + `<text transform="translate(10.5 0) rotate(90)" dominant-baseline="central" textLength="84" `
    + `font-family="ui-monospace, Consolas, monospace" font-size="11" font-weight="600" fill="${color}">${userNumber}</text>`
    + `<circle cx="10.5" cy="102" r="1.5" fill="${color}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * CSS for the frame and the Morse lines, for a <style> inside the shadow root.
 * Called by: buildFrame() in pages/viewer/[id].vue.
 * @param userNumber - the viewer's number
 */
export function watermarkStyle(userNumber: string): string {
  const light = morseStrip(userNumber, `rgba(${INK.light}, 0.38)`);
  const dark = morseStrip(userNumber, `rgba(${INK.dark}, 0.38)`);
  return `
.wm { padding: 28px 36px; }
/* Spaces stay real spaces (glyphfont.ts), so lines wrap between words.
   A single over-long "word" (a URL) may still break inside itself. */
.wm-body { overflow-wrap: break-word; }
.wm-side { position: absolute; top: 0; bottom: 0; width: 21px; overflow: hidden; writing-mode: vertical-rl;
  font: 600 11px/21px ui-monospace, Consolas, monospace; letter-spacing: 0.35em; white-space: nowrap;
  color: rgba(var(--pq-ink-rgb, ${INK.light}), 0.32); user-select: none; pointer-events: none; }
.wm-left, .wm-right { background: url("${sideTile(userNumber, `rgba(${INK.light}, 0.32)`)}"); background-repeat: repeat-y;
  print-color-adjust: exact; -webkit-print-color-adjust: exact; }
:host-context(html.rudrm-dark) :is(.wm-left, .wm-right) { background-image: url("${sideTile(userNumber, `rgba(${INK.dark}, 0.32)`)}"); }
.wm-left { left: 0; transform: rotate(180deg); }
.wm-right { right: 0; }
/* The top and bottom strips close the ring between the two sides. */
.wm-top, .wm-bottom { left: 21px; right: 21px; width: auto; height: 21px; writing-mode: horizontal-tb; }
.wm-top { bottom: auto; }
.wm-bottom { top: auto; transform: rotate(180deg); }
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

/**
 * The text of a horizontal strip: the number, repeated past any page width.
 * Called by: buildFrame() (top and bottom) and repage() (between pages) in pages/viewer/[id].vue.
 * @param userNumber - the viewer's number
 */
export function sideText(userNumber: string): string {
  return Array.from({ length: 80 }, () => userNumber).join("  ·  ");
}
