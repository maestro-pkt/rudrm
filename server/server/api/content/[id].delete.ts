// DELETE /api/content/:id - the creator deletes one of their items
// ("delete from my list"). Creator only.
//
// The row stays as a tombstone (deleted_at set, status revoked): licenses,
// shares and the append-only audit log point at it, so erasing the row
// would break the audit chain. Everything else goes away: the item
// vanishes from every list and access path (utils/access.ts refuses a
// tombstone outright), live licenses and shares are revoked at once with
// the SSE push (utils/revoke.ts, same as revoking the item), and the
// encrypted segment blobs are removed from the object store.
//
// Order matters: tombstone + audit commit first, then revocations, then
// blob removal - a failure before the commit leaves the item untouched.
// Blob removal is last and idempotent (S3 delete of a missing key
// succeeds), so if the object store hiccups the creator can simply delete
// again: a repeat DELETE on the tombstone re-runs revocation and blob
// cleanup and answers the same way.
import { and, eq, isNull } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../db";
import {
  content,
  readingActivity,
  readingPositions,
  readingTotals,
  segments,
} from "../../db/schema";
import { deleteItemLayers } from "../../utils/annotations";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";
import { reconcileContentAccess } from "../../utils/revoke";
import { deleteObject } from "../../utils/s3";

/**
 * @module api/content/[id].delete
 * DELETE /api/content/:id - creator-only delete. The row stays as a
 * tombstone (deleted_at, status revoked; audit/licenses point at it), then
 * live licenses/shares are revoked (utils/revoke.ts) and segment blobs are
 * removed from RustFS. Order: tombstone+audit commit, revocations, then
 * idempotent blob removal (502 if the store fails; just retry). 403/404.
 *
 * Called by: deleteItem() in app/pages/content/index.vue and app/pages/content/[id].vue.
 * @returns `{ id, deleted, revokedLicenses, revokedShares, blobsRemoved }`.
 * @throws 401 without a user certificate, 403, 404, 502 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");

  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, id))
    .limit(1);
  if (!item) throw createError({ statusCode: 404, statusMessage: "not found" });
  if (item.createdBy !== caller.userId) {
    throw createError({
      statusCode: 403,
      statusMessage: "only the content creator can delete it",
    });
  }

  const keys = (
    await db
      .select({ objectKey: segments.objectKey })
      .from(segments)
      .where(eq(segments.contentId, id))
  ).map((s) => s.objectKey);

  if (!item.deletedAt) {
    const now = new Date();
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(content)
        .set({ status: "revoked", deletedAt: now, updatedAt: now })
        .where(and(eq(content.id, id), isNull(content.deletedAt)))
        .returning({ id: content.id });
      // A concurrent delete won the race: it wrote the audit row, so this
      // one only finishes the cleanup below.
      if (!updated) return;
      // Everyone's annotations go with the item, for good (utils/annotations.ts).
      const annotationLayers = await deleteItemLayers(id, tx);
      await tx
        .delete(readingPositions)
        .where(eq(readingPositions.contentId, id));
      await tx.delete(readingActivity).where(eq(readingActivity.contentId, id));
      await tx.delete(readingTotals).where(eq(readingTotals.contentId, id));
      await appendAudit(
        "content.deleted",
        caller.userId,
        id,
        { segmentCount: keys.length, annotationLayers },
        tx,
      );
    });
  }

  // After the commit (like PATCH): every live license/share goes, with its
  // own audit entry and SSE push, so open copies blank now.
  const { revokedLicenses, revokedShares } = await reconcileContentAccess(
    id,
    caller.userId,
    "content deleted",
  );

  const results = await Promise.allSettled(keys.map((k) => deleteObject(k)));
  const failures = results.filter((r) => r.status === "rejected").length;
  if (failures > 0) {
    throw createError({
      statusCode: 502,
      statusMessage: `item deleted, but ${failures} encrypted segment blob(s) could not be removed from the object store; delete it again to retry`,
    });
  }

  return {
    id,
    deleted: true,
    revokedLicenses,
    revokedShares,
    blobsRemoved: keys.length,
  };
});
