// POST /api/share/:id/revoke - ends a share. Allowed: whoever made the
// share, the content's creator, or an admin. Shares made *from* this one
// (re-shares by its recipient) and the recipient's live licenses go too,
// through the same reconcile as a policy edit.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import { content, shares } from "../../../db/schema";
import { isAdmin, requireUser } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { reconcileContentAccess, revokeShare } from "../../../utils/revoke";

/**
 * @module api/share/[id]/revoke.post
 * POST /api/share/:id/revoke - ends a share (sharer, content creator, or
 * admin; 403 otherwise, 404 unknown). Re-shares made from it and the
 * recipient's live licenses go too, via utils/revoke.ts reconcile.
 *
 * Called by: revokeShare() in app/pages/content/[id].vue.
 * @returns `{ shareId, revoked, revokedLicenses, revokedShares }`.
 * @throws 401 without a user certificate, 403, 404 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const [share] = await db
    .select()
    .from(shares)
    .where(eq(shares.id, id))
    .limit(1);
  if (!share)
    throw createError({ statusCode: 404, statusMessage: "not found" });
  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, share.contentId))
    .limit(1);

  const allowed =
    share.sharedBy === caller.userId ||
    item?.createdBy === caller.userId ||
    (await isAdmin(caller.userId));
  if (!allowed) {
    throw createError({
      statusCode: 403,
      statusMessage:
        "only the sharer, the content creator or an admin can revoke this share",
    });
  }

  await revokeShare(share, caller.userId, "share revoked");
  const { revokedLicenses, revokedShares } = await reconcileContentAccess(
    share.contentId,
    caller.userId,
    "share revoked",
  );
  return { shareId: id, revoked: true, revokedLicenses, revokedShares };
});
