/**
 * @module utils/new-version
 * Which segments of an item survive a new version of it, and where its paragraph ranges then are.
 * A segment whose text (or picture tile) is the same keeps its row, so annotations and shares on it
 * stay. Everything that names segments by number has to be moved or dropped, never left pointing at
 * other text.
 * Pure functions; api/content/[id]/body.put.ts does the writing.
 */
import { createHash } from "node:crypto";

/** What makes two segments the same: their kind, a tile's geometry, and the bytes. */
export function segmentKey(
  kind: string,
  plain: Buffer,
  tile?: { left: number; top: number; width: number; height: number },
): string {
  const at = tile
    ? `${tile.left},${tile.top},${tile.width},${tile.height}`
    : "";
  return `${kind}|${at}|${createHash("sha256").update(plain).digest("base64")}`;
}

/**
 * For each new segment, the position of the old one it is, or -1. The unchanged start and end are
 * matched in place first, so that repeated paragraphs ("* * *") don't pair up across an edit; the
 * rest in order of appearance. Each old segment is used once.
 * @param before - the old segments' keys, in order.
 * @param after - the new ones'.
 */
export function matchSegments(before: string[], after: string[]): number[] {
  const out = after.map(() => -1);
  let head = 0;
  while (
    head < before.length &&
    head < after.length &&
    before[head] === after[head]
  ) {
    out[head] = head;
    head++;
  }
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    out[after.length - 1 - tail] = before.length - 1 - tail;
    tail++;
  }
  const free = new Map<string, number[]>();
  for (let i = head; i < before.length - tail; i++) {
    const list = free.get(before[i]!);
    if (list) list.push(i);
    else free.set(before[i]!, [i]);
  }
  for (let i = head; i < after.length - tail; i++)
    out[i] = free.get(after[i]!)?.shift() ?? -1;
  return out;
}

/**
 * Where the range `start` to `end` (old positions) is now: only when every segment of it is kept,
 * still together and in order. Otherwise undefined, and whatever held the range loses it.
 * @param matched - matchSegments()'s answer.
 */
export function movedRange(
  matched: number[],
  start: number,
  end: number,
): { start: number; end: number } | undefined {
  const at = matched.indexOf(start);
  if (at < 0) return undefined;
  for (let i = 0; i <= end - start; i++)
    if (matched[at + i] !== start + i) return undefined;
  return { start: at, end: at + end - start };
}
