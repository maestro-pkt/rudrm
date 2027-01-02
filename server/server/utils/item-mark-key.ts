/**
 * @module utils/item-mark-key
 * The secret an item's hidden marks are made from (utils/forensic-mark.ts), kept in
 * content.wrapped_mark_key under the KMS like a DEK, but never given to a viewer. An item gets one
 * the first time it is shown, so items from before the marks need no migration of their own.
 * If the key can't be read the request fails: content is never served unmarked.
 */
import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/index.ts";
import { content } from "../db/schema.ts";
import { personMark } from "./forensic-mark.ts";
import { unwrapKey, wrapKey } from "./kms.ts";

/** Keys in memory, so that a picture's tiles don't each cost a KMS call. */
const CACHE_MAX = 500;
const cache = new Map<string, Promise<Buffer>>();

/** Reads the item's key, making it if there is none. Called by: itemMarkKey(). */
async function load(contentId: string): Promise<Buffer> {
  const read = async () =>
    (
      await db
        .select({ key: content.wrappedMarkKey })
        .from(content)
        .where(eq(content.id, contentId))
        .limit(1)
    )[0];
  let row = await read();
  if (row && !row.key) {
    // Two first views at once: one update wins, and both read its key.
    await db
      .update(content)
      .set({ wrappedMarkKey: await wrapKey(randomBytes(32)) })
      .where(and(eq(content.id, contentId), isNull(content.wrappedMarkKey)));
    row = await read();
  }
  if (!row?.key) throw new Error("the item has no mark key");
  return unwrapKey(row.key);
}

/**
 * The item's mark key. Failures aren't cached.
 * Called by: personMarkFor(), and api/admin/leaks/trace.post.ts.
 */
export function itemMarkKey(contentId: string): Promise<Buffer> {
  const hit = cache.get(contentId);
  if (hit) return hit;
  const pending = load(contentId);
  cache.set(contentId, pending);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  pending.catch(() => cache.delete(contentId));
  return pending;
}

/**
 * One person's mark for an item.
 * Called by: api/segment/[id].get.ts, api/lease/[id]/font.get.ts and issueClip() in utils/clip-issue.ts.
 */
export async function personMarkFor(
  contentId: string,
  userId: string,
): Promise<Buffer> {
  return personMark(await itemMarkKey(contentId), userId);
}
