/**
 * @module utils/forensic-trace
 * Finds whose hidden mark (utils/forensic-mark.ts) a leaked picture carries. Pure image work, no
 * database: it runs in the leak tracer's own process (trace/trace-child.ts), never in the server.
 *
 * Both kinds of mark are read the same way. The leak is laid over the original, and what is left
 * after taking the original away gives one number per sign of the mark: positive if the leak leans
 * towards +1 there, negative if towards -1. A person's score is how well those agree with their
 * signs. For anyone whose mark isn't there the signs are coin flips, whatever the picture, which is
 * what makes the false-match chance in chanceOf() hold without any assumption about the leak.
 */
import opentype from "opentype.js";
import sharp from "sharp";
import { CELL, CHARSET, gridSigns, letterSigns } from "./forensic-mark.ts";
import { type FontFamily, getBaseFont } from "./glyphfont.ts";
import { type Grey, inkOf } from "./visible-trace.ts";

/** One person who could have been shown the item. */
export interface Candidate {
  id: string;
  mark: Buffer;
}
/** A picture of the item, in brightness; block is null for an image item. */
export interface Original {
  block: number | null;
  grey: Grey;
}
/** A run of the item's text in one block; words that can't be measured (bold, italic) are `skip`. */
export interface TextWord {
  text: string;
  family: FontFamily;
  skip: boolean;
}

/** Evidence for and against each sign: `signsFor` gives the signs a person would have. */
export interface Evidence {
  values: Float64Array;
  signsFor: (mark: Buffer) => Int8Array;
}

/**
 * The best candidate and the chance that a mark which isn't theirs would do as well for any one of
 * `candidates.length` people. The tail of a sum of coin flips is at most 3.18 times the normal one
 * (Pinelis 1994), whatever the weights.
 * Called by: the tracer's "match" job.
 */
export function bestMatch(
  evidence: Evidence[],
  candidates: Candidate[],
): { id: string; score: number; chance: number } | null {
  let size = 0;
  for (const e of evidence) for (const v of e.values) size += v * v;
  if (!(size > 0)) return null;
  let best: { id: string; score: number } | null = null;
  for (const c of candidates) {
    let t = 0;
    for (const e of evidence) {
      const s = e.signsFor(c.mark);
      for (let i = 0; i < s.length; i++) t += e.values[i] * s[i];
    }
    const score = t / Math.sqrt(size);
    if (!best || score > best.score) best = { id: c.id, score };
  }
  return best && { ...best, chance: chanceOf(best.score, candidates.length) };
}

/** Called by: bestMatch(), and the unit tests. */
export function chanceOf(score: number, people: number): number {
  if (score <= 1) return 1;
  // Upper bound on the normal tail: density / score.
  const tail =
    Math.exp((-score * score) / 2) / (score * Math.sqrt(2 * Math.PI));
  return Math.min(1, 3.18 * tail * people);
}

// ---------------------------------------------------------------- pictures

/** Largest side of the frame in which a picture is first looked for. */
const FRAMES = [128, 256];

/** In-place 2D Fourier transform of an n by n frame (n a power of two). Called by: locate(). */
function fft2(
  re: Float32Array,
  im: Float32Array,
  n: number,
  inverse = false,
): void {
  const cos = new Float32Array(n / 2),
    sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = (inverse ? 1 : -1) * Math.sin((2 * Math.PI * i) / n);
  }
  const a = new Float32Array(n),
    b = new Float32Array(n);
  const line = (start: number, step: number) => {
    for (let i = 0, j = 0; i < n; i++) {
      a[j] = re[start + i * step];
      b[j] = im[start + i * step];
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j |= bit;
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1,
        hop = n / len;
      for (let i = 0; i < n; i += len)
        for (let k = 0; k < half; k++) {
          const c = cos[k * hop],
            s = sin[k * hop],
            p = i + k,
            q = p + half;
          const x = a[q] * c - b[q] * s,
            y = a[q] * s + b[q] * c;
          a[q] = a[p] - x;
          b[q] = b[p] - y;
          a[p] += x;
          b[p] += y;
        }
    }
    for (let i = 0; i < n; i++) {
      re[start + i * step] = a[i];
      im[start + i * step] = b[i];
    }
  };
  for (let y = 0; y < n; y++) line(y * n, 1);
  for (let x = 0; x < n; x++) line(x, n);
}

/** A picture's edges, centred in no particular way, in an n by n frame. Called by: locate(). */
function edges(g: Grey, n: number): Float32Array {
  const out = new Float32Array(n * n);
  const { data, width: w, height: h } = g;
  for (let y = 1; y < Math.min(h, n) - 1; y++)
    for (let x = 1; x < Math.min(w, n) - 1; x++) {
      const i = y * w + x;
      out[y * n + x] = Math.min(
        60,
        Math.abs(data[i + 1] - data[i - 1]) +
          Math.abs(data[i + w] - data[i - w]),
      );
    }
  let mean = 0;
  const area = Math.min(h, n) * Math.min(w, n);
  for (const v of out) mean += v;
  mean /= area;
  for (let y = 0; y < Math.min(h, n); y++)
    for (let x = 0; x < Math.min(w, n); x++) out[y * n + x] -= mean;
  return out;
}

/** The picture at another size. */
async function resized(g: Grey, width: number, height: number): Promise<Grey> {
  const data = await sharp(g.data, {
    raw: { width: g.width, height: g.height, channels: 1 },
    limitInputPixels: false,
  })
    .resize(width, height, { fit: "fill" })
    .extractChannel(0)
    .raw()
    .toBuffer();
  return { data, width, height };
}

/** Where an original lies in the leak: leak x = original x * sx + tx, and the same for y. */
export interface Place {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
}

/** Places tried in full for one picture. */
const TRIES = 5;

/**
 * How alike two small pictures are where they overlap, `b` moved by (dx, dy) over `a`: 1 is the
 * same. -1 if less than 30% of the smaller one overlaps, where anything can look alike.
 * Called by: locate().
 */
function alikeAt(a: Grey, b: Grey, dx: number, dy: number): number {
  const x0 = Math.max(0, dx),
    y0 = Math.max(0, dy),
    x1 = Math.min(a.width, dx + b.width),
    y1 = Math.min(a.height, dy + b.height);
  if (
    x1 <= x0 ||
    y1 <= y0 ||
    (x1 - x0) * (y1 - y0) <
      0.3 * Math.min(a.width * a.height, b.width * b.height)
  )
    return -1;
  let n = 0,
    sa = 0,
    sb = 0,
    saa = 0,
    sbb = 0,
    sab = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const v = a.data[y * a.width + x],
        w = b.data[(y - dy) * b.width + x - dx];
      n++;
      sa += v;
      sb += w;
      saa += v * v;
      sbb += w * w;
      sab += v * w;
    }
  return (
    (n * sab - sa * sb) /
      (Math.sqrt((n * saa - sa * sa) * (n * sbb - sb * sb)) || 1) -
    offBy(sa / n, sb / n)
  );
}

/** What a difference in overall brightness costs: it tells the cells of an even pattern apart. */
const offBy = (a: number, b: number) => Math.abs(a - b) / 64;

/**
 * Looks for the original in the leak at every size from a tenth to four times. Edges say where it
 * could be; in a table, a form or a music staff that is many places, so brightness then ranks them.
 * Called by: pictureEvidence().
 * @returns places worth trying, best first; empty if nothing stands out.
 */
async function locate(
  leak: Grey,
  original: Grey,
  side: number,
): Promise<Place[]> {
  const n = side * 4;
  const shrink = Math.min(1, side / Math.max(original.width, original.height));
  const small = await resized(
    original,
    Math.max(8, Math.round(original.width * shrink)),
    Math.max(8, Math.round(original.height * shrink)),
  );
  const oRe = edges(small, n),
    oIm = new Float32Array(n * n);
  fft2(oRe, oIm, n);
  const found: {
    peak: number;
    alike: number;
    scale: number;
    x: number;
    y: number;
  }[] = [];
  for (let scale = 0.1; scale <= 4.2; scale *= 1.05) {
    const w = Math.round((leak.width * shrink) / scale),
      h = Math.round((leak.height * shrink) / scale);
    if (w < 16 || h < 16 || w > n - small.width || h > n - small.height)
      continue;
    const view = await resized(leak, w, h);
    const re = edges(view, n),
      im = new Float32Array(n * n);
    fft2(re, im, n);
    // Correlation, with every frequency counted by the square root of its strength.
    for (let i = 0; i < re.length; i++) {
      const a = re[i] * oRe[i] + im[i] * oIm[i],
        b = im[i] * oRe[i] - re[i] * oIm[i];
      const m = Math.sqrt(Math.hypot(a, b)) || 1;
      re[i] = a / m;
      im[i] = b / m;
    }
    fft2(re, im, n, true);
    let power = 0;
    for (const v of re) power += v * v;
    const rms = Math.sqrt(power / re.length);
    // Low, since a wrong place can't point at anyone: it only finds no mark.
    const peaks: { v: number; i: number }[] = [];
    for (let i = 0; i < re.length; i++) {
      if (re[i] < 8 * rms) continue;
      const x = i % n,
        y = (i - x) / n;
      const row = y * n,
        up = ((y + n - 1) % n) * n,
        down = ((y + 1) % n) * n,
        l = (x + n - 1) % n,
        r = (x + 1) % n;
      if (re[i] >= Math.max(re[row + l], re[row + r], re[up + x], re[down + x]))
        peaks.push({ v: re[i] / rms, i });
    }
    for (const { v, i } of peaks.sort((a, b) => b.v - a.v).slice(0, 60)) {
      const px = i % n,
        py = Math.floor(i / n);
      const x = px > n / 2 ? px - n : px,
        y = py > n / 2 ? py - n : py;
      const alike = alikeAt(view, small, x, y);
      if (alike > 0) found.push({ peak: v, alike, scale, x, y });
    }
  }
  const best = [...found].sort((a, b) => b.alike - a.alike).slice(0, TRIES - 2);
  for (const f of found.sort((a, b) => b.peak - a.peak).slice(0, 2))
    if (!best.includes(f)) best.push(f);
  return best.map(({ scale: s, x, y }) => ({
    sx: s,
    sy: s,
    tx: (x * s) / shrink,
    ty: (y * s) / shrink,
  }));
}

/** The place where the leak and the original are most alike, or null. Called by: pictureEvidence(). */
async function placeOf(leak: Grey, original: Grey): Promise<Place | null> {
  for (const side of FRAMES) {
    // Every candidate on shrunken pictures, which is quick; then the best few at full size.
    const tries: { place: Place; rank: number }[] = [];
    for (const rough of await locate(leak, original, side)) {
      const fine = await refine(leak, original, rough, [0.125, 0.25, 0.5]);
      tries.push(fine && fine.rank ? fine : { place: rough, rank: 0 });
    }
    let best: { place: Place; alike: number; rank: number } | null = null;
    for (const { place } of tries.sort((a, b) => b.rank - a.rank).slice(0, 2)) {
      const fine = await refine(leak, original, place, [1]);
      if (fine && (!best || fine.rank > best.rank)) best = fine;
      if (best && best.rank > 0.9) break;
    }
    if (best && best.alike >= 0.6) return best.place;
  }
  return null;
}

/** Brightness between pixels. */
function sample(g: Grey, x: number, y: number): number {
  const x0 = Math.max(0, Math.min(g.width - 2, Math.floor(x))),
    y0 = Math.max(0, Math.min(g.height - 2, Math.floor(y)));
  const u = x - x0,
    v = y - y0,
    i = y0 * g.width + x0;
  return (
    (g.data[i] * (1 - u) + g.data[i + 1] * u) * (1 - v) +
    (g.data[i + g.width] * (1 - u) + g.data[i + g.width + 1] * u) * v
  );
}

/** Solves a small set of linear equations; null if they have no single answer. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++)
      if (Math.abs(m[j][i]) > Math.abs(m[p][i])) p = j;
    if (Math.abs(m[p][i]) < 1e-12) return null;
    [m[i], m[p]] = [m[p], m[i]];
    for (let j = 0; j < n; j++)
      if (j !== i) {
        const q = m[j][i] / m[i][i];
        for (let k = i; k <= n; k++) m[j][k] -= q * m[i][k];
      }
  }
  return m.map((r, i) => r[n] / r[i]);
}

/** The part of the leak the original covers, as [from, to) leak pixels. */
function overlap(leak: Grey, original: Grey, p: Place) {
  const x0 = Math.max(1, Math.ceil(p.tx + 1)),
    y0 = Math.max(1, Math.ceil(p.ty + 1));
  const x1 = Math.min(
    leak.width - 1,
    Math.floor(p.tx + original.width * p.sx - 1),
  );
  const y1 = Math.min(
    leak.height - 1,
    Math.floor(p.ty + original.height * p.sy - 1),
  );
  return { x0, y0, x1, y1 };
}

/** The original as drawn in the leak, at the size it has there. */
const drawn = (original: Grey, p: Place) =>
  resized(
    original,
    Math.max(8, Math.round(original.width * p.sx)),
    Math.max(8, Math.round(original.height * p.sy)),
  );

/**
 * Improves a rough place to a small part of a pixel, by least squares on brightness, first on
 * shrunken pictures and then on the full ones.
 * Called by: placeOf().
 * @returns the place, how alike the two are there (1 is the same) and that less offBy(), or null if
 *   it slipped away.
 */
async function refine(
  leak: Grey,
  original: Grey,
  rough: Place,
  zooms: number[],
): Promise<{ place: Place; alike: number; rank: number } | null> {
  let p = { ...rough };
  let alike = 0,
    rank = 0;
  for (const zoom of zooms) {
    if (Math.min(leak.width, leak.height) * zoom < 48 && zoom < 1) continue;
    const l =
      zoom === 1
        ? leak
        : await resized(
            leak,
            Math.round(leak.width * zoom),
            Math.round(leak.height * zoom),
          );
    const zx = l.width / leak.width,
      zy = l.height / leak.height;
    for (let round = 0; round < 12; round++) {
      const q: Place = {
        sx: p.sx * zx,
        sy: p.sy * zy,
        tx: p.tx * zx,
        ty: p.ty * zy,
      };
      const o = await drawn(original, q);
      // From here on `o` stands for the original: kx and ky are what's left of the scale.
      const kx = (original.width * q.sx) / o.width,
        ky = (original.height * q.sy) / o.height;
      const { x0, y0, x1, y1 } = overlap(l, original, q);
      if (x1 - x0 < 12 || y1 - y0 < 12) return null;
      const step = Math.max(
        1,
        Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 60_000)),
      );
      const A = Array.from({ length: 6 }, () =>
          Array.from({ length: 6 }, () => 0),
        ),
        B = Array.from({ length: 6 }, () => 0);
      let n = 0,
        sl = 0,
        so = 0,
        sll = 0,
        soo = 0,
        slo = 0;
      for (let y = y0; y < y1; y += step)
        for (let x = x0; x < x1; x += step) {
          const ox = (x + 0.5 - q.tx) / kx - 0.5,
            oy = (y + 0.5 - q.ty) / ky - 0.5;
          const v = sample(o, ox, oy),
            t = l.data[y * l.width + x];
          const gx = (sample(o, ox + 1, oy) - sample(o, ox - 1, oy)) / 2,
            gy = (sample(o, ox, oy + 1) - sample(o, ox, oy - 1)) / 2;
          n++;
          sl += t;
          so += v;
          sll += t * t;
          soo += v * v;
          slo += t * v;
          const row = [
            -gx,
            -gy,
            (-gx * ox) / o.width,
            (-gy * oy) / o.height,
            v / 128,
            1,
          ];
          // Something drawn over it pulls only so hard, but a thin line slightly out of place must pull.
          const e = Math.max(-80, Math.min(80, t - v));
          for (let i = 0; i < 6; i++) {
            B[i] += row[i] * e;
            for (let j = 0; j < 6; j++) A[i][j] += row[i] * row[j];
          }
        }
      alike =
        (n * slo - sl * so) /
        (Math.sqrt((n * sll - sl * sl) * (n * soo - so * so)) || 1);
      rank = alike - offBy(sl / n, so / n);
      for (let i = 0; i < 6; i++) A[i][i] += 1e-3 * n;
      const d = solve(A, B);
      if (!d) return null;
      const cap = (v: number, m: number) => Math.max(-m, Math.min(m, v));
      const [dx, dy, dw, dh] = [
        cap(d[0], 3),
        cap(d[1], 3),
        cap(d[2], 6),
        cap(d[3], 6),
      ];
      p = {
        sx: p.sx * (1 + dw / o.width),
        sy: p.sy * (1 + dh / o.height),
        tx: p.tx + dx / zx,
        ty: p.ty + dy / zy,
      };
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dw) + Math.abs(dh) < 0.02)
        break;
    }
  }
  return { place: p, alike, rank };
}

/**
 * What a leak says about the marks of one picture.
 * Called by: the tracer's "match" job.
 * @returns null if the picture isn't in the leak.
 */
export async function pictureEvidence(
  leak: Grey,
  original: Original,
): Promise<Evidence | null> {
  const place = await placeOf(leak, original.grey);
  if (!place) return null;
  const o = await drawn(original.grey, place);
  const kx = (original.grey.width * place.sx) / o.width,
    ky = (original.grey.height * place.sy) / o.height;
  const { x0, y0, x1, y1 } = overlap(leak, original.grey, place);
  const cols = Math.ceil(original.grey.width / CELL) + 1,
    rows = Math.ceil(original.grey.height / CELL) + 1;
  const sum = new Float64Array(cols * rows),
    weight = new Float64Array(cols * rows);
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const ox = (x + 0.5 - place.tx) / kx - 0.5,
        oy = (y + 0.5 - place.ty) / ky - 0.5;
      const d = leak.data[y * leak.width + x] - sample(o, ox, oy);
      if (Math.abs(d) > 12) continue; // the visible label, or something drawn over it
      const slope =
        Math.abs(sample(o, ox + 1, oy) - sample(o, ox - 1, oy)) +
        Math.abs(sample(o, ox, oy + 1) - sample(o, ox, oy - 1));
      const w = 1 / (1 + slope / 8);
      const gx = (x + 0.5 - place.tx) / place.sx / CELL,
        gy = (y + 0.5 - place.ty) / place.sy / CELL;
      const c = Math.floor(gx),
        r = Math.floor(gy),
        u = gx - c,
        v = gy - r;
      if (c < 0 || r < 0 || c + 1 >= cols || r + 1 >= rows) continue;
      const at = r * cols + c;
      for (const [i, share] of [
        [at, (1 - u) * (1 - v)],
        [at + 1, u * (1 - v)],
        [at + cols, (1 - u) * v],
        [at + cols + 1, u * v],
      ] as const) {
        sum[i] += Math.max(-4, Math.min(4, d)) * w * share;
        weight[i] += w * share;
      }
    }
  // Brightness that is off over a wider area (a colour profile, a theme) says nothing: compare each
  // point with those around it.
  const values = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (weight[i] < 0.5) continue;
      let s = 0,
        w = 0;
      for (let j = Math.max(0, r - 2); j <= Math.min(rows - 1, r + 2); j++)
        for (let k = Math.max(0, c - 2); k <= Math.min(cols - 1, c + 2); k++) {
          s += sum[j * cols + k];
          w += weight[j * cols + k];
        }
      values[i] =
        Math.max(-2, Math.min(2, sum[i] / weight[i] - s / w)) *
        Math.sqrt(weight[i]);
    }
  return {
    values,
    signsFor: (mark) => gridSigns(mark, original.block, 0, 0, cols, rows),
  };
}

// ---------------------------------------------------------------- text

const INDEX = new Map(CHARSET.map((c, i) => [c, i]));

/** A word's place in its font, in em: ink from `a` to `b` when it starts at 0, and its advance. */
interface Measured extends TextWord {
  a: number;
  b: number;
  advance: number;
  space: number;
  ok: boolean;
}

/** Called by: textEvidence(). */
function measured(words: TextWord[]): Measured[] {
  return words.map((w) => {
    const font: opentype.Font = getBaseFont(w.family);
    const em = font.unitsPerEm;
    const glyphs = [...w.text].map((c) =>
      INDEX.has(c) ? font.charToGlyph(c) : null,
    );
    const ok = glyphs.length > 0 && glyphs.every(Boolean);
    let pen = 0,
      a = Infinity,
      b = 0;
    for (const g of glyphs) {
      if (!g) break;
      const box = g.getBoundingBox();
      a = Math.min(a, pen + box.x1);
      b = Math.max(b, pen + box.x2);
      pen += g.advanceWidth ?? 0;
    }
    return {
      ...w,
      a: a / em,
      b: b / em,
      advance: pen / em,
      space: (font.charToGlyph(" ").advanceWidth ?? 0) / em,
      ok,
    };
  });
}

/** A word-sized patch of ink. */
interface Patch {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * Lines of words in the leak, found by joining touching pixels into letters and letters into words.
 * The visible marks are too faint to count.
 * Called by: textEvidence().
 */
function findLines(
  ink: Float32Array,
  width: number,
  height: number,
  strong: number,
): Patch[][] {
  // Letters: pixels that touch.
  const label = new Int32Array(width * height).fill(-1);
  const letters: Patch[] = [];
  const stack: number[] = [];
  for (let i = 0; i < ink.length; i++) {
    if (ink[i] < strong || label[i] >= 0) continue;
    const p: Patch = { x0: width, x1: 0, y0: height, y1: 0 };
    stack.push(i);
    label[i] = letters.length;
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % width,
        y = (j - x) / width;
      p.x0 = Math.min(p.x0, x);
      p.x1 = Math.max(p.x1, x + 1);
      p.y0 = Math.min(p.y0, y);
      p.y1 = Math.max(p.y1, y + 1);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx,
            ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const k = ny * width + nx;
          if (ink[k] >= strong && label[k] < 0) {
            label[k] = letters.length;
            stack.push(k);
          }
        }
    }
    letters.push(p);
  }
  const heights = letters
    .map((l) => l.y1 - l.y0)
    .filter((h) => h >= 3)
    .sort((a, b) => a - b);
  if (heights.length < 10) return [];
  const x = heights[heights.length >> 1]; // about the height of an x
  // Lines: letters whose middles are level with the last one, close to its right.
  const lines: { items: Patch[]; mid: number }[] = [];
  for (const l of letters
    .filter((l) => l.y1 - l.y0 < 6 * x && l.x1 - l.x0 < 30 * x)
    .sort((a, b) => a.x0 - b.x0)) {
    const mid = (l.y0 + l.y1) / 2;
    const small = l.y1 - l.y0 < 0.7 * x;
    let best: (typeof lines)[number] | null = null;
    for (const line of lines) {
      const last = line.items[line.items.length - 1];
      if (l.x0 - last.x1 > 3 * x) continue;
      if (
        Math.abs(line.mid - mid) < (small ? 1.2 : 0.75) * x &&
        (!best || Math.abs(best.mid - mid) > Math.abs(line.mid - mid))
      )
        best = line;
    }
    if (best) {
      best.items.push(l);
      if (!small) best.mid += (mid - best.mid) / Math.min(best.items.length, 8);
    } else lines.push({ items: [l], mid });
  }
  // Words: a gap of about half an x or more. A space is 0.32 em and an x 0.55 em.
  return lines
    .filter((l) => l.items.length > 3)
    .map(({ items }) => {
      const words: Patch[] = [];
      for (const l of items) {
        const w = words[words.length - 1];
        if (w && l.x0 - w.x1 < 0.42 * x) {
          w.x1 = Math.max(w.x1, l.x1);
          w.y0 = Math.min(w.y0, l.y0);
          w.y1 = Math.max(w.y1, l.y1);
        } else words.push({ ...l });
      }
      return words;
    });
}

/** Words in a row that were recognised: which, and the fit x = o + f * em + g * (word number). */
interface Run {
  line: Patch[];
  first: number;
  word: number;
  count: number;
  o: number;
  f: number;
  g: number;
}

/** Least-squares fit of `count` patches to words from `word`; error in em. Called by: findRun(). */
function fit(
  line: Patch[],
  first: number,
  text: Measured[],
  word: number,
  count: number,
) {
  const A = Array.from({ length: 4 }, () => [0, 0, 0, 0]),
    B = [0, 0, 0, 0];
  let pen = 0;
  const rows: [number[], number][] = [];
  for (let i = 0; i < count; i++) {
    const w = text[word + i],
      p = line[first + i];
    // Edges may all be read a little early or late, by the same amount.
    rows.push([[1, pen + w.a, i, 1], p.x0], [[1, pen + w.b, i, -1], p.x1]);
    pen += w.advance + w.space;
  }
  for (const [r, v] of rows)
    for (let i = 0; i < 4; i++) {
      B[i] += r[i] * v;
      for (let j = 0; j < 4; j++) A[i][j] += r[i] * r[j];
    }
  const s = solve(A, B);
  if (!s || s[1] < 4) return null;
  let e = 0;
  for (const [r, v] of rows)
    e += (r[0] * s[0] + r[1] * s[1] + r[2] * s[2] + r[3] * s[3] - v) ** 2;
  return {
    o: s[0],
    f: s[1],
    g: s[2],
    edge: s[3],
    error: Math.sqrt(e / (rows.length - 4)) / s[1],
  };
}

const SEED = 5; // words needed to recognise a place in the text
const CLOSE = 0.07; // em

/** Finds a line's words in the text by their widths alone. Called by: textEvidence(). */
function findRun(
  line: Patch[],
  text: Measured[],
  starts: Int32Array,
): Run | null {
  for (let first = 0; first + SEED <= line.length; first++) {
    let best: { word: number; error: number } | null = null;
    const w0 = line[first].x1 - line[first].x0,
      span = line[first + SEED - 1].x1 - line[first].x0;
    for (const word of starts) {
      // Quick look before the full fit: the first word's share of the whole.
      const t = text[word];
      let pen = 0;
      for (let i = 0; i < SEED - 1; i++)
        pen += text[word + i].advance + text[word + i].space;
      const whole = pen + text[word + SEED - 1].b - t.a;
      if (Math.abs(((t.b - t.a) / whole) * span - w0) > (span / whole) * 0.35)
        continue;
      const r = fit(line, first, text, word, SEED);
      if (
        r &&
        r.error < CLOSE &&
        Math.abs(r.g) < r.f &&
        Math.abs(r.edge) < 0.15 * r.f &&
        (!best || r.error < best.error)
      )
        best = { word, error: r.error };
    }
    if (!best) continue;
    let count = SEED;
    let good = fit(line, first, text, best.word, count)!;
    while (first + count < line.length && text[best.word + count]?.ok) {
      const more = fit(line, first, text, best.word, count + 1);
      if (!more || more.error > CLOSE) break;
      good = more;
      count++;
    }
    return {
      line,
      first,
      word: best.word,
      count,
      o: good.o,
      f: good.f,
      g: good.g,
    };
  }
  return null;
}

/** Where each letter of a run sits, against the font's own: [character, right, up] in em. */
async function measureRun(
  ink: Float32Array,
  width: number,
  height: number,
  run: Run,
  text: Measured[],
): Promise<([number, number, number] | null)[]> {
  const words = run.line.slice(run.first, run.first + run.count);
  const top = Math.max(
    0,
    Math.floor(Math.min(...words.map((w) => w.y0)) - run.f),
  );
  const bottom = Math.min(
    height,
    Math.ceil(Math.max(...words.map((w) => w.y1)) + run.f),
  );
  const left = Math.max(0, Math.floor(words[0].x0 - run.f)),
    right = Math.min(width, Math.ceil(words[words.length - 1].x1 + run.f));
  const w = right - left,
    h = bottom - top;
  if (w < 8 || h < 8 || w > 8000) return [];
  const img = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      img[y * w + x] = ink[(top + y) * width + left + x];

  /** The run as its font draws it, and each letter's box. */
  const draw = async (o: number, f: number, base: number) => {
    let d = "";
    const boxes: ({ c: number; a: number; b: number; skip: boolean } | null)[] =
      [];
    let pen = 0;
    for (let i = 0; i < run.count; i++) {
      const t = text[run.word + i];
      const font = getBaseFont(t.family),
        s = f / font.unitsPerEm;
      for (const ch of t.text) {
        const g = font.charToGlyph(ch);
        const x = o - left + pen * f + i * run.g;
        const X = (v: number) => (x + v * s).toFixed(3),
          Y = (v: number) => (base - v * s).toFixed(3);
        for (const k of g.path.commands as {
          type: string;
          x: number;
          y: number;
          x1: number;
          y1: number;
          x2: number;
          y2: number;
        }[]) {
          if (k.type === "Z") d += "Z";
          else
            d +=
              k.type +
              (k.type === "C" || k.type === "Q"
                ? `${X(k.x1)} ${Y(k.y1)} `
                : "") +
              (k.type === "C" ? `${X(k.x2)} ${Y(k.y2)} ` : "") +
              `${X(k.x)} ${Y(k.y)}`;
        }
        const advance = (g.advanceWidth ?? 0) / font.unitsPerEm;
        boxes.push({
          c: INDEX.get(ch)!,
          a: x,
          b: x + advance * f,
          skip: t.skip,
        });
        pen += advance;
      }
      pen += t.space;
      boxes.push(null);
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#fff"/><path d="${d}"/></svg>`;
    const raw = await sharp(Buffer.from(svg))
      .greyscale()
      .extractChannel(0)
      .raw()
      .toBuffer();
    return { model: Float32Array.from(raw, (v) => 1 - v / 255), boxes };
  };

  // The baseline: slide the drawn line down over the picture and take the best fit.
  let { o, f } = run;
  const guess = Math.round(run.f * 1.3);
  const first = await draw(o, f, guess);
  let base = guess,
    top1 = -1;
  for (let dy = -guess; dy < h; dy++) {
    let t = 0;
    for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y++)
      for (let x = 0; x < w; x += 1)
        t += first.model[y * w + x] * img[(y + dy) * w + x];
    if (t > top1) {
      top1 = t;
      base = guess + dy;
    }
  }
  const slope = (m: Float32Array) => {
    const gx = new Float32Array(w * h),
      gy = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        gx[i] = -(m[i + 1] - m[i - 1]) / 2;
        gy[i] = -(m[i + w] - m[i - w]) / 2;
      }
    return { gx, gy };
  };
  const length = words[words.length - 1].x1 - words[0].x0;
  let gain = 1;
  let now = first;
  let g = slope(first.model);
  for (let round = 0; round < 6; round++) {
    now = await draw(o, f, base);
    g = slope(now.model);
    let a = 0,
      b = 0;
    for (let i = 0; i < img.length; i++) {
      a += img[i] * now.model[i];
      b += now.model[i] ** 2;
    }
    gain = a / (b || 1) || 1;
    const A = [
        [1e-6, 0, 0],
        [0, 1e-6, 0],
        [0, 0, 1e-6],
      ],
      B = [0, 0, 0];
    const from = o - left;
    for (let i = 0; i < img.length; i++) {
      if (!g.gx[i] && !g.gy[i]) continue;
      const row = [g.gx[i], g.gy[i], (g.gx[i] * ((i % w) - from)) / length],
        e = img[i] / gain - now.model[i];
      for (let j = 0; j < 3; j++) {
        B[j] += row[j] * e;
        for (let k = 0; k < 3; k++) A[j][k] += row[j] * row[k];
      }
    }
    const d = solve(A, B);
    if (!d) return [];
    const cap = (v: number) => Math.max(-1.5, Math.min(1.5, v));
    o += cap(d[0]);
    base += cap(d[1]);
    f *= 1 + cap(d[2]) / length;
  }
  // Is it really this text? A wrong guess fits badly.
  let ab = 0,
    aa = 0,
    bb = 0;
  for (
    let y = Math.max(0, Math.floor(base - 0.8 * f));
    y < Math.min(h, base + 0.25 * f);
    y++
  )
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      ab += img[i] * now.model[i];
      aa += img[i] ** 2;
      bb += now.model[i] ** 2;
    }
  if (ab / Math.sqrt(aa * bb || 1) < 0.75) return [];

  const y0 = Math.max(1, Math.floor(base - 0.95 * f)),
    y1 = Math.min(h - 1, Math.ceil(base + 0.28 * f));
  return now.boxes.map((box) => {
    if (!box || box.skip) return null;
    let xx = 1e-6,
      yy = 1e-6,
      xy = 0,
      bx = 0,
      by = 0;
    for (let y = y0; y < y1; y++)
      for (
        let x = Math.max(1, Math.floor(box.a));
        x < Math.min(w - 1, Math.ceil(box.b));
        x++
      ) {
        const i = y * w + x,
          e = img[i] / gain - now.model[i],
          p = g.gx[i],
          q = g.gy[i];
        xx += p * p;
        yy += q * q;
        xy += p * q;
        bx += p * e;
        by += q * e;
      }
    const det = xx * yy - xy * xy || 1;
    return [
      box.c,
      (bx * yy - by * xy) / det / f,
      -(by * xx - bx * xy) / det / f,
    ];
  });
}

/**
 * What a leak says about the letter shifts, one set of evidence for each font family.
 * Called by: the tracer's "match" job.
 * @param text - the item's words in reading order.
 * @returns also how many letters were measured.
 */
export async function textEvidence(
  leak: Grey,
  text: TextWord[],
): Promise<{ evidence: Evidence[]; letters: number }> {
  const ink = inkOf(leak);
  const { width, height } = leak;
  const sorted = Float32Array.from(ink)
    .filter((v) => v > 20)
    .sort();
  const full = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
  if (full < 40) return { evidence: [], letters: 0 };
  const words = measured(text);
  const starts = Int32Array.from(words.keys()).filter(
    (i) =>
      i + SEED <= words.length && words.slice(i, i + SEED).every((w) => w.ok),
  );
  for (let i = 0; i < ink.length; i++) ink[i] = Math.min(1, ink[i] / full);

  const n = CHARSET.length;
  const families = new Map<
    FontFamily,
    { sum: Float64Array; seen: Float64Array }
  >();
  let letters = 0;
  const cap = (v: number) => Math.max(-0.06, Math.min(0.06, v));
  for (const line of findLines(ink, width, height, 0.45)) {
    const run = findRun(line, words, starts);
    if (!run) continue;
    const shifts = await measureRun(ink, width, height, run, words);
    // Letters of one run can be of two families; which, by position.
    const family = words
      .slice(run.word, run.word + run.count)
      .flatMap((w) => [...[...w.text].map(() => w.family), null]);
    shifts.forEach((s, i) => {
      if (!s) return;
      // Against its neighbours, so that a slightly wrong line position doesn't count.
      let mx = 0,
        my = 0,
        m = 0;
      for (
        let k = Math.max(0, i - 6);
        k <= Math.min(shifts.length - 1, i + 6);
        k++
      ) {
        const o = shifts[k];
        if (o) {
          mx += cap(o[1]);
          my += cap(o[2]);
          m++;
        }
      }
      if (m < 4) return;
      const f = family[i]!;
      const e = families.get(f) ?? {
        sum: new Float64Array(2 * n),
        seen: new Float64Array(n),
      };
      families.set(f, e);
      e.sum[s[0]] += cap(s[1] - mx / m);
      e.sum[n + s[0]] += cap(s[2] - my / m);
      e.seen[s[0]]++;
      letters++;
    });
  }
  const evidence = [...families].map(([family, { sum, seen }]): Evidence => ({
    values: sum.map((v, i) => (seen[i % n] ? v / Math.sqrt(seen[i % n]) : 0)),
    signsFor: (mark) => letterSigns(mark, family),
  }));
  return { evidence, letters };
}
