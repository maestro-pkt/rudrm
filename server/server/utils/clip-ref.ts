/**
 * @module utils/clip-ref
 * What a clip covers, and the text form of it that travels in an email
 * (site/history/outlook-clip-design.md): `<contentId>:whole`, or
 * `<contentId>:<start>[+<offset>]-<end>[+<offset>]`, with `v<n>:` after the id
 * once the item's content has been replaced (version n, 2 or later). Paragraph
 * numbers mean nothing on another version. It is public and anyone can
 * edit it, so it grants nothing: POST /api/clip/read checks the reader.
 */
import { createError } from "h3";
import { isUuid } from "./ids";
import type { ClipGrantPayload } from "./license-token";

/** What a clip covers: the whole item, or a run of segments with optional character offsets. */
export type ClipRange = ClipGrantPayload["range"];

/**
 * Throws a 400 with this message.
 * Called by: cleanRange() and parseClipRef().
 */
function fail(statusMessage: string): never {
  throw createError({ statusCode: 400, statusMessage });
}

/**
 * Validates a requested range and keeps only the known fields; throws 400.
 * Called by: api/clip.post.ts, and parseClipRef() here.
 * @param range - untrusted, whatever its type says.
 */
export function cleanRange(range: ClipRange): ClipRange {
  if (range.kind === "whole") return { kind: "whole" };
  if (range.kind !== "range") fail("range.kind must be 'whole' or 'range'");
  const { startIndex, endIndex, startOffset: so, endOffset: eo } = range;
  if (
    !Number.isInteger(startIndex) ||
    !Number.isInteger(endIndex) ||
    startIndex < 0 ||
    endIndex < startIndex
  ) {
    fail(
      "range must be {kind:'range', startIndex, endIndex} with 0 <= startIndex <= endIndex",
    );
  }
  // A snippet: both offsets or neither.
  if (so === undefined && eo === undefined)
    return { kind: "range", startIndex, endIndex };
  if (
    !Number.isInteger(so) ||
    !Number.isInteger(eo) ||
    so! < 0 ||
    eo! < 0 ||
    so! > 1_000_000 ||
    eo! > 1_000_000
  ) {
    fail(
      "range.startOffset and range.endOffset must both be non-negative integers",
    );
  }
  if (startIndex === endIndex && eo! <= so!)
    fail("range.endOffset must be after range.startOffset");
  return {
    kind: "range",
    startIndex,
    endIndex,
    startOffset: so,
    endOffset: eo,
  };
}

/**
 * The text form of a clip (see the module note); parseClipRef() reads it back.
 * Called by: api/clip.post.ts, for a clip to Outlook.
 * @param contentId - the item.
 * @param range - a range from cleanRange().
 */
export function formatClipRef(
  contentId: string,
  range: ClipRange,
  version = 1,
): string {
  // Version 1 keeps the form an older Outlook add-in knows.
  const item = version > 1 ? `${contentId}:v${version}` : contentId;
  if (range.kind === "whole") return `${item}:whole`;
  const at = (index: number, offset?: number) =>
    offset === undefined ? `${index}` : `${index}+${offset}`;
  return `${item}:${at(range.startIndex, range.startOffset)}-${at(range.endIndex, range.endOffset)}`;
}

/**
 * The inverse of formatClipRef; throws 400 on anything else.
 * Called by: api/clip/read.post.ts.
 * @param ref - untrusted text from an email.
 */
export function parseClipRef(ref: unknown): {
  contentId: string;
  version: number;
  range: ClipRange;
} {
  // The digit limits keep every number a safe integer; cleanRange() does the real checks.
  const m =
    typeof ref === "string"
      ? /^([^:]+):(?:v(\d{1,9}):)?(?:whole|(\d{1,9})(?:\+(\d{1,7}))?-(\d{1,9})(?:\+(\d{1,7}))?)$/.exec(
          ref,
        )
      : null;
  if (!m || !isUuid(m[1])) fail("not a clip reference");
  const [, contentId, version, start, startOffset, end, endOffset] = m;
  const num = (s: string | undefined) =>
    s === undefined ? undefined : Number(s);
  const range: ClipRange =
    start === undefined
      ? { kind: "whole" }
      : {
          kind: "range",
          startIndex: Number(start),
          endIndex: Number(end),
          startOffset: num(startOffset),
          endOffset: num(endOffset),
        };
  return {
    contentId: contentId!,
    version: num(version) ?? 1,
    range: cleanRange(range),
  };
}
