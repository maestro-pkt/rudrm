import { and, asc, eq, inArray } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../db";
import { content, licenses, segments } from "../../../db/schema";
import { requireUser } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { requireLiveLease } from "../../../utils/live-lease";
import { readTracking, recordReading } from "../../../utils/reading";

/**
 * @module api/content/[id]/reading.post
 * POST /api/content/:id/reading {leaseId, seen: [{segmentIndex, seconds}]} - the
 * viewer says which parts were on screen and for how long. Needs a live browser
 * lease for the item; only its segments count, and seconds are capped at the
 * time since the last report. The creator's own reading isn't kept. Not
 * audited: too frequent.
 *
 * Called by: reportReading() in app/pages/viewer/[id].vue.
 * @returns `{ tracking, added }`.
 * @throws 400, 401 lease over, 403 not your lease or not this item's, 404.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body =
    (await readBody<{ leaseId?: unknown; seen?: unknown }>(event)) ?? {};
  const leaseId = assertUuid(body.leaseId, "leaseId");
  const seen = body.seen as { segmentIndex: number; seconds: number }[];
  if (
    !Array.isArray(seen) ||
    seen.length > 5000 ||
    !seen.every(
      (s) => Number.isInteger(s?.segmentIndex) && Number.isFinite(s?.seconds),
    )
  ) {
    throw createError({
      statusCode: 400,
      statusMessage: "seen must be a list of {segmentIndex, seconds}",
    });
  }

  const { license, segmentIds } = await requireLiveLease(caller, leaseId);
  if (license.contentId !== id)
    throw createError({
      statusCode: 403,
      statusMessage: "that lease is for another item",
    });
  if (!readTracking()) return { tracking: false, added: 0 };

  const [item] = await db
    .select({ createdBy: content.createdBy, version: content.version })
    .from(content)
    .where(eq(content.id, id))
    .limit(1);
  if (!item || item.createdBy === caller.userId)
    return { tracking: true, added: 0 };

  const leased = await db
    .select({ segmentIndex: segments.segmentIndex })
    .from(segments)
    .where(and(eq(segments.contentId, id), inArray(segments.id, segmentIds)));
  const allowed = new Set(leased.map((s) => s.segmentIndex));
  const [first] = await db
    .select({ issuedAt: licenses.issuedAt })
    .from(licenses)
    .where(and(eq(licenses.contentId, id), eq(licenses.userId, caller.userId)))
    .orderBy(asc(licenses.issuedAt))
    .limit(1);

  const added = await recordReading(
    id,
    caller.userId,
    seen.filter((s) => allowed.has(s.segmentIndex)),
    first!.issuedAt,
    new Date(),
    item.version,
  );
  return { tracking: true, added };
});
