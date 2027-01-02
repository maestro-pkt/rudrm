/**
 * @module utils/content-body
 * The content of an item as sent (text, html or a picture): split into segments, and each one
 * encrypted and stored. Creation (api/content.post.ts) and a new version
 * (api/content/[id]/body.put.ts) share it, so both apply the same limits.
 */
import { createError } from "h3";
import { parsePage } from "../../shared/page";
import { encryptSegment } from "./content-crypto";
import { DocumentError, segmentDocument } from "./document";
import { wrapKey } from "./kms";
import { putObject } from "./s3";
import { segmentImage, segmentText } from "./segmenting";

/** The fields that carry content. Exactly one of text, html and imageBase64 is read, by contentType. */
export interface ContentBody {
  contentType: "text" | "image" | "document";
  text?: string;
  /** contentType "document": the console editor's HTML, images embedded as data: URLs. */
  html?: string;
  imageBase64?: string;
  /** contentType "document": page size, margins, header and footer (shared/page.ts). */
  page?: unknown;
}

/** A segment before encryption. blockIndex is set for documents, tile for pictures. */
export type PlainSegment = {
  kind: "text_paragraph" | "image_tile" | "rich_text" | "page_text";
  buffer: Buffer;
  blockIndex?: number;
  /** A document block's column (utils/document.ts ColumnPlace). */
  place?: [number, number, number];
  tile?: { left: number; top: number; width: number; height: number };
};

/** A segment encrypted and in the object store, ready for its row. */
export type StoredSegment = PlainSegment & {
  blob: Buffer;
  wrappedDek: string;
  objectKey: string;
};

/**
 * Refuses the request with a 400.
 * Called by: plainContent().
 */
function badRequest(message: string): never {
  throw createError({ statusCode: 400, statusMessage: message });
}

/**
 * Check the content fields and split them into segments. Writes nothing.
 * Called by: api/content.post.ts and api/content/[id]/body.put.ts.
 * @returns the segments in order, the document's page setup and an image's size.
 * @throws 400 for a missing field, bad markup or a picture over the caps (T-31).
 */
export async function plainContent(body: ContentBody) {
  if (
    body.contentType !== "text" &&
    body.contentType !== "image" &&
    body.contentType !== "document"
  ) {
    badRequest("contentType must be 'text', 'image' or 'document'");
  }
  if (body.contentType === "document" && typeof body.html !== "string") {
    badRequest("html is required for contentType 'document'");
  }
  if (body.contentType === "text" && !body.text) {
    badRequest("text is required for contentType 'text'");
  }
  if (body.contentType === "image" && !body.imageBase64) {
    badRequest("imageBase64 is required for contentType 'image'");
  }

  // Segment before writing any DB rows - a bad image shouldn't leave a
  // half-created content item behind.
  let plainSegments: PlainSegment[];
  let page: Exclude<ReturnType<typeof parsePage>, string> | undefined;
  if (body.contentType === "document" && body.page !== undefined) {
    const parsed = parsePage(body.page);
    if (typeof parsed === "string") badRequest(parsed);
    page = parsed;
  }
  let imageWidth: number | undefined;
  let imageHeight: number | undefined;
  if (body.contentType === "text") {
    plainSegments = segmentText(body.text!).map((p) => ({
      kind: "text_paragraph" as const,
      buffer: Buffer.from(p, "utf8"),
    }));
    if (plainSegments.length === 0) badRequest("text produced no segments");
  } else if (body.contentType === "document") {
    let blocks;
    try {
      blocks = await segmentDocument(body.html!);
    } catch (e) {
      if (e instanceof DocumentError) badRequest(e.message);
      throw e;
    }
    plainSegments = blocks.flatMap((b, blockIndex) =>
      b.kind === "text"
        ? [
            {
              kind: "rich_text" as const,
              buffer: Buffer.from(JSON.stringify(b.text), "utf8"),
              blockIndex,
              place: b.place,
            },
          ]
        : b.tiles.map((t) => ({
            kind: "image_tile" as const,
            buffer: t.buffer,
            blockIndex,
            place: b.place,
            tile: {
              left: t.left,
              top: t.top,
              width: t.width,
              height: t.height,
            },
          })),
    );
    // Last, so that it is outside every selection's segment range.
    // It holds the words that belong to no block: the header and footer, and who sings in each
    // picture of music (shared/sung.ts), by block.
    const sung = Object.fromEntries(
      blocks.flatMap((b, i) =>
        b.kind === "image" && b.sung ? [[i, b.sung]] : [],
      ),
    );
    const singers = Object.keys(sung).length > 0;
    if (singers || page?.text.header || page?.text.footer) {
      const text = {
        ...(page?.text ?? { header: "", footer: "" }),
        ...(singers ? { sung } : {}),
      };
      plainSegments.push({
        kind: "page_text",
        buffer: Buffer.from(JSON.stringify(text), "utf8"),
      });
    }
  } else {
    const image = Buffer.from(body.imageBase64!, "base64");
    let tiles;
    try {
      tiles = await segmentImage(image);
    } catch (e) {
      // Pixel/tile caps (T-31) refuse before any tiling work happens.
      badRequest((e as Error).message);
    }
    plainSegments = tiles.map((t) => ({
      kind: "image_tile" as const,
      buffer: t.buffer,
      tile: { left: t.left, top: t.top, width: t.width, height: t.height },
    }));
    // The tiles cover the picture edge to edge, so the furthest corner is its size.
    imageWidth = Math.max(...tiles.map((t) => t.left + t.width));
    imageHeight = Math.max(...tiles.map((t) => t.top + t.height));
  }
  return { segments: plainSegments, page, imageWidth, imageHeight };
}

/**
 * Encrypt each segment under its own key and store it at `<prefix>/<n>`. Every key uploaded is added
 * to `uploaded` first, so the caller can delete them if the item isn't written after all.
 * Called by: api/content.post.ts and api/content/[id]/body.put.ts.
 * @throws the first failure, after every upload has finished.
 */
export async function storeSegments(
  prefix: string,
  plain: PlainSegment[],
  uploaded: string[],
): Promise<StoredSegment[]> {
  // A long script is thousands of segments: a batch at a time, so neither the key server nor the
  // object store gets them all at once.
  const stored: StoredSegment[] = [];
  for (let from = 0; from < plain.length; from += 32) {
    // allSettled, so that no upload is still running when a failure is cleaned up
    const batch = await Promise.allSettled(
      plain.slice(from, from + 32).map(async (seg, i) => {
        const { blob, dek } = encryptSegment(seg.buffer);
        const objectKey = `${prefix}/${from + i}`;
        const wrappedDek = await wrapKey(dek);
        uploaded.push(objectKey);
        await putObject(objectKey, blob);
        return { ...seg, blob, wrappedDek, objectKey };
      }),
    );
    for (const result of batch) {
      if (result.status === "rejected") throw result.reason;
      stored.push(result.value);
    }
  }
  return stored;
}

/** The `segments` row of one stored piece, as content.post.ts and samples.ts insert it. */
export function segmentRow(
  contentId: string,
  segmentIndex: number,
  s: StoredSegment,
) {
  return {
    contentId,
    segmentIndex,
    kind: s.kind,
    objectKey: s.objectKey,
    wrappedDek: s.wrappedDek,
    sizeBytes: s.blob.length,
    tileLeft: s.tile?.left,
    tileTop: s.tile?.top,
    tileWidth: s.tile?.width,
    tileHeight: s.tile?.height,
    blockIndex: s.blockIndex,
    place: s.place,
  };
}
