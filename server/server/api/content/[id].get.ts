// GET /api/content/:id - metadata only, never segment plaintext/keys.
// Authentication (mtls.ts) establishes who you are; this adds the minimal
// authorization needed to prove the policy model works: visible to the
// creator, an addressed recipient, or a share recipient - nobody else.
// Full license/lease gating (actually *viewing* a segment) is milestone
// 3's job, not this. A snippet share's recipient sees the item's title,
// window and rules, but only the segments their share covers; the lease
// (lease.post.ts) enforces the same range when keys are asked for.
import { createError, defineEventHandler, getRouterParam } from "h3";
import { and, eq } from "drizzle-orm";
import { db } from "../../db";
import {
  content,
  contentRecipients,
  policies,
  readingPositions,
  segments,
  services,
  users,
} from "../../db/schema";
import type { MtlsContext } from "../../middleware/mtls";
import { getEffectiveAccess } from "../../utils/access";
import { assertUuid } from "../../utils/ids";
import { readTracking } from "../../utils/reading";

/**
 * @module api/content/[id].get
 * GET /api/content/:id - metadata only (title, window, policies, segment
 * sizes/kinds, tile positions), never plaintext or keys. User cert;
 * visible to creator/addressed recipient/share recipient (utils/access.ts,
 * tombstones 404). A snippet-share holder sees only their segments.
 * Recipients do not see each other (addressing is the creator's business).
 *
 * Called by: load() in app/pages/content/[id].vue and onMounted in app/pages/viewer/[id].vue.
 * @returns the metadata; `recipients` only for the creator, `yourAllowedTiers`/`yourShareRange` for
 *   the caller.
 * @throws 401 without a user certificate, 403 no access, 404 unknown or deleted.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required",
    });
  }

  const id = assertUuid(getRouterParam(event, "id"), "id");

  const [contentRow] = await db
    .select()
    .from(content)
    .where(eq(content.id, id))
    .limit(1);
  // Deleted items are gone for everyone, creator included (the row is
  // only a tombstone for the audit log).
  if (!contentRow || contentRow.deletedAt)
    throw createError({ statusCode: 404, statusMessage: "not found" });

  const access = await getEffectiveAccess(contentRow, mtls.userId);
  if (!access) {
    throw createError({
      statusCode: 403,
      statusMessage: "not addressed on this content",
    });
  }
  const isCreator = access.via === "creator";
  if (contentRow.status === "draft" && !isCreator)
    throw createError({ statusCode: 404, statusMessage: "not found" });
  // A service sees the person's own items, not ones addressed or shared to them.
  if (mtls.viaService && !isCreator)
    throw createError({ statusCode: 404, statusMessage: "not found" });
  /** The name of an outside service, for the creator. */
  const serviceName = async (serviceId: string | null) => {
    if (!serviceId || !isCreator) return null;
    const [row] = await db
      .select({ name: services.name })
      .from(services)
      .where(eq(services.id, serviceId));
    return row?.name ?? null;
  };

  const recipientRows = await db
    .select({
      userId: contentRecipients.userId,
      email: users.email,
      displayName: users.displayName,
      allowedTiers: contentRecipients.allowedTiers,
      leaseTtlOverrideSeconds: contentRecipients.leaseTtlOverrideSeconds,
    })
    .from(contentRecipients)
    .innerJoin(users, eq(users.id, contentRecipients.userId))
    .where(eq(contentRecipients.contentId, id));

  const policyRows = await db
    .select()
    .from(policies)
    .where(eq(policies.contentId, id));
  const segmentRows = await db
    .select({
      id: segments.id,
      segmentIndex: segments.segmentIndex,
      kind: segments.kind,
      sizeBytes: segments.sizeBytes,
      tileLeft: segments.tileLeft,
      tileTop: segments.tileTop,
      tileWidth: segments.tileWidth,
      tileHeight: segments.tileHeight,
      blockIndex: segments.blockIndex,
      place: segments.place,
    })
    .from(segments)
    .where(eq(segments.contentId, id))
    // Without an ORDER BY Postgres may return rows in any order (P8-40 caught it on 2026-12-12).
    .orderBy(segments.segmentIndex);
  // Someone holding a snippet share sees only the segments it covers: the
  // viewer leases exactly what's listed here (leasing the rest is refused,
  // "segment is outside the shared range"), and the rest isn't theirs to know.
  const range = access.shareRange;
  const visibleSegments =
    range?.kind === "range"
      ? segmentRows.filter(
          (s) =>
            s.segmentIndex >= range.startIndex &&
            s.segmentIndex <= range.endIndex,
        )
      : segmentRows;

  const [place] = await db
    .select({ segmentIndex: readingPositions.segmentIndex })
    .from(readingPositions)
    .where(
      and(
        eq(readingPositions.contentId, id),
        eq(readingPositions.userId, mtls.userId),
      ),
    );

  return {
    id: contentRow.id,
    // Where this reader was last (PUT .../position).
    position: place?.segmentIndex ?? null,
    title: contentRow.title,
    contentType: contentRow.contentType,
    status: contentRow.status,
    version: contentRow.version,
    replacedAt: contentRow.replacedAt,
    readTracking: readTracking(),
    notBefore: contentRow.notBefore,
    notAfter: contentRow.notAfter,
    leaseTtlDefaultSeconds: contentRow.leaseTtlDefaultSeconds,
    maxOfflineGraceSeconds: contentRow.maxOfflineGraceSeconds,
    allowedTiers: contentRow.allowedTiers,
    imageWidth: contentRow.imageWidth,
    imageHeight: contentRow.imageHeight,
    metadata: contentRow.metadata,
    pageSetup: contentRow.pageSetup,
    isCreator,
    // The state the creator is looking at: a release sends it back (`reviewed`).
    revision: isCreator ? contentRow.updatedAt : undefined,
    sentBy: await serviceName(contentRow.serviceId),
    changedBy: await serviceName(contentRow.changedByServiceId),
    accessVia: access.via,
    yourAllowedTiers: access.allowedTiers,
    yourShareRange: access.shareRange,
    policies: policyRows.map((p) => ({
      tier: p.tier,
      canView: p.canView,
      canClipWord: p.canClipWord,
      canClipPpt: p.canClipPpt,
      canClipOutlook: p.canClipOutlook,
      canShare: p.canShare,
      canShareWhole: p.canShareWhole,
      canRequestPrint: p.canRequestPrint,
      canAnnotate: p.canAnnotate,
    })),
    // Addressing is the creator's business; recipients don't see each other.
    recipients: isCreator ? recipientRows : undefined,
    segments: visibleSegments,
  };
});
