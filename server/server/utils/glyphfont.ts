/**
 * @module utils/glyphfont
 * Per-session glyph-scrambled WOFF2 font (plan.md §5): same visual glyph
 * shapes as a real font, but remapped onto randomized-per-session Private
 * Use Area (PUA, U+E000-U+F8FF) code points. The client renders decrypted
 * plaintext through charMap before inserting it into the DOM, so what the
 * user *sees* is normal text (the custom font draws the right shapes at
 * those PUA positions) but what's actually in the DOM - and therefore
 * whatever a clipboard copy captures - is PUA gibberish that means nothing
 * to any other font or application. This is a presentation-layer control
 * only: it does not add confidentiality (the client already holds the
 * decrypted plaintext to render it at all), it just sabotages naive
 * select-and-copy / DOM-scraping.
 *
 * Base glyph shapes come from DejaVu Sans (`fonts-dejavu-core`, installed
 * via apt in the Dockerfile - Bitstream Vera / DejaVu license, redistribu-
 * table) rather than a font file bundled in this repo, so there's nothing
 * binary to commit and no licensing question for a vendored font asset.
 * Printable ASCII is scrambled; non-ASCII passes through, and the space
 * stays U+0020 so paragraphs still wrap (2026-12-09; reveals word
 * boundaries - an accepted loss for a copy/scrape deterrent). Generation
 * is deterministic from the seed (the leaseId) and cached per seed.
 * Called by api/lease/[id]/font.get.ts.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
// @ts-expect-error - no published types for opentype.js
import { dirname, join } from "node:path";
import opentype from "opentype.js";
import wawoff2 from "wawoff2";
import { timed } from "./metrics.ts";

const BASE_FONT_PATH =
  process.env.BASE_FONT_PATH ?? "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

/** The font families a document can use; all three ship beside BASE_FONT_PATH (fonts-dejavu-core). */
const FAMILY_FILES = { sans: "", serif: "DejaVuSerif.ttf", mono: "DejaVuSansMono.ttf" };
export type FontFamily = keyof typeof FAMILY_FILES;
export const isFontFamily = (v: unknown): v is FontFamily => typeof v === "string" && Object.hasOwn(FAMILY_FILES, v);
/** The file of a family. Called by: getBaseFont() and api/fonts/[family].get.ts. */
export const fontPath = (family: FontFamily) =>
  family === "sans" ? BASE_FONT_PATH : join(dirname(BASE_FONT_PATH), FAMILY_FILES[family]);

// Printable ASCII minus control chars - covers plain English paragraph
// text, which is all the content pipeline's test data uses. Non-ASCII
// characters pass through `scrambleText` unscrambled (a real limitation,
// not a security claim about those characters).
//
// The space is NOT scrambled (2026-12-09): a PUA "space" isn't a line-break
// opportunity, so paragraphs either never wrapped or broke mid-word. It keeps
// U+0020 in the session font, which reveals word boundaries in the DOM - an
// accepted loss, since the scrambling only stops naive copy/scrape anyway.
const CHARSET = Array.from(
  "!\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~",
);
const PUA_START = 0xe000;

const baseFonts = new Map<FontFamily, opentype.Font>();
/**
 * Loads (once) and caches the base DejaVu font the scrambled glyphs are copied from.
 * Called by: generateSessionFontUntimed().
 */
function getBaseFont(family: FontFamily): opentype.Font {
  let font = baseFonts.get(family);
  if (!font) baseFonts.set(family, (font = opentype.parse(readFileSync(fontPath(family)))));
  return font;
}

/**
 * Deterministic seeded shuffle (xorshift32 keyed off sha256(seed)): the *same* seed (we use the
 * leaseId) always regenerates the identical font + map, so nothing has to be stored for a lease;
 * the cache below only saves work. Not cryptographically strong, and needn't be. Exported for unit
 * tests.
 * Called by: generateSessionFontUntimed().
 * @param length - number of indices to permute.
 * @param seed - the seed (a leaseId).
 * @returns the indices 0 to length-1, shuffled.
 */
export function seededPermutation(length: number, seed: string): number[] {
  const indices = Array.from({ length }, (_, i) => i);
  let state = createHash("sha256").update(seed).digest().readUInt32BE(0) || 1;
  /**
   * The next xorshift32 state. `>>> 0` keeps it unsigned; it is never 0, which would repeat
   * forever.
   */
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  // Fisher-Yates
  for (let i = indices.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices;
}

/** A generated session font: the WOFF2 bytes plus the char -> PUA code point map. */
export interface SessionFont {
  woff2: Buffer;
  // original character -> PUA code point for this session
  charMap: Record<string, number>;
}

/**
 * Builds the scrambled font for `seed` (async: WOFF2 compression): copies glyph shapes onto seeded
 * PUA code points. Space keeps U+0020.
 * Called by: generateSessionFont().
 */
async function generateSessionFontUntimed(seed: string, family: FontFamily): Promise<SessionFont> {
  const base = getBaseFont(family);
  const permutation = seededPermutation(CHARSET.length, seed);

  // OpenType requires glyph 0 to be .notdef.
  const notdefGlyph = new opentype.Glyph({
    name: ".notdef",
    advanceWidth: 0,
    path: new opentype.Path(),
  });
  const glyphs: InstanceType<typeof opentype.Glyph>[] = [notdefGlyph];
  const charMap: Record<string, number> = {};

  const space = base.charToGlyph(" ");
  glyphs.push(
    new opentype.Glyph({ name: "space", unicode: 0x20, advanceWidth: space.advanceWidth, path: new opentype.Path() }),
  );
  charMap[" "] = 0x20;

  CHARSET.forEach((ch, i) => {
    const codepoint = PUA_START + permutation[i];
    const sourceGlyph = base.charToGlyph(ch);
    glyphs.push(
      new opentype.Glyph({
        name: `pua${codepoint.toString(16)}`,
        unicode: codepoint,
        advanceWidth: sourceGlyph.advanceWidth,
        path: sourceGlyph.path,
      }),
    );
    charMap[ch] = codepoint;
  });

  const sessionFont = new opentype.Font({
    familyName: "RUDRMSession",
    styleName: "Regular",
    unitsPerEm: base.unitsPerEm,
    ascender: base.ascender,
    descender: base.descender,
    glyphs,
  });

  const ttf = Buffer.from(sessionFont.toArrayBuffer());
  const woff2 = Buffer.from(await wawoff2.compress(ttf));
  return { woff2, charMap };
}

/**
 * What the viewer does before inserting text into the DOM (scrambleText() in
 * app/pages/viewer/[id].vue has its own copy of the logic, driven by the same charMap). Used only
 * by unit tests here.
 * @param text - plaintext to scramble.
 * @param charMap - original char -> PUA code point for this session.
 * @returns the scrambled text (characters absent from the map pass through).
 */
export function scrambleText(text: string, charMap: Record<string, number>): string {
  return Array.from(text)
    .map((ch) => {
      const codepoint = charMap[ch];
      return codepoint !== undefined ? String.fromCodePoint(codepoint) : ch;
    })
    .join("");
}

// Cached by seed (leaseId): generation is a pure function of the seed, so
// repeat calls (viewer reloads, renewals on the same lease) return the
// identical font without recompressing WOFF2 every time (T-32). Bounded
// LRU; fonts are ~tens of KB each.
const FONT_CACHE_MAX = 500;
const fontCache = new Map<string, Promise<SessionFont>>();

/**
 * The session font for `seed` (async, timed as font_generate, LRU-cached by seed - see the cache
 * note above; failures are never cached).
 * Called by: api/lease/[id]/font.get.ts.
 * @param seed - the seed (a leaseId).
 */
export function generateSessionFont(seed: string, family: FontFamily = "sans"): Promise<SessionFont> {
  // The character map depends on the seed alone, so every family of a lease shares it.
  const key = family === "sans" ? seed : `${seed}/${family}`;
  const hit = fontCache.get(key);
  if (hit) {
    fontCache.delete(key);
    fontCache.set(key, hit); // LRU touch
    return hit;
  }
  const pending = timed("font_generate", () => generateSessionFontUntimed(seed, family));
  fontCache.set(key, pending);
  if (fontCache.size > FONT_CACHE_MAX) {
    // A Map iterates in insertion order, so its first key is the least recently used.
    const oldest = fontCache.keys().next().value;
    if (oldest !== undefined) fontCache.delete(oldest);
  }
  // Never cache a failure.
  pending.catch(() => fontCache.delete(key));
  return pending;
}
