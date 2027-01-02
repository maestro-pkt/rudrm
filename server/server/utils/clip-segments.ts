/**
 * @module utils/clip-segments
 * What a clip may carry and how its picture tiles are prepared (rich-clip
 * design, step 2: site/history/rich-clip-design.md). Used by POST /api/clip
 * (refuse early) and utils/clip-issue.ts (authoritative: POST /api/clip/redeem
 * and /read), so they can't drift.
 */
import { createError } from "h3";
import { aesGcmDecrypt, aesGcmEncrypt } from "./aes-gcm";
import { unwrapKey } from "./kms";
import { markTile } from "./watermark";

/**
 * Per-clip picture limits: at most 10 pictures (all the tiles of one image count as one), at most
 * 25 MB of stored tile ciphertext.
 */
export const CLIP_LIMITS = {
  maxPictures: 10,
  maxPictureBytes: 25 * 1024 * 1024,
};

/** The segment facts the clip limits need: kind, owning block (null for a plain image item), stored size. */
interface ClipSegmentInfo {
  kind: string;
  blockIndex: number | null;
  sizeBytes: number;
}

/**
 * Throws 413 when the segments hold more pictures or picture data than a clip may carry.
 * Called by: api/clip.post.ts, and issueClip() in utils/clip-issue.ts.
 * @param rows - the clip's segments.
 */
export function assertClipFits(rows: ClipSegmentInfo[]): void {
  const tiles = rows.filter((r) => r.kind === "image_tile");
  // A plain image item has no block index: all its tiles are one picture.
  const pictures = new Set(tiles.map((r) => r.blockIndex ?? -1)).size;
  const bytes = tiles.reduce((sum, r) => sum + r.sizeBytes, 0);
  if (pictures > CLIP_LIMITS.maxPictures) {
    throw createError({
      statusCode: 413,
      statusMessage: `a clip can carry at most ${CLIP_LIMITS.maxPictures} pictures; this has ${pictures}`,
    });
  }
  if (bytes > CLIP_LIMITS.maxPictureBytes) {
    throw createError({
      statusCode: 413,
      statusMessage: `a clip can carry at most ${CLIP_LIMITS.maxPictureBytes / 1024 / 1024} MB of pictures`,
    });
  }
}

/**
 * A tile with the hidden and visible marks burned in, re-encrypted under the same DEK the
 * clip lease will deliver (fresh IV; same reasoning as api/segment/[id].get.ts).
 * The label names the person who clipped it. This is the only place a clip's
 * watermark is made: stamping the stitched picture instead would change it here.
 * Called by: issueClip() in utils/clip-issue.ts, for each picture tile.
 * @param seg - the segment's wrapped DEK and the tile's place in its picture.
 * @param ciphertext - the stored tile ciphertext.
 * @param mark - the person's mark for the item (utils/item-mark-key.ts).
 * @param label - the watermark label (names the person who clipped it).
 * @returns the watermarked tile, re-encrypted under the same DEK.
 */
export async function watermarkClipTile(
  seg: {
    wrappedDek: string;
    blockIndex: number | null;
    tileLeft: number | null;
    tileTop: number | null;
  },
  ciphertext: Buffer,
  mark: Buffer,
  label: string,
): Promise<Buffer> {
  const dek = await unwrapKey(seg.wrappedDek);
  const png = aesGcmDecrypt(dek, ciphertext);
  const marked = await markTile(
    png,
    {
      mark,
      block: seg.blockIndex,
      left: seg.tileLeft ?? 0,
      top: seg.tileTop ?? 0,
    },
    label,
  );
  return aesGcmEncrypt(dek, marked);
}
