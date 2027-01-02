/**
 * @module api/clip/read.post
 * POST /api/clip/read - rudrm-agent (the reader's cert + device signature,
 * purpose `clip-read\n<ref>`) opens a clip reference found in an email
 * (site/history/outlook-clip-design.md). The reference is public; everything
 * is decided here for the reader: access, window, the tier's canClipOutlook,
 * share range and picture limits. Returns the same package as
 * /api/clip/redeem, so /api/clip/lease and revocation work unchanged.
 * Audited ("clip.read").
 *
 * Called by: read() in agent/src/clip.rs, for the Outlook add-in.
 * @returns issueClip()'s package: the signed license and the segments' ciphertext.
 * @throws 400 bad reference or range, 403 when status, window, access, policy or share range forbid it,
 *   404 unknown item, 409 item with no segments; 401 from authenticateClipCaller().
 */
import { randomBytes, randomUUID } from "node:crypto";
import { eq, max } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { clipGrants, content, policies, segments } from "../../db/schema";
import { getEffectiveAccess } from "../../utils/access";
import { authenticateClipCaller } from "../../utils/clip-caller";
import { assertWithinShare, issueClip } from "../../utils/clip-issue";
import { parseClipRef } from "../../utils/clip-ref";
import type { DeviceSignedFields } from "../../utils/device-auth";

/**
 * Refuses the request.
 * Called by: the handler below.
 * @param statusCode - HTTP status.
 * @param statusMessage - the reason.
 */
function fail(statusCode: number, statusMessage: string): never {
  throw createError({ statusCode, statusMessage });
}

export default defineEventHandler(async (event) => {
  const body = await readBody<Partial<DeviceSignedFields> & { ref?: string }>(
    event,
  );
  // Parsed first: what the device signs then can't carry a second line.
  const { contentId, version, range } = parseClipRef(body?.ref);
  const {
    user,
    device,
    fingerprint: deviceFingerprint,
  } = await authenticateClipCaller(event, body, `clip-read\n${body!.ref}`);

  const [contentRow] = await db
    .select()
    .from(content)
    .where(eq(content.id, contentId))
    .limit(1);
  if (!contentRow) fail(404, "content not found");
  if (contentRow.status !== "active") fail(403, "content is not active");
  const now = new Date();
  // Like other Office clips, the item's own window: an approved extension is view-only.
  if (now < contentRow.notBefore || now > contentRow.notAfter)
    fail(403, "content is outside its access window");
  const access = await getEffectiveAccess(contentRow, user.userId);
  if (!access) fail(403, "not addressed on this content");
  // After the access check, so that only someone who may read it learns that it changed.
  if (version !== contentRow.version)
    fail(
      409,
      "this clip is from another version of the item; ask the sender to copy it again",
    );

  // The reference names no tier: use one of the reader's that allows Outlook, E first.
  const rules = await db
    .select()
    .from(policies)
    .where(eq(policies.contentId, contentId));
  const policyRow = (["E", "D"] as const)
    .filter((tier) => access.allowedTiers.includes(tier))
    .map((tier) => rules.find((r) => r.tier === tier))
    .find((r) => r?.canView && r.canClipOutlook);
  if (!policyRow)
    fail(403, "the content's policy does not allow you to read it in Outlook");

  const [found] = await db
    .select({ maxIndex: max(segments.segmentIndex) })
    .from(segments)
    .where(eq(segments.contentId, contentId));
  if (found?.maxIndex == null) fail(409, "content has no segments");
  if (range.kind === "range" && range.endIndex > found.maxIndex)
    fail(400, `range is past the last segment (index ${found.maxIndex})`);
  assertWithinShare(access, range);

  // A grant row, already redeemed by this device: what /api/clip/lease checks.
  const grantId = randomUUID();
  return issueClip({
    contentRow,
    access,
    policyRow,
    userId: user.userId,
    userFingerprint: user.fingerprint,
    deviceId: device.id,
    deviceFingerprint,
    tier: policyRow.tier,
    targetApp: "outlook",
    grantId,
    range,
    event: "clip.read",
    record: (tx, licenseId, token) =>
      tx.insert(clipGrants).values({
        id: grantId,
        contentId,
        userId: user.userId,
        targetApp: "outlook",
        tier: policyRow.tier,
        contentVersion: contentRow.version,
        rangeKind: range.kind,
        rangeStart: range.kind === "range" ? range.startIndex : null,
        rangeEnd: range.kind === "range" ? range.endIndex : null,
        rangeStartOffset:
          range.kind === "range" ? (range.startOffset ?? null) : null,
        rangeEndOffset:
          range.kind === "range" ? (range.endOffset ?? null) : null,
        certFingerprint: user.fingerprint,
        nonce: randomBytes(16).toString("base64url"),
        expiresAt: now,
        signature: token,
        redeemedAt: now,
        redeemedByDeviceId: device.id,
        licenseId,
      }),
  });
});
