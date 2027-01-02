/**
 * @module utils/forensic-mark
 * The hidden marks that tie a copy to the person it was shown to (threat model T-14). Pure: no
 * database and no keys of its own, so the leak tracer (trace/trace-child.ts) uses the same code.
 *
 * Every person has a 32-byte mark for each item, made from the item's secret mark key
 * (utils/item-mark-key.ts). The mark is stretched into +1/-1 signs, which decide
 *  - in a picture, whether each point of an 8 px grid is slightly lighter or darker;
 *  - in text, which way each letter's shape is moved inside its own box (utils/glyphfont.ts).
 * Tracing (utils/forensic-trace.ts) asks whose signs a leak agrees with. Nothing readable is stored.
 *
 * Never make a mark from a segment's DEK: viewers are given those, and could then make anyone's.
 * Changing anything here makes earlier leaks untraceable.
 */
import { createHmac } from "node:crypto";

/** The characters a session font holds; everything else is drawn by another font and unmarked. */
export const CHARSET = Array.from(
  "!\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~",
);
/** How far a letter's shape moves, in em, sideways and up or down. */
export const LETTER_SHIFT = 0.02;
/** Distance between the points of the picture grid, in image pixels. */
export const CELL = 8;

/**
 * One person's mark for one item.
 * Called by: personMarkFor() in utils/item-mark-key.ts, and the unit tests.
 * @param itemKey - the item's mark key.
 */
export function personMark(itemKey: Buffer, userId: string): Buffer {
  return createHmac("sha256", itemKey)
    .update(`rudrm-mark-v1\n${userId}`)
    .digest();
}

/**
 * `n` signs (+1 or -1) of a mark. Different purposes give unrelated signs.
 * Called by: letterSigns() and gridSigns().
 */
function signs(mark: Buffer, purpose: string, n: number): Int8Array {
  const out = new Int8Array(n);
  let block = Buffer.alloc(0);
  for (let i = 0; i < n; i++) {
    if (i % 256 === 0)
      block = createHmac("sha256", mark)
        .update(`${purpose}\n${i / 256}`)
        .digest();
    out[i] = (block[(i % 256) >> 3] >> (i & 7)) & 1 ? 1 : -1;
  }
  return out;
}

/**
 * The letter shifts of a font family: a sideways sign for each of CHARSET, then an upward one.
 * Called by: generateSessionFont() in utils/glyphfont.ts, and the tracer.
 */
export function letterSigns(mark: Buffer, family: string): Int8Array {
  return signs(mark, `font:${family}`, CHARSET.length * 2);
}

/**
 * The signs of the grid points from (col, row), `cols` by `rows` of them, row by row. Points are
 * counted from the whole picture's corner, so neighbouring tiles agree on their shared edge.
 * Called by: addPicturePattern(), and the tracer.
 * @param block - which picture of a document (segments.block_index); null for an image item.
 */
export function gridSigns(
  mark: Buffer,
  block: number | null,
  col: number,
  row: number,
  cols: number,
  rows: number,
): Int8Array {
  const out = new Int8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    out.set(
      signs(mark, `picture:${block ?? "item"}:${row + r}`, col + cols).subarray(
        col,
      ),
      r * cols,
    );
  }
  return out;
}

/**
 * Adds a person's pattern to a tile's pixels, in place: one level lighter or darker, blended between
 * grid points, and two where the picture is busy enough to hide it (and JPEG strong enough to need
 * it). On a transparent pixel, which has no brightness, the darker half becomes a trace of black.
 * Called by: markTileUntimed() in utils/watermark.ts.
 * @param px - RGBA pixels, `width` by `height`.
 * @param left - the tile's place in the whole picture; tiles start on a multiple of CELL.
 */
export function addPicturePattern(
  px: Buffer,
  width: number,
  height: number,
  mark: Buffer,
  block: number | null,
  left: number,
  top: number,
): void {
  if (left % CELL || top % CELL)
    throw new Error("a tile must start on the mark's grid");
  const cols = Math.ceil(width / CELL) + 1;
  const rows = Math.ceil(height / CELL) + 1;
  const grid = gridSigns(mark, block, left / CELL, top / CELL, cols, rows);
  for (let cy = 0; cy < rows - 1; cy++) {
    for (let cx = 0; cx < cols - 1; cx++) {
      const x0 = cx * CELL,
        y0 = cy * CELL;
      const x1 = Math.min(x0 + CELL, width),
        y1 = Math.min(y0 + CELL, height);
      let busy = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0 + 1; x < x1; x++) {
          const i = (y * width + x) * 4;
          if (Math.abs(px[i + 1] - px[i - 3]) > 8) busy++;
        }
      }
      const strength = busy * 2 > (x1 - x0) * (y1 - y0) ? 2 : 1;
      const a = grid[cy * cols + cx],
        b = grid[cy * cols + cx + 1];
      const c = grid[(cy + 1) * cols + cx],
        d = grid[(cy + 1) * cols + cx + 1];
      for (let y = y0; y < y1; y++) {
        const v = (y - y0) / CELL;
        for (let x = x0; x < x1; x++) {
          const u = (x - x0) / CELL;
          const add = Math.round(
            strength *
              ((a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v),
          );
          if (!add) continue;
          const i = (y * width + x) * 4;
          if (px[i + 3] === 0) {
            if (add < 0) {
              px[i] = px[i + 1] = px[i + 2] = 0;
              px[i + 3] = -add;
            }
            continue;
          }
          for (let k = i; k < i + 3; k++)
            px[k] = Math.max(0, Math.min(255, px[k] + add));
        }
      }
    }
  }
}
