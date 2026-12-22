// POST /api/clip/redeem - plan.md §6 hand-off final step: "The add-in
// redeems the grant through the agent ... It gets the clip as encrypted
// segments plus a license."
//
// Two identities (utils/clip-caller.ts): the person's client cert over mTLS
// (rudrm-agent takes it from the Windows certificate store), and the device,
// which signs (purpose `clip-redeem\n<grantId>`) because rustls can't
// present an ML-DSA client cert. The license is bound to both: cnf.x5t#S256
// is the person's cert and cnf["dev#S256"] the device cert, and the grant
// records which device redeemed it, so only that person on that machine can
// lease keys for the clip afterwards.
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, gte, isNull, lte } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { clipGrants, content, licenses, policies, segments, users } from "../../db/schema";
import { getEffectiveAccess } from "../../utils/access";
import { appendAudit } from "../../utils/audit";
import { authenticateClipCaller } from "../../utils/clip-caller";
import { assertClipFits, watermarkClipTile } from "../../utils/clip-segments";
import type { DeviceSignedFields } from "../../utils/device-auth";
import { assertUuid } from "../../utils/ids";
import { signLicense } from "../../utils/license-token";
import { getObject } from "../../utils/s3";

interface RedeemRequest extends DeviceSignedFields {
  grantId: string;
}

function fail(statusCode: number, statusMessage: string): never {
  throw createError({ statusCode, statusMessage });
}

/**
 * @module api/clip/redeem.post
 * POST /api/clip/redeem - rudrm-agent (person cert + device signature,
 * purpose clip-redeem) atomically claims a single-use ClipGrant (conditional
 * UPDATE is the check), re-runs the policy check, issues a clip license
 * bound to both identities, and returns segment ciphertext (picture tiles
 * watermarked with the clipper's name, utils/clip-segments.ts). DEKs come
 * later per lease (POST /api/clip/lease). Audited.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<RedeemRequest>(event);
  if (!body?.grantId) fail(400, "grantId is required");
  assertUuid(body.grantId, "grantId");
  const { user, device, fingerprint: deviceFingerprint } = await authenticateClipCaller(event, body, `clip-redeem\n${body.grantId}`);

  const [grant] = await db.select().from(clipGrants).where(eq(clipGrants.id, body.grantId)).limit(1);
  if (!grant) fail(404, "clip grant not found");
  // A grant is for one person; only that person's cert may redeem it.
  if (grant.userId !== user.userId) fail(403, "clip grant belongs to a different user");

  const now = new Date();
  // Single-use, atomically: the conditional UPDATE is the check. Two
  // concurrent redemptions can't both see redeemedAt = null and win.
  const [claimed] = await db
    .update(clipGrants)
    .set({ redeemedAt: now, redeemedByDeviceId: device.id })
    .where(and(eq(clipGrants.id, grant.id), isNull(clipGrants.redeemedAt), gt(clipGrants.expiresAt, now)))
    .returning();
  if (!claimed) fail(409, "clip grant already redeemed or expired");

  // Re-run the policy check at redemption: access may have changed since
  // the grant was issued (addressing edit, share revoked, window closed).
  const [contentRow] = await db.select().from(content).where(eq(content.id, grant.contentId)).limit(1);
  if (!contentRow || contentRow.status !== "active") fail(403, "content is not active");
  if (now < contentRow.notBefore || now > contentRow.notAfter) fail(403, "content is outside its access window");
  const access = await getEffectiveAccess(contentRow, grant.userId);
  if (!access || !access.allowedTiers.includes(grant.tier)) fail(403, "tier no longer allowed for this content");
  const [policyRow] = await db
    .select()
    .from(policies)
    .where(and(eq(policies.contentId, grant.contentId), eq(policies.tier, grant.tier)))
    .limit(1);
  const stillAllowed = grant.targetApp === "word" ? policyRow?.canClipWord : policyRow?.canClipPpt;
  if (!policyRow || !stillAllowed || !policyRow.canView) fail(403, `policy no longer allows clipping to ${grant.targetApp}`);

  const rangeFilter =
    grant.rangeKind === "range"
      ? and(gte(segments.segmentIndex, grant.rangeStart!), lte(segments.segmentIndex, grant.rangeEnd!))
      : undefined;
  const segmentRows = await db
    .select()
    .from(segments)
    .where(and(eq(segments.contentId, grant.contentId), rangeFilter))
    .orderBy(asc(segments.segmentIndex));
  assertClipFits(segmentRows);
  const [clipper] = await db.select({ email: users.email }).from(users).where(eq(users.id, grant.userId)).limit(1);

  const licenseId = randomUUID();
  const expiresAt =
    access.shareNotAfter && access.shareNotAfter < contentRow.notAfter ? access.shareNotAfter : contentRow.notAfter;
  const rights = {
    canView: policyRow.canView,
    canClipWord: policyRow.canClipWord,
    canClipPpt: policyRow.canClipPpt,
    canShare: policyRow.canShare,
    canShareWhole: policyRow.canShareWhole,
  };
  const token = await signLicense({
    licenseId,
    contentId: grant.contentId,
    userId: grant.userId,
    tier: grant.tier,
    rights,
    cnf: { "x5t#S256": user.fingerprint, "dev#S256": deviceFingerprint },
    notBefore: contentRow.notBefore.toISOString(),
    notAfter: contentRow.notAfter.toISOString(),
    issuedAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  });
  await db.transaction(async (tx) => {
    await tx.insert(licenses).values({
      id: licenseId,
      contentId: grant.contentId,
      userId: grant.userId,
      certFingerprint: user.fingerprint,
      tier: grant.tier,
      rightsSnapshot: rights,
      issuedAt: now,
      expiresAt,
      signature: token,
    });
    await tx.update(clipGrants).set({ licenseId }).where(eq(clipGrants.id, grant.id));
    await appendAudit("clip.redeemed", grant.userId, grant.contentId, {
      grantId: grant.id,
      licenseId,
      deviceId: device.id,
      targetApp: grant.targetApp,
      segmentCount: segmentRows.length,
      pictureTiles: segmentRows.filter((s) => s.kind === "image_tile").length,
    }, tx);
  });

  // Ciphertext only (iv||tag||ct) - the DEKs come later, per lease,
  // ML-KEM-wrapped to the agent (POST /api/clip/lease). Picture tiles are
  // opened here, watermarked with the clipper's name, and sealed again under
  // the same DEK (utils/clip-segments.ts); their position and size go along so
  // the add-in can put the tiles back together.
  const label = `${clipper?.email ?? grant.userId} · ${now.toISOString()} · clip:${licenseId.slice(0, 8)}`;
  const segmentBlobs = await Promise.all(
    segmentRows.map(async (seg) => {
      const stored = await getObject(seg.objectKey);
      const tile = seg.kind === "image_tile";
      return {
        segmentId: seg.id,
        index: seg.segmentIndex,
        kind: seg.kind,
        ciphertext: (tile ? await watermarkClipTile(seg, stored, label) : stored).toString("base64"),
        ...(tile
          ? { block: seg.blockIndex, left: seg.tileLeft, top: seg.tileTop, width: seg.tileWidth, height: seg.tileHeight }
          : {}),
      };
    }),
  );

  return {
    grantId: grant.id,
    licenseId,
    license: token,
    contentId: grant.contentId,
    title: contentRow.title,
    tier: grant.tier,
    targetApp: grant.targetApp,
    expiresAt,
    segments: segmentBlobs,
  };
});
