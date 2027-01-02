// POST /api/clip/redeem - plan.md §6 hand-off final step: "The add-in
// redeems the grant through the agent ... It gets the clip as encrypted
// segments plus a license."
//
// Two identities (utils/clip-caller.ts): the person's client cert over mTLS
// (rudrm-agent takes it from the Windows certificate store), and the device,
// which signs (purpose `clip-redeem\n<grantId>`) because rustls can't
// present an ML-DSA client cert. The license is bound to both: cnf.x5t#S256
// is the person's cert and cnf["dev#S256"] the device's key, and the grant
// records which device redeemed it, so only that person on that machine can
// lease keys for the clip afterwards.
import { and, eq, gt, isNull } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { clipGrants, content, policies } from "../../db/schema";
import { getEffectiveAccess } from "../../utils/access";
import { authenticateClipCaller } from "../../utils/clip-caller";
import { issueClip } from "../../utils/clip-issue";
import { CLIP_FLAG } from "../../utils/policy";
import type { DeviceSignedFields } from "../../utils/device-auth";
import { assertUuid } from "../../utils/ids";

/** The body: the grant to spend, plus the device's signature. */
interface RedeemRequest extends DeviceSignedFields {
  grantId: string;
}

/**
 * Refuses the request.
 * Called by: the handler below.
 * @param statusCode - HTTP status.
 * @param statusMessage - the reason.
 */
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
 *
 * Called by: redeem() in agent/src/clip.rs, when the person inserts a clip from the add-in's pane.
 * @returns issueClip()'s package: the signed license and the segments' ciphertext.
 * @throws 400 no grantId, 403 someone else's grant or access since lost, 404 unknown grant, 409
 *   spent or
 *   expired; 401 from authenticateClipCaller(). The claim comes before the policy check, so a grant
 *   refused by the latter is spent all the same.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<RedeemRequest>(event);
  if (!body?.grantId) fail(400, "grantId is required");
  assertUuid(body.grantId, "grantId");
  const {
    user,
    device,
    fingerprint: deviceFingerprint,
  } = await authenticateClipCaller(event, body, `clip-redeem\n${body.grantId}`);

  const [grant] = await db
    .select()
    .from(clipGrants)
    .where(eq(clipGrants.id, body.grantId))
    .limit(1);
  if (!grant) fail(404, "clip grant not found");
  // A grant is for one person; only that person's cert may redeem it.
  if (grant.userId !== user.userId)
    fail(403, "clip grant belongs to a different user");

  const now = new Date();
  // Single-use, atomically: the conditional UPDATE is the check. Two
  // concurrent redemptions can't both see redeemedAt = null and win.
  const [claimed] = await db
    .update(clipGrants)
    .set({ redeemedAt: now, redeemedByDeviceId: device.id })
    .where(
      and(
        eq(clipGrants.id, grant.id),
        isNull(clipGrants.redeemedAt),
        gt(clipGrants.expiresAt, now),
      ),
    )
    .returning();
  if (!claimed) fail(409, "clip grant already redeemed or expired");

  // Re-run the policy check at redemption: access may have changed since
  // the grant was issued (addressing edit, share revoked, window closed).
  const [contentRow] = await db
    .select()
    .from(content)
    .where(eq(content.id, grant.contentId))
    .limit(1);
  if (!contentRow || contentRow.status !== "active")
    fail(403, "content is not active");
  if (now < contentRow.notBefore || now > contentRow.notAfter)
    fail(403, "content is outside its access window");
  const access = await getEffectiveAccess(contentRow, grant.userId);
  if (!access || !access.allowedTiers.includes(grant.tier))
    fail(403, "tier no longer allowed for this content");
  // The range was chosen by paragraph number on the text as it was then.
  if (grant.contentVersion !== contentRow.version)
    fail(409, "the item has a newer version; copy it again from the viewer");
  const [policyRow] = await db
    .select()
    .from(policies)
    .where(
      and(
        eq(policies.contentId, grant.contentId),
        eq(policies.tier, grant.tier),
      ),
    )
    .limit(1);
  if (
    !policyRow ||
    !policyRow[CLIP_FLAG[grant.targetApp]] ||
    !policyRow.canView
  )
    fail(403, `policy no longer allows clipping to ${grant.targetApp}`);

  return issueClip({
    contentRow,
    access,
    policyRow,
    userId: grant.userId,
    userFingerprint: user.fingerprint,
    deviceId: device.id,
    deviceFingerprint,
    tier: grant.tier,
    targetApp: grant.targetApp,
    grantId: grant.id,
    range:
      grant.rangeKind === "range"
        ? {
            kind: "range",
            startIndex: grant.rangeStart!,
            endIndex: grant.rangeEnd!,
          }
        : { kind: "whole" },
    event: "clip.redeemed",
    record: (tx, licenseId) =>
      tx
        .update(clipGrants)
        .set({ licenseId })
        .where(eq(clipGrants.id, grant.id)),
  });
});
