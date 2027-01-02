/**
 * @module utils/watermark
 * The marks burned into picture tiles when they are served (api/segment/[id].get.ts, and
 * utils/clip-segments.ts for clips): a hidden pattern that ties the copy to the person
 * (utils/forensic-mark.ts), and a visible label with who and when. Not at upload, since neither is
 * known until someone opens the item.
 */
import sharp from "sharp";
import { addPicturePattern } from "./forensic-mark.ts";
import { timed } from "./metrics.ts";

/** Whose tile, and where it sits in its picture. */
export interface TileMark {
  /** The person's mark for the item (utils/item-mark-key.ts). */
  mark: Buffer;
  /** Which picture of a document (segments.block_index); null for an image item. */
  block: number | null;
  /** The tile's place in the picture, in pixels. */
  left: number;
  top: number;
}

/**
 * Adds the hidden pattern and, with a label, the visible text to one PNG tile (async, sharp).
 * Called by: markTile().
 */
async function markTileUntimed(
  tilePng: Buffer,
  where: TileMark,
  label?: string,
): Promise<Buffer> {
  const { data, info } = await sharp(tilePng)
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  addPicturePattern(
    data,
    info.width,
    info.height,
    where.mark,
    where.block,
    where.left,
    where.top,
  );
  let out = sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  });
  if (label)
    out = out.composite([
      {
        input: Buffer.from(buildWatermarkSvg(label, info.width, info.height)),
        top: 0,
        left: 0,
      },
    ]);
  return out.png().toBuffer();
}

/**
 * Escapes &, <, > for interpolating the label into SVG text.
 * Called by: buildWatermarkSvg().
 */
function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Diagonal, tiled watermark text within a single tile's bounds. This is
 * NOT seamless across tile boundaries (each tile tiles the pattern
 * independently rather than from a single whole-image origin) - good
 * enough to demonstrate the technique, not a polished rendering.
 * Called by: markTileUntimed().
 * @param label - who/when text (XML-escaped inside).
 * @param width - tile width in pixels.
 * @param height - tile height in pixels.
 * @returns an SVG the size of the tile, to composite over it.
 */
function buildWatermarkSvg(
  label: string,
  width: number,
  height: number,
): string {
  const escaped = escapeXml(label);
  const step = 140;
  const texts: string[] = [];
  for (let y = 0; y < height + step; y += step) {
    for (let x = 0; x < width + step; x += step) {
      texts.push(
        `<text x="${x}" y="${y}" transform="rotate(-30 ${x} ${y})">${escaped}</text>`,
      );
    }
  }
  return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <style>text { font-family: sans-serif; font-size: 13px; fill: rgba(220,0,0,0.38); }</style>
  ${texts.join("\n")}
</svg>`;
}

// Timed under rudrm_op_duration_seconds (utils/metrics.ts).
/**
 * A tile with the person's marks, as PNG (async, timed). Every picture anyone is shown goes through this.
 * Called by: api/segment/[id].get.ts, and watermarkClipTile() in utils/clip-segments.ts.
 * @param args - the tile, whose it is, and the visible label (left out for an approved clean print).
 */
export const markTile = (
  ...args: Parameters<typeof markTileUntimed>
): ReturnType<typeof markTileUntimed> =>
  timed("watermark", () => markTileUntimed(...args));
