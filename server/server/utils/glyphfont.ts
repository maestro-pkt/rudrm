import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
// @ts-expect-error - no published types for opentype.js
import opentype from "opentype.js";
import wawoff2 from "wawoff2";
import { timed } from "./metrics.ts";

// Per-session glyph-scrambled WOFF2 font (plan.md §5): same visual glyph
// shapes as a real font, but remapped onto randomized-per-session Private
// Use Area (PUA, U+E000-U+F8FF) code points. The client renders decrypted
// plaintext through charMap before inserting it into the DOM, so what the
// user *sees* is normal text (the custom font draws the right shapes at
// those PUA positions) but what's actually in the DOM - and therefore
// whatever a clipboard copy captures - is PUA gibberish that means nothing
// to any other font or application. This is a presentation-layer control
// only: it does not add confidentiality (the client already holds the
// decrypted plaintext to render it at all), it just sabotages naive
// select-and-copy / DOM-scraping.
//
// Base glyph shapes come from DejaVu Sans (`fonts-dejavu-core`, installed
// via apt in the Dockerfile - Bitstream Vera / DejaVu license, redistribu-
// table) rather than a font file bundled in this repo, so there's nothing
// binary to commit and no licensing question for a vendored font asset.

const BASE_FONT_PATH =
  process.env.BASE_FONT_PATH ?? "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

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

let baseFont: opentype.Font | undefined;
function getBaseFont(): opentype.Font {
  if (!baseFont) {
    baseFont = opentype.parse(readFileSync(BASE_FONT_PATH));
  }
  return baseFont;
}

// Deterministic seeded shuffle (xorshift32 keyed off sha256(seed)) so the
// *same* seed (we use the leaseId) always regenerates the identical font +
// map - no server-side cache/state needed, and a renewed lease derived
// from the same leaseId keeps rendering consistently across requests.
// Exported for unit tests.
export function seededPermutation(length: number, seed: string): number[] {
  const indices = Array.from({ length }, (_, i) => i);
  let state = createHash("sha256").update(seed).digest().readUInt32BE(0) || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  for (let i = indices.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices;
}

export interface SessionFont {
  woff2: Buffer;
  // original character -> PUA code point for this session
  charMap: Record<string, number>;
}

async function generateSessionFontUntimed(seed: string): Promise<SessionFont> {
  const base = getBaseFont();
  const permutation = seededPermutation(CHARSET.length, seed);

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

// Server-side helper matching what the client does before inserting text
// into the DOM - used by server-side tests/verification, not by the
// client at runtime (the client has its own copy of this logic in JS,
// driven by the same charMap, since it can't import server code).
export function scrambleText(text: string, charMap: Record<string, number>): string {
  return Array.from(text)
    .map((ch) => {
      const codepoint = charMap[ch];
      return codepoint !== undefined ? String.fromCodePoint(codepoint) : ch;
    })
    .join("");
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
// Cached by seed (leaseId): generation is a pure function of the seed, so
// repeat calls (viewer reloads, renewals on the same lease) return the
// identical font without recompressing WOFF2 every time (T-32). Bounded
// LRU; fonts are ~tens of KB each.
const FONT_CACHE_MAX = 500;
const fontCache = new Map<string, Promise<SessionFont>>();

export function generateSessionFont(seed: string): Promise<SessionFont> {
  const hit = fontCache.get(seed);
  if (hit) {
    fontCache.delete(seed);
    fontCache.set(seed, hit); // LRU touch
    return hit;
  }
  const pending = timed("font_generate", () => generateSessionFontUntimed(seed));
  fontCache.set(seed, pending);
  if (fontCache.size > FONT_CACHE_MAX) {
    const oldest = fontCache.keys().next().value;
    if (oldest !== undefined) fontCache.delete(oldest);
  }
  // Never cache a failure.
  pending.catch(() => fontCache.delete(seed));
  return pending;
}
