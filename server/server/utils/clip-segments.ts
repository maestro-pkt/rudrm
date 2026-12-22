/**
 * @module utils/clip-segments
 * What a clip may carry and how its picture tiles are prepared (rich-clip
 * design, step 2: site/history/rich-clip-design.md). Used by POST /api/clip
 * (refuse early) and POST /api/clip/redeem (authoritative), so the two can't drift.
 */
// What a clip may carry and how its picture tiles are prepared (rich-clip
// design, step 2: site/history/rich-clip-design.md). Used by POST /api/clip
// (refuse early) and POST /api/clip/redeem (authoritative), so the two can't drift.
import { createError } from "h3";
import { aesGcmDecrypt, aesGcmEncrypt } from "./aes-gcm";
import { unwrapKey } from "./kms";
import { applyVisibleWatermark } from "./watermark";

// Per clip. A picture is one image (all its tiles); bytes are the stored tile ciphertext.
/** Per-clip picture limits: at most 10 pictures, at most 25 MB of stored tile ciphertext. */
export const CLIP_LIMITS = { maxPictures: 10, maxPictureBytes: 25 * 1024 * 1024 };

/** The segment facts the clip limits need: kind, owning block (null for a plain image item), stored size. */
interface ClipSegmentInfo {
  kind: string;
  blockIndex: number | null;
  sizeBytes: number;
}

/** Throws 413 when the segments hold more pictures or picture data than a clip may carry. */
export function assertClipFits(rows: ClipSegmentInfo[]): void {
  const tiles = rows.filter((r) => r.kind === "image_tile");
  // A plain image item has no block index: all its tiles are one picture.
  const pictures = new Set(tiles.map((r) => r.blockIndex ?? -1)).size;
  const bytes = tiles.reduce((sum, r) => sum + r.sizeBytes, 0);
  if (pictures > CLIP_LIMITS.maxPictures) {
    throw createError({ statusCode: 413, statusMessage: `a clip can carry at most ${CLIP_LIMITS.maxPictures} pictures; this has ${pictures}` });
  }
  if (bytes > CLIP_LIMITS.maxPictureBytes) {
    throw createError({ statusCode: 413, statusMessage: `a clip can carry at most ${CLIP_LIMITS.maxPictureBytes / 1024 / 1024} MB of pictures` });
  }
}

/**
 * A tile with the visible watermark burned in, re-encrypted under the same DEK the
 * clip lease will deliver (fresh IV; same reasoning as api/segment/[id].get.ts).
 * The label names the person who clipped it. This is the only place a clip's
 * watermark is made: stamping the stitched picture instead would change it here.
 * @param seg - the segment's wrapped DEK and tile dimensions.
 * @param ciphertext - the stored tile ciphertext.
 * @param label - the watermark label (names the person who clipped it).
 * @returns the watermarked tile, re-encrypted under the same DEK.
 */
export async function watermarkClipTile(
  seg: { wrappedDek: string; tileWidth: number | null; tileHeight: number | null },
  ciphertext: Buffer,
  label: string,
): Promise<Buffer> {
  const dek = await unwrapKey(seg.wrappedDek);
  const png = aesGcmDecrypt(dek, ciphertext);
  const marked = await applyVisibleWatermark(png, label, seg.tileWidth ?? 0, seg.tileHeight ?? 0);
  return aesGcmEncrypt(dek, marked);
}
