/**
 * @module utils/watermark
 * Visible, per-viewer pixel watermark burned into image tiles (plan.md §5:
 * "The server burns in a visible per-viewer watermark"). Applied per-tile
 * at serve time (see api/segment/[id].get.ts), not at upload time, since
 * the label (who's viewing, when) is only known once a lease exists.
 *
 * NOT implemented: the invisible forensic/spread-spectrum watermark
 * plan.md also calls for (DCT-domain, survives screenshots). That needs a
 * real frequency-domain embedding algorithm - out of scope here, don't
 * assume it exists. This is the visible layer only. The pattern tiles per
 * tile and is not seamless across tile boundaries.
 * Visible, per-viewer pixel watermark burned into image tiles (plan.md §5:
 */
import sharp from "sharp";
import { timed } from "./metrics.ts";

// Visible, per-viewer pixel watermark burned into image tiles (plan.md §5:
// "The server burns in a visible per-viewer watermark"). Applied per-tile
// at serve time (see api/segment/[id].get.ts), not at upload time, since
// the label (who's viewing, when) is only known once a lease exists.
//
// NOT implemented: the invisible forensic/spread-spectrum watermark
// plan.md also calls for (DCT-domain, survives screenshots). That needs a
// real frequency-domain embedding algorithm - out of scope here, don't
// assume it exists. This is the visible layer only.
/** Burns the visible diagonal label into one PNG tile (async, sharp). */
async function applyVisibleWatermarkUntimed(
  tilePng: Buffer,
  label: string,
  width: number,
  height: number,
): Promise<Buffer> {
  const svg = buildWatermarkSvg(label, width, height);
  return sharp(tilePng)
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png()
    .toBuffer();
}

/** Escapes &, <, > for interpolating the label into SVG text. */
function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Diagonal, tiled watermark text within a single tile's bounds. This is
// NOT seamless across tile boundaries (each tile tiles the pattern
// independently rather than from a single whole-image origin) - good
// enough to demonstrate the technique, not a polished rendering.
/**
 * Diagonal, tiled watermark text within a single tile's bounds. This is
 * NOT seamless across tile boundaries (each tile tiles the pattern
 * independently rather than from a single whole-image origin) - good
 * enough to demonstrate the technique, not a polished rendering.
 * @param label - who/when text (XML-escaped inside).
 * @param width - tile width in pixels.
 * @param height - tile height in pixels.
 */
function buildWatermarkSvg(label: string, width: number, height: number): string {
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
/** Burns the visible watermark into a tile (async, timed). */
export const applyVisibleWatermark = (...args: Parameters<typeof applyVisibleWatermarkUntimed>): ReturnType<typeof applyVisibleWatermarkUntimed> =>
  timed("watermark", () => applyVisibleWatermarkUntimed(...args));
