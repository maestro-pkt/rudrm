/**
 * @module utils/visible-trace
 * Reads the visible marks (shared/visible-mark.ts) back from a picture of a protected text: the
 * Morse under the lines and the digits down the sides. Pure; works on brightness only. Runs in the
 * leak tracer's own process (trace/trace-child.ts), never in the server.
 */
import {
  DIGIT,
  DIGIT_PATHS,
  MORSE_DIGITS,
  morseMarks,
  SIDE,
} from "../../shared/visible-mark.ts";

/** Brightness 0-255, row by row. */
export interface Grey {
  data: Uint8Array;
  width: number;
  height: number;
}

/** What was read, and in how many places. The two halves of a Morse mark are on different lines. */
export interface MarkReading {
  userNumber: string | null;
  viewCode: string | null;
  seen: number;
}

/** Where the text is in the picture, as the Morse shows it. */
export interface TextArea {
  scale: number;
  top: number;
  bottom: number;
}

/** How much each pixel differs from the page, in the direction of the ink (dark or light theme). */
export function inkOf({ data, width, height }: Grey): Float32Array {
  const histogram = new Uint32Array(256);
  for (const v of data) histogram[v]++;
  let paper = 0;
  for (let v = 1; v < 256; v++) if (histogram[v] > histogram[paper]) paper = v;
  const sign = paper > 127 ? 1 : -1;
  const ink = new Float32Array(width * height);
  for (let i = 0; i < ink.length; i++)
    ink[i] = Math.max(0, sign * (paper - data[i]));
  return ink;
}

const DIGIT_OF = new Map(
  Object.entries(MORSE_DIGITS).map(([d, code]) => [code, d]),
);

/** One repeat of a number or code in a row, and its length in pixels. */
interface Group {
  digits: string;
  length: number;
}

/** The digit groups of one row of pixels. Called by: readMorse(). */
function morseRow(row: Float32Array): Group[] {
  const on = [...row].filter((v) => v > 10).sort((a, b) => a - b);
  if (on.length < 20) return [];
  const half = on[Math.floor(on.length * 0.7)] / 2;
  // Marks as [start, end], with the edges placed between pixels.
  const runs: [number, number][] = [];
  let start = row[0] > half ? 0 : -1;
  for (let x = 1; x < row.length; x++) {
    if (row[x - 1] > half === row[x] > half) continue;
    const edge = x - 1 + (half - row[x - 1]) / (row[x] - row[x - 1]);
    if (start < 0) start = edge;
    else {
      runs.push([start, edge]);
      start = -1;
    }
  }
  if (runs.length < 15) return [];
  // A mark and the gap after it are 2 units or more; half of the common shortest is the unit.
  const steps = runs
    .slice(1)
    .map((r, i) => r[0] - runs[i][0])
    .sort((a, b) => a - b);
  const short = steps.slice(0, Math.ceil(steps.length * 0.3));
  let best: { groups: Group[]; good: number } | null = null;
  for (const unit of [
    short[short.length >> 1] / 2,
    short[short.length >> 1] / 4,
    short[0] / 2,
  ]) {
    if (unit < 0.8) continue;
    const groups: Group[] = [];
    let from = runs[0][0];
    // null while it isn't known that a repeat starts here: only after enough empty space.
    let group: string | null = runs[0][0] > 9 * unit ? "" : null;
    let symbols = "";
    let good = 0;
    const digit = () => {
      const d = DIGIT_OF.get(symbols);
      if (d) good++;
      if (group !== null) group += d ?? "?";
      symbols = "";
    };
    runs.forEach(([a, b], i) => {
      symbols += b - a > 2 * unit ? "-" : ".";
      const gap = i + 1 < runs.length ? runs[i + 1][0] - b : Infinity;
      if (gap < 2 * unit) return;
      digit();
      if (gap < 5 * unit) return;
      if (group && gap < 9 * unit)
        groups.push({ digits: group, length: b + gap - from });
      group = "";
      from = b + gap;
    });
    if (!best || good > best.good) best = { groups, good };
  }
  return best?.groups ?? [];
}

/** The most common entry, if it was seen at least twice and well ahead of the next. */
function winner(votes: Map<string, number>): [string, number] | null {
  const [first, second] = [...votes].sort((a, b) => b[1] - a[1]);
  return first && first[1] >= 2 && first[1] >= 2 * (second?.[1] ?? 0)
    ? first
    : null;
}
const vote = (votes: Map<string, number>, key: string) =>
  votes.set(key, (votes.get(key) ?? 0) + 1);

/**
 * The Morse marks. Every line repeats them, so readings are settled by vote.
 * Called by: the tracer's "read" job.
 * @returns also `text`: how many image pixels a page pixel is, and the first and last row with a
 *   mark; null if nothing was read.
 */
export function readMorse(grey: Grey): MarkReading & { text: TextArea | null } {
  const ink = inkOf(grey);
  const { width, height } = grey;
  const numbers = new Map<string, number>();
  const codes = new Map<string, number>();
  const units: number[] = [];
  let top = height,
    bottom = 0;
  for (let y = 0; y < height; y++) {
    for (const { digits, length } of morseRow(
      ink.subarray(y * width, (y + 1) * width),
    )) {
      if (/^[1-9]\d{6}$/.test(digits)) vote(numbers, digits);
      else if (/^\d{6}$/.test(digits)) vote(codes, digits);
      else continue;
      units.push(length / morseMarks(digits).units);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  const number = winner(numbers);
  const code = winner(codes);
  units.sort((a, b) => a - b);
  return {
    userNumber: number?.[0] ?? null,
    viewCode: code?.[0] ?? null,
    seen: (number?.[1] ?? 0) + (code?.[1] ?? 0),
    text:
      number || code
        ? { scale: units[units.length >> 1] / 3, top, bottom }
        : null,
  };
}

/** Strips are read at this many samples per page pixel, whatever the size of the image. */
const FINE = 2;
const CELL_W = DIGIT.pitch * FINE,
  CELL_H = (DIGIT.height + 4) * FINE;
const PAIR_LENGTH = 14;
const PERIOD = PAIR_LENGTH * DIGIT.pitch + SIDE.gap;

/** Takes away the mean and scales to length 1, so that a dot product is a correlation; false if flat. */
function normalise(v: Float32Array): boolean {
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let len = 0;
  for (let i = 0; i < v.length; i++) {
    v[i] -= mean;
    len += v[i] ** 2;
  }
  if (len < v.length) return false;
  len = Math.sqrt(len);
  for (let i = 0; i < v.length; i++) v[i] /= len;
  return true;
}

/** Each digit as it looks when a page pixel is `scale` image pixels, in a box one pitch long. */
function digitShapes(scale: number): { key: string; ink: Float32Array }[] {
  const soft = Math.max(1, 1 / scale); // width of an edge, in page pixels
  return Object.entries(DIGIT_PATHS).map(([key, path]) => {
    const lines: [number, number, number, number][] = [];
    let x = 0,
      y = 0,
      mx = 0,
      my = 0;
    for (const [, op, args] of path.matchAll(/([MLHVZ])([^MLHVZ]*)/g)) {
      const n = args.trim().split(/\s+/).map(Number);
      const [px, py] = [x, y];
      if (op === "M") {
        [x, y] = n;
        [mx, my] = n;
        continue;
      }
      if (op === "L") [x, y] = n;
      if (op === "H") x = n[0];
      if (op === "V") y = n[0];
      if (op === "Z") [x, y] = [mx, my];
      lines.push([px, py, x, y]);
    }
    const ink = new Float32Array(CELL_W * CELL_H);
    for (let j = 0; j < CELL_H; j++) {
      for (let i = 0; i < CELL_W; i++) {
        // The digit's own box starts 3 page pixels in, so that a stroke at its left edge isn't cut.
        const cx = (i + 0.5) / FINE - 3,
          cy = (j + 0.5) / FINE - 2;
        let d = Infinity;
        for (const [ax, ay, bx, by] of lines) {
          const [ux, uy] = [bx - ax, by - ay];
          const t = Math.max(
            0,
            Math.min(
              1,
              ((cx - ax) * ux + (cy - ay) * uy) / (ux * ux + uy * uy || 1),
            ),
          );
          d = Math.min(d, Math.hypot(cx - ax - t * ux, cy - ay - t * uy));
        }
        ink[j * CELL_W + i] =
          100 * Math.max(0, Math.min(1, (DIGIT.stroke / 2 - d) / soft + 0.5));
      }
    }
    normalise(ink);
    return { key, ink };
  });
}

/**
 * The number and code down the sides.
 * Called by: the tracer's "read" job.
 * @param text - from readMorse(). The strips run beside it, and the rest of a screenshot (the page's
 *   header, say) would hide them. Without it the whole picture is read, at common sizes.
 */
export function readSides(whole: Grey, text: TextArea | null): MarkReading {
  const scale = text?.scale ?? null;
  // Digits under 5 pixels high can be taken for each other.
  if (scale && scale < 0.6)
    return { userNumber: null, viewCode: null, seen: 0 };
  // They start a little above the first line and end a little below the last.
  const from = text ? Math.max(0, Math.round(text.top - 60 * text.scale)) : 0;
  const to = text
    ? Math.min(whole.height, Math.round(text.bottom + 35 * text.scale))
    : whole.height;
  const grey: Grey = {
    data: whole.data.subarray(from * whole.width, to * whole.width),
    width: whole.width,
    height: to - from,
  };
  const ink = inkOf(grey);
  // The strips are fainter than text: anything darker counts as no more than they are.
  for (let i = 0; i < ink.length; i++) ink[i] = Math.min(ink[i], 90);
  for (const s of scale
    ? [scale]
    : [1, 1.25, 1.5, 2, 0.75, 0.625, 1.75, 0.9, 1.1, 2.5, 3]) {
    const found = sidesAt(ink, grey.width, grey.height, s);
    if (found) return found;
  }
  return { userNumber: null, viewCode: null, seen: 0 };
}

/** The columns that could be a strip: ink with an empty column on both sides. Called by: sidesAt(). */
function stripCentres(
  ink: Float32Array,
  width: number,
  height: number,
  scale: number,
): number[] {
  const upTo = new Float64Array(width + 1); // running total of ink by column
  for (let x = 0; x < width; x++) {
    let t = 0;
    for (let y = 0; y < height; y++)
      if (ink[y * width + x] > 20) t += ink[y * width + x];
    upTo[x + 1] = upTo[x] + t;
  }
  const sum = (a: number, b: number) =>
    upTo[Math.max(0, Math.min(width, Math.round(b)))] -
    upTo[Math.max(0, Math.min(width, Math.round(a)))];
  const half = (DIGIT.height / 2 + 1) * scale,
    gutter = 3 * scale;
  const found: { c: number; ink: number }[] = [];
  for (let c = Math.ceil(half); c < width - half; c++) {
    const inside = sum(c - half, c + half);
    const outside =
      sum(c - half - gutter, c - half) + sum(c + half, c + half + gutter);
    if (inside > 1500 * scale && outside < inside * 0.15)
      found.push({ c, ink: inside - 4 * outside });
  }
  // The best of each cluster.
  const centres: number[] = [];
  for (const f of found.sort((a, b) => b.ink - a.ink)) {
    if (centres.length < 12 && centres.every((c) => Math.abs(c - f.c) > half))
      centres.push(f.c);
  }
  return centres;
}

/**
 * readSides() at one scale. A strip repeats every PERIOD page pixels, so its repeats are averaged
 * before anything is read. A reading counts only if every character is clear: a wrong number would
 * point at the wrong person, and no number is better.
 */
function sidesAt(
  ink: Float32Array,
  width: number,
  height: number,
  scale: number,
): MarkReading | null {
  const shapes = digitShapes(scale);
  const cell = new Float32Array(CELL_W * CELL_H);
  const readings: { text: string; score: number }[] = [];
  let clear = false; // one very clear reading is enough; otherwise both sides must agree
  for (const centre of stripCentres(ink, width, height, scale)) {
    let best = { text: "", score: 0 };
    for (const turn of [1, -1])
      for (const stretch of [0.99, 0.995, 1, 1.005, 1.01])
        for (const off of [-0.5, 0, 0.5]) {
          const s = scale * stretch;
          const across = CELL_H,
            along = PERIOD * FINE;
          const fold = new Float32Array(along * across);
          const count = new Uint16Array(along);
          const total = Math.floor((height / s) * FINE);
          for (let a = 0; a < total; a++) {
            const p = a % along;
            const down = ((a + 0.5) / FINE) * s;
            const y = Math.max(
              0,
              Math.min(height - 1.001, (turn > 0 ? down : height - down) - 0.5),
            );
            const y0 = Math.floor(y),
              fy = y - y0;
            count[p]++;
            for (let j = 0; j < across; j++) {
              const x = Math.max(
                0,
                Math.min(
                  width - 1.001,
                  centre +
                    off * scale +
                    turn * ((across / 2 - j - 0.5) / FINE) * s -
                    0.5,
                ),
              );
              const x0 = Math.floor(x),
                fx = x - x0,
                i = y0 * width + x0;
              fold[j * along + p] +=
                (ink[i] * (1 - fx) + ink[i + 1] * fx) * (1 - fy) +
                (ink[i + width] * (1 - fx) + ink[i + width + 1] * fx) * fy;
            }
          }
          if (total < along * 0.9) continue; // not one whole number in view
          // The best and second-best character at every position.
          const tops = Array.from({ length: along }, (_, p) => {
            for (let j = 0; j < across; j++)
              for (let i = 0; i < CELL_W; i++) {
                const q = (p + i) % along;
                cell[j * CELL_W + i] = count[q]
                  ? fold[j * along + q] / count[q]
                  : 0;
              }
            let first = { key: "", score: 0 },
              second = 0;
            if (normalise(cell))
              for (const { key, ink: shape } of shapes) {
                let dot = 0;
                for (let i = 0; i < cell.length; i++) dot += cell[i] * shape[i];
                if (dot > first.score) {
                  second = first.score;
                  first = { key, score: dot };
                } else if (dot > second) second = dot;
              }
            return { ...first, lead: first.score - second };
          });
          for (let p = 0; p < along; p++) {
            let text = "",
              score = 0,
              lead = 1;
            for (let k = 0; k < PAIR_LENGTH; k++) {
              const t = tops[(p + k * CELL_W) % along];
              if (t.score < 0.5) break;
              text += t.key;
              score += t.score / PAIR_LENGTH;
              lead = Math.min(lead, t.lead);
            }
            if (
              score > best.score &&
              lead > 0.02 &&
              /^[1-9]\d{6}-\d{6}$/.test(text)
            )
              best = { text, score };
          }
        }
    if (best.score > 0.7) readings.push(best);
    if (best.score > 0.88) clear = true;
  }
  if (
    readings.length < (clear ? 1 : 2) ||
    readings.some((r) => r.text !== readings[0].text)
  )
    return null;
  const [userNumber, viewCode] = readings[0].text.split("-");
  return { userNumber, viewCode, seen: readings.length };
}
