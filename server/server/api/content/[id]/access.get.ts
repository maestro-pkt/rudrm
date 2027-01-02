// GET /api/content/:id/access - who holds what on one item: every license
// issued (viewer and clip) and every share, with live/expired/revoked
// status. For the creator's item page (revoke buttons) and admins.
import { desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import {
  clipGrants,
  content,
  licenses,
  shares,
  users,
} from "../../../db/schema";
import { isAdmin, requireUser } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";

/**
 * A license's or share's status for display. Revocation wins over expiry.
 * Called by: the handler below.
 * @param revokedAt - when it was revoked, or null.
 * @param until - its end.
 * @param now - one time for the whole answer.
 * @returns "revoked", "expired" or "live".
 */
function state(revokedAt: Date | null, until: Date, now: Date) {
  return revokedAt ? "revoked" : now > until ? "expired" : "live";
}

/**
 * @module api/content/[id]/access.get
 * GET /api/content/:id/access - who holds what: every license (viewer +
 * clip) and share with live/expired/revoked status, for the creator's item
 * page and admins. User cert; creator or admin only (403), 404 unknown or
 * deleted. Read-only.
 *
 * Called by: load() in app/pages/content/[id].vue.
 * @returns `{ licenses, shares }`, each newest first with `state`; licenses also have `kind`.
 * @throws 401 without a user certificate, 403, 404 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, id))
    .limit(1);
  if (!item || item.deletedAt)
    throw createError({ statusCode: 404, statusMessage: "not found" });
  if (item.createdBy !== caller.userId && !(await isAdmin(caller.userId))) {
    throw createError({
      statusCode: 403,
      statusMessage: "only the content creator or an admin can see this",
    });
  }

  const now = new Date();
  const licenseRows = await db
    .select({
      id: licenses.id,
      email: users.email,
      displayName: users.displayName,
      tier: licenses.tier,
      issuedAt: licenses.issuedAt,
      expiresAt: licenses.expiresAt,
      revokedAt: licenses.revokedAt,
      clipTarget: clipGrants.targetApp,
    })
    .from(licenses)
    .innerJoin(users, eq(users.id, licenses.userId))
    .leftJoin(clipGrants, eq(clipGrants.licenseId, licenses.id))
    .where(eq(licenses.contentId, id))
    .orderBy(desc(licenses.issuedAt));

  const by = alias(users, "shared_by_user");
  const to = alias(users, "shared_to_user");
  const shareRows = await db
    .select({
      id: shares.id,
      sharedBy: by.email,
      sharedTo: to.email,
      tier: shares.tier,
      rangeKind: shares.sourceRangeKind,
      rangeStart: shares.sourceRangeStart,
      rangeEnd: shares.sourceRangeEnd,
      contextNote: shares.contextNote,
      notAfter: shares.notAfter,
      revokedAt: shares.revokedAt,
      createdAt: shares.createdAt,
    })
    .from(shares)
    .innerJoin(by, eq(by.id, shares.sharedBy))
    .innerJoin(to, eq(to.id, shares.sharedTo))
    .where(eq(shares.contentId, id))
    .orderBy(desc(shares.createdAt));

  return {
    licenses: licenseRows.map((l) => ({
      ...l,
      kind: l.clipTarget
        ? `clip (${l.clipTarget === "ppt" ? "PowerPoint" : "Word"})`
        : "viewer",
      state: state(l.revokedAt, l.expiresAt, now),
    })),
    shares: shareRows.map((s) => ({
      ...s,
      state: state(s.revokedAt, s.notAfter, now),
    })),
  };
});
