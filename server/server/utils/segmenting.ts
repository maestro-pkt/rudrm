import sharp from "sharp";

// Bounds on one standalone image (threat model T-31): the same spirit as
// document.ts DOC_LIMITS. A small compressed file must not expand into an
// unbounded tile grid that one request then encrypts/wraps/uploads.
export const IMAGE_LIMITS = {
  maxPixels: Number(process.env.CONTENT_IMAGE_MAX_PIXELS ?? 40_000_000),
  maxTiles: Number(process.env.CONTENT_IMAGE_MAX_TILES ?? 1000),
};

// Text: one segment per paragraph (blank-line-separated), matching
// plan.md's "segment (text paragraph / image tile)" unit.
export function segmentText(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

export interface ImageTile {
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
  buffer: Buffer;
}

// Image: fixed-size grid tiles (last row/column clipped to the image
// bounds). 512px keeps tile blobs small enough for per-tile lease/decrypt
// later (milestone 4's canvas rendering) without being so small that tile
// count explodes on large images.
export async function segmentImage(image: Buffer, tileSize = 512, limits = IMAGE_LIMITS): Promise<ImageTile[]> {
  const { width, height } = await sharp(image).metadata();
  if (!width || !height) {
    throw new Error("could not read image dimensions");
  }
  if (limits.maxPixels > 0 && width * height > limits.maxPixels) {
    throw new Error(`image is over ${limits.maxPixels} pixels`);
  }
  if (limits.maxTiles > 0 && Math.ceil(width / tileSize) * Math.ceil(height / tileSize) > limits.maxTiles) {
    throw new Error(`image would produce over ${limits.maxTiles} tiles`);
  }

  const tiles: ImageTile[] = [];
  let index = 0;
  for (let top = 0; top < height; top += tileSize) {
    for (let left = 0; left < width; left += tileSize) {
      const w = Math.min(tileSize, width - left);
      const h = Math.min(tileSize, height - top);
      const buffer = await sharp(image).extract({ left, top, width: w, height: h }).toBuffer();
      tiles.push({ index: index++, left, top, width: w, height: h, buffer });
    }
  }
  return tiles;
}
