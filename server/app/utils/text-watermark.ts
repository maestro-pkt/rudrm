/**
 * @module utils/text-watermark
 * Visible text watermark for Tier D and the agent's protected viewer: the
 * viewer's 7-digit user number and a 6-digit code for this one opening of the
 * item, in a ring around the text, and in Morse under the lines, which take
 * turns between number and code, at a lighter shade of the text color.
 * Both are injected into the closed shadow root with the text, so a
 * screenshot or photo carries who it was shown to. Deterrence only — anyone
 * who can edit the page (DevTools on a Tier D browser) can remove it. The
 * hidden marks are the server's (server/utils/forensic-mark.ts). An admin's
 * leak trace reads these (server/utils/visible-trace.ts).
 *
 * Invariants that make this work:
 *
 * - PUA glyphs: the shadow-root text is rendered through the per-lease
 *   scrambled font (utils/glyphfont.ts), which remaps printable ASCII onto
 *   Private Use Area code points — so the DOM/copy holds PUA gibberish.
 * - Two line-heights == tile height: the Morse is two SVG background images
 *   repeating every second line box, styled `background-size: <width>px` by 2em times the line height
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
import {
  DIGIT,
  DIGIT_PATHS,
  morseMarks,
  SIDE,
} from "../../shared/visible-mark";

/** One Morse unit is this many px wide. */
const UNIT = 3;

/**
 * What the marks say: the viewer's user number, and the code of this opening of the item
 * (licenses.view_code), without which a made-up mark can't be told from ours.
 */
export interface ViewerMark {
  userNumber: string;
  viewCode: string;
}

/** The two together, as written around the text. Called by: watermarkStyle() and sideText(). */
const pair = (m: ViewerMark) =>
  m.viewCode ? `${m.userNumber}-${m.viewCode}` : m.userNumber;

/**
 * An SVG strip with digits in Morse, as a data: URL, plus its width in px. It is two lines tall
 * with the marks under one of them, so that two strips take turns.
 * Called by: watermarkStyle(), once per theme for the number and once for the code.
 * @param digits - the number or the code
 * @param color - a CSS color for the marks
 * @param line - which of the two lines carries the marks
 */
export function morseStrip(
  digits: string,
  color: string,
  line: 0 | 1,
): { url: string; width: number } {
  const { marks, units } = morseMarks(digits);
  const width = units * UNIT;
  // y and height in a 0-100 viewBox stretched to one line box: the strip
  // sits at the bottom of each line, in the gap above the next one.
  const rects = marks.map(
    ([x, w]) =>
      `<rect x="${x * UNIT}" y="${line * 100 + 93}" width="${w * UNIT}" height="4"/>`,
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="200" viewBox="0 0 ${width} 200" preserveAspectRatio="none"><g fill="${color}">${rects.join("")}</g></svg>`;
  return { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, width };
}

// The marks use the text color (--pq-ink in assets/console.css) at lower
// opacity. An SVG data: URL can't read a custom property, so the Morse strip
// is built once per theme.
const INK = { light: "17, 17, 17", dark: "242, 242, 238" };
const LINE = 1.9; // unitless line-height of watermarked text; the Morse tile is two line boxes tall

/**
 * One tile of a side strip: the number and code reading down, then a dot. A background tile
 * covers any height; a run of text ends, and a long item is taller than it.
 * Called by: watermarkStyle(), once per theme.
 */
function sideTile(text: string, color: string): string {
  const length = text.length * DIGIT.pitch;
  const digits = [...text].map(
    (d, i) =>
      `<path transform="translate(${i * DIGIT.pitch} 0)" d="${DIGIT_PATHS[d]}"/>`,
  );
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIDE.width}" height="${length + SIDE.gap}">` +
    `<g transform="translate(${(SIDE.width + DIGIT.height) / 2} 0) rotate(90)" fill="none" stroke="${color}" stroke-width="${DIGIT.stroke}">${digits.join("")}</g>` +
    `<circle cx="${SIDE.width / 2}" cy="${length + SIDE.gap / 2}" r="1.5" fill="${color}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * CSS for the frame and the Morse lines, for a <style> inside the shadow root.
 * Called by: buildFrame() in pages/viewer/[id].vue.
 */
export function watermarkStyle(mark: ViewerMark): string {
  const morse = (ink: string) =>
    [
      morseStrip(mark.userNumber, `rgba(${ink}, 0.38)`, 0),
      morseStrip(mark.viewCode || mark.userNumber, `rgba(${ink}, 0.38)`, 1),
    ] as const;
  const urls = (strips: ReturnType<typeof morse>) =>
    strips.map((s) => `url("${s.url}")`).join(", ");
  const light = morse(INK.light);
  const side = (ink: string) => sideTile(pair(mark), `rgba(${ink}, 0.32)`);
  return `
.wm { padding: 28px 36px; }
/* Spaces stay real spaces (glyphfont.ts), so lines wrap between words.
   A single over-long "word" (a URL) may still break inside itself. */
.wm-body { overflow-wrap: break-word; }
.wm-side { position: absolute; top: 0; bottom: 0; width: 21px; overflow: hidden; writing-mode: vertical-rl;
  font: 600 11px/21px ui-monospace, Consolas, monospace; letter-spacing: 0.35em; white-space: nowrap;
  color: rgba(var(--pq-ink-rgb, ${INK.light}), 0.32); user-select: none; pointer-events: none; }
.wm-left, .wm-right { background: url("${side(INK.light)}"); background-repeat: repeat-y;
  print-color-adjust: exact; -webkit-print-color-adjust: exact; }
:host-context(html.rudrm-dark) :is(.wm-left, .wm-right) { background-image: url("${side(INK.dark)}"); }
.wm-left { left: 0; transform: rotate(180deg); }
.wm-right { right: 0; }
/* The top and bottom strips close the ring between the two sides. */
.wm-top, .wm-bottom { left: 21px; right: 21px; width: auto; height: 21px; writing-mode: horizontal-tb; }
.wm-top { bottom: auto; }
.wm-bottom { top: auto; transform: rotate(180deg); }
.wm-body p, .wm-body .li, .wm-body blockquote {
  line-height: ${LINE};
  background-image: ${urls(light)};
  background-repeat: repeat;
  background-size: ${light.map((s) => `${s.width}px calc(2em * var(--wm-line, ${LINE}))`).join(", ")};
  /* The Morse lines are a background image: without this, Chromium drops
     them when printing ("Background graphics" off) while the side user
     numbers and the overlay text still print. */
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
/* Every second one starts with the code, so short paragraphs don't all show the number alone. */
.wm-body :is(p, .li, blockquote):nth-child(even) { background-position: 0 calc(1em * var(--wm-line, ${LINE})); }
:host-context(html.rudrm-dark) .wm-body :is(p, .li, blockquote) { background-image: ${urls(morse(INK.dark))}; }
`;
}

/**
 * The text of a horizontal strip: the number and code, repeated past any page width.
 * Called by: buildFrame() (top and bottom) and repage() (between pages) in pages/viewer/[id].vue.
 */
export function sideText(mark: ViewerMark): string {
  return Array.from({ length: 80 }, () => pair(mark)).join("  ·  ");
}
