/**
 * @module utils/segmenting
 * Splits plaintext into the segments the pipeline encrypts: text by
 * blank-line paragraphs, images into a 512px tile grid (edge tiles clipped).
 * Called by api/content.post.ts and utils/document.ts. Pixel/tile caps bound
 * the work one upload can demand (T-31).
 */
import sharp from "sharp";

// Bounds on one standalone image (threat model T-31): the same spirit as
// document.ts DOC_LIMITS. A small compressed file must not expand into an
// unbounded tile grid that one request then encrypts/wraps/uploads.
/** Standalone-image caps (env-overridable; 0 disables a cap). */
export const IMAGE_LIMITS = {
  maxPixels: Number(process.env.CONTENT_IMAGE_MAX_PIXELS ?? 40_000_000),
  maxTiles: Number(process.env.CONTENT_IMAGE_MAX_TILES ?? 1000),
};

/**
 * Splits text into trimmed, non-empty paragraphs on blank lines.
 * Called by: api/content.post.ts, for a text item.
 * @param text - the plaintext.
 * @returns one entry per paragraph, in order.
 */
export function segmentText(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * One image tile: grid index, position/size in the original image, and the tile bytes (encoded by
 * sharp in the format of the source image).
 */
export interface ImageTile {
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
  buffer: Buffer;
}

/**
 * Tiles an image on a fixed grid (async: sharp extracts each tile; the last row/column is clipped
 * to the image bounds). 512px keeps tile blobs small enough for per-tile lease and decryption
 * without the tile count exploding on large images.
 * Called by: api/content.post.ts, for an image item, and segmentDocument() in utils/document.ts.
 * @param image - the encoded image bytes.
 * @param tileSize - tile edge in pixels (default 512).
 * @param limits - pixel/tile caps (the IMAGE_LIMITS shape); 0 disables a cap.
 * @returns the tiles in row-major order.
 * @throws when dimensions are unreadable or a cap is exceeded.
 */
export async function segmentImage(
  image: Buffer,
  tileSize = 512,
  limits = IMAGE_LIMITS,
): Promise<ImageTile[]> {
  let width: number | undefined;
  let height: number | undefined;
  try {
    ({ width, height } = await sharp(image).metadata());
  } catch {
    throw new Error("the image couldn't be read");
  }
  if (!width || !height) {
    throw new Error("could not read image dimensions");
  }
  if (limits.maxPixels > 0 && width * height > limits.maxPixels) {
    throw new Error(`image is over ${limits.maxPixels} pixels`);
  }
  if (
    limits.maxTiles > 0 &&
    Math.ceil(width / tileSize) * Math.ceil(height / tileSize) > limits.maxTiles
  ) {
    throw new Error(`image would produce over ${limits.maxTiles} tiles`);
  }

  const tiles: ImageTile[] = [];
  let index = 0;
  for (let top = 0; top < height; top += tileSize) {
    for (let left = 0; left < width; left += tileSize) {
      const w = Math.min(tileSize, width - left);
      const h = Math.min(tileSize, height - top);
      let buffer: Buffer;
      try {
        buffer = await sharp(image)
          .extract({ left, top, width: w, height: h })
          .toBuffer();
      } catch {
        throw new Error("the image couldn't be read");
      }
      tiles.push({ index: index++, left, top, width: w, height: h, buffer });
    }
  }
  return tiles;
}
