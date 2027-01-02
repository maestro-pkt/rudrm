/**
 * @module utils/clip-issue
 * What handing a clip to a person involves, shared by POST /api/clip/redeem
 * (Word and PowerPoint) and POST /api/clip/read (a reference in an email), so
 * the two can't drift: the share-range limit, and issuing the clip license
 * with its ciphertext. The routes check access and the per-app flag themselves.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, lte, ne } from "drizzle-orm";
import { createError } from "h3";
import { db } from "../db";
import { content, licenses, policies, segments, users } from "../db/schema";
import type { getEffectiveAccess } from "./access";
import { appendAudit } from "./audit";
import { firstOpenNotice } from "./readers";
import type { ClipRange } from "./clip-ref";
import { assertClipFits, watermarkClipTile } from "./clip-segments";
import { personMarkFor } from "./item-mark-key";
import { signLicense } from "./license-token";
import type { ClipApp, Tier } from "./policy";
import { getObject } from "./s3";

/** A resolved access path: what getEffectiveAccess() returns when there is one. */
type Access = NonNullable<Awaited<ReturnType<typeof getEffectiveAccess>>>;

/**
 * A share recipient can only clip within what was shared to them.
 * Called by: api/clip.post.ts and api/clip/read.post.ts.
 * @param access - the caller's access path.
 * @param range - the segments they want to clip.
 * @throws 403 when the range goes outside the shared one.
 */
export function assertWithinShare(access: Access, range: ClipRange): void {
  if (access.via !== "share" || access.shareRange?.kind !== "range") return;
  const { startIndex, endIndex } = access.shareRange;
  if (
    range.kind === "whole" ||
    range.startIndex < startIndex ||
    range.endIndex > endIndex
  ) {
    throw createError({
      statusCode: 403,
      statusMessage: "clip range is outside the shared range",
    });
  }
}

/** Everything issueClip() needs, already checked by the route. */
interface IssueClip {
  contentRow: typeof content.$inferSelect;
  access: Access;
  policyRow: typeof policies.$inferSelect;
  userId: string;
  userFingerprint: string;
  deviceId: string;
  deviceFingerprint: string;
  tier: Tier;
  targetApp: ClipApp;
  grantId: string;
  range: ClipRange;
  /** "clip.redeemed" or "clip.read". */
  event: string;
  /** Writes the clip_grants row (or completes the claimed one) with the license, in the same transaction. */
  record: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    licenseId: string,
    token: string,
    expiresAt: Date,
  ) => Promise<unknown>;
}

/**
 * Issues a clip license bound to the person and the device and returns the
 * package rudrm-agent keeps: ciphertext only, picture tiles watermarked with
 * the person's name. The caller has already checked access and policy.
 * Called by: api/clip/redeem.post.ts and api/clip/read.post.ts.
 * @param c - the checked clip.
 * @returns the license, and the segments as base64 ciphertext in reading order.
 * @throws 413 when the clip holds more pictures than allowed (assertClipFits).
 */
export async function issueClip(c: IssueClip) {
  const now = new Date();
  const rangeFilter =
    c.range.kind === "range"
      ? and(
          gte(segments.segmentIndex, c.range.startIndex),
          lte(segments.segmentIndex, c.range.endIndex),
        )
      : undefined;
  const segmentRows = await db
    .select()
    .from(segments)
    // The header and footer stay with the pages; a clip is the text.
    .where(
      and(
        eq(segments.contentId, c.contentRow.id),
        rangeFilter,
        ne(segments.kind, "page_text"),
      ),
    )
    .orderBy(asc(segments.segmentIndex));
  assertClipFits(segmentRows);
  const [person] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, c.userId))
    .limit(1);

  const licenseId = randomUUID();
  const { notBefore, notAfter } = c.contentRow;
  const expiresAt =
    c.access.shareNotAfter && c.access.shareNotAfter < notAfter
      ? c.access.shareNotAfter
      : notAfter;
  const rights = {
    canView: c.policyRow.canView,
    canClipWord: c.policyRow.canClipWord,
    canClipPpt: c.policyRow.canClipPpt,
    canClipOutlook: c.policyRow.canClipOutlook,
    canShare: c.policyRow.canShare,
    canShareWhole: c.policyRow.canShareWhole,
  };
  const token = await signLicense({
    licenseId,
    contentId: c.contentRow.id,
    userId: c.userId,
    tier: c.tier,
    rights,
    cnf: { "x5t#S256": c.userFingerprint, "dev#S256": c.deviceFingerprint },
    notBefore: notBefore.toISOString(),
    notAfter: notAfter.toISOString(),
    issuedAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  });
  const firstOpen = await firstOpenNotice(c.contentRow, c.userId);
  await db.transaction(async (tx) => {
    await tx.insert(licenses).values({
      id: licenseId,
      contentId: c.contentRow.id,
      userId: c.userId,
      certFingerprint: c.userFingerprint,
      tier: c.tier,
      rightsSnapshot: rights,
      issuedAt: now,
      expiresAt,
      signature: token,
    });
    await c.record(tx, licenseId, token, expiresAt);
    await appendAudit(
      c.event,
      c.userId,
      c.contentRow.id,
      {
        grantId: c.grantId,
        licenseId,
        deviceId: c.deviceId,
        targetApp: c.targetApp,
        segmentCount: segmentRows.length,
        pictureTiles: segmentRows.filter((s) => s.kind === "image_tile").length,
      },
      tx,
    );
  });
  firstOpen();

  // Ciphertext only (iv||tag||ct) - the DEKs come later, per lease,
  // ML-KEM-wrapped to the agent (POST /api/clip/lease). Picture tiles are
  // opened here, watermarked with the person's name, and sealed again under
  // the same DEK (utils/clip-segments.ts); their position and size go along so
  // the add-in can put the tiles back together.
  const label = `${person?.email ?? c.userId} · ${now.toISOString()} · clip:${licenseId.slice(0, 8)}`;
  const mark = await personMarkFor(c.contentRow.id, c.userId);
  const segmentBlobs = await Promise.all(
    segmentRows.map(async (seg) => {
      const stored = await getObject(seg.objectKey);
      const tile = seg.kind === "image_tile";
      return {
        segmentId: seg.id,
        index: seg.segmentIndex,
        kind: seg.kind,
        // Its column in a side by side layout, so the add-in can lay it out the same way.
        ...(seg.place ? { place: seg.place } : {}),
        ciphertext: (tile
          ? await watermarkClipTile(seg, stored, mark, label)
          : stored
        ).toString("base64"),
        ...(tile
          ? {
              block: seg.blockIndex,
              left: seg.tileLeft,
              top: seg.tileTop,
              width: seg.tileWidth,
              height: seg.tileHeight,
            }
          : {}),
      };
    }),
  );

  return {
    grantId: c.grantId,
    licenseId,
    license: token,
    contentId: c.contentRow.id,
    title: c.contentRow.title,
    tier: c.tier,
    targetApp: c.targetApp,
    expiresAt,
    segments: segmentBlobs,
  };
}
