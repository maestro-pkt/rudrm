// POST /api/clip - plan.md §6 "Clip to Word / PowerPoint", steps 1-2.
// The viewer (user mTLS cert) asks to clip a range (or the whole item)
// into Word, PowerPoint or an email. Runs the policy check, then issues an
// ML-DSA-signed, single-use ClipGrant (for an email, a public reference instead). No keys or
// plaintext move here - the grant is redeemed later by rudrm-agent (POST
// /api/clip/redeem), which is what actually receives the encrypted segments.
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, gte, lte, max } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../db";
import { clipGrants, content, policies, segments } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";
import { getEffectiveAccess } from "../utils/access";
import { appendAudit } from "../utils/audit";
import { assertWithinShare } from "../utils/clip-issue";
import { cleanRange, formatClipRef } from "../utils/clip-ref";
import { assertClipFits } from "../utils/clip-segments";
import { assertUuid } from "../utils/ids";
import { signClipGrant, type ClipGrantPayload } from "../utils/license-token";
import { CLIP_FLAG, type Tier } from "../utils/policy";

// How long a grant can sit unredeemed in the "Authorized clips" pane.
// Short on purpose: it's a hand-off token, not an access grant - the
// clip's lifetime after redemption comes from its license + leases.
const REDEEM_WINDOW_MS = 10 * 60 * 1000;

/**
 * The body. targetApp is really a CLIP_FLAG key: "outlook" is accepted too, and takes the reference
 * path.
 */
interface ClipRequest {
  contentId: string;
  tier: Tier;
  targetApp: "word" | "ppt";
  range?: ClipGrantPayload["range"];
}

/**
 * Refuses the request.
 * Called by: the handler below.
 * @param statusCode - HTTP status.
 * @param statusMessage - the reason, shown to the person.
 */
function fail(statusCode: number, statusMessage: string): never {
  throw createError({ statusCode, statusMessage });
}

/**
 * @module api/clip.post
 * POST /api/clip - the viewer (user cert) asks to clip a range or the whole
 * item into Word, PowerPoint or an email. Checks the tier's canClip* flag, the
 * caller's share range and picture limits (utils/clip-segments.ts), then
 * issues a single-use ML-DSA ClipGrant (10 min; utils/license-token.ts) and
 * stores its row. No keys/plaintext move here - rudrm-agent redeems it via
 * POST /api/clip/redeem. For "outlook" it returns a reference instead of a
 * grant. Audited ("clip.granted").
 *
 * Called by: copyTo() in app/pages/viewer/[id].vue.
 * @returns `{ grantId, grant, expiresAt }`, or `{ ref }` for "outlook".
 * @throws 401 without a user certificate; 400 bad body or range; 403 when status, window, tier, policy
 *   or share range forbid it; 404 unknown item; 409 item with no segments.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user")
    fail(401, "a user client certificate is required");

  const body = await readBody<ClipRequest>(event);
  if (!body?.contentId) fail(400, "contentId is required");
  assertUuid(body.contentId, "contentId");
  if (body.tier !== "E" && body.tier !== "D")
    fail(400, "tier must be 'E' or 'D'");
  if (!Object.hasOwn(CLIP_FLAG, body.targetApp))
    fail(400, "targetApp must be 'word', 'ppt' or 'outlook'");
  // Only the known fields go into the signed grant, the row and the reference.
  const range = cleanRange(body.range ?? { kind: "whole" });

  const [contentRow] = await db
    .select()
    .from(content)
    .where(eq(content.id, body.contentId))
    .limit(1);
  if (!contentRow) fail(404, "content not found");
  if (contentRow.status !== "active") fail(403, "content is not active");
  const now = new Date();
  if (now < contentRow.notBefore || now > contentRow.notAfter) {
    fail(403, "content is outside its access window");
  }

  const access = await getEffectiveAccess(contentRow, mtls.userId);
  if (!access) fail(403, "not addressed on this content");
  if (!access.allowedTiers.includes(body.tier)) {
    fail(403, `tier ${body.tier} is not available to you for this content`);
  }

  const [policyRow] = await db
    .select()
    .from(policies)
    .where(
      and(eq(policies.contentId, body.contentId), eq(policies.tier, body.tier)),
    )
    .limit(1);
  if (!policyRow?.[CLIP_FLAG[body.targetApp]])
    fail(
      403,
      `tier ${body.tier} policy does not allow clipping to ${body.targetApp}`,
    );

  const [found] = await db
    .select({ maxIndex: max(segments.segmentIndex) })
    .from(segments)
    .where(eq(segments.contentId, body.contentId));
  const { maxIndex } = found!; // an aggregate always returns one row
  if (maxIndex === null) fail(409, "content has no segments");
  if (range.kind === "range" && range.endIndex > maxIndex) {
    fail(400, `range is past the last segment (index ${maxIndex})`);
  }
  // Pictures count against the clip's limits (utils/clip-segments.ts); redeem checks again.
  assertClipFits(
    await db
      .select({
        kind: segments.kind,
        blockIndex: segments.blockIndex,
        sizeBytes: segments.sizeBytes,
      })
      .from(segments)
      .where(
        and(
          eq(segments.contentId, body.contentId),
          range.kind === "range"
            ? and(
                gte(segments.segmentIndex, range.startIndex),
                lte(segments.segmentIndex, range.endIndex),
              )
            : undefined,
        ),
      ),
  );

  assertWithinShare(access, range);

  // An email carries only a public reference, checked per reader by
  // /api/clip/read, so there is no grant to sign or redeem.
  if (body.targetApp === "outlook") {
    await appendAudit("clip.granted", mtls.userId, body.contentId, {
      tier: body.tier,
      targetApp: body.targetApp,
      range,
    });
    return { ref: formatClipRef(body.contentId, range, contentRow.version) };
  }

  // The grant must be redeemed within REDEEM_WINDOW_MS, and never after the
  // caller's own access ends.
  const cap = Math.min(
    contentRow.notAfter.getTime(),
    access.shareNotAfter?.getTime() ?? Infinity,
  );
  const expiresAt = new Date(Math.min(now.getTime() + REDEEM_WINDOW_MS, cap));
  const grantId = randomUUID();
  const nonce = randomBytes(32).toString("base64url");

  const token = await signClipGrant({
    grantId,
    contentId: body.contentId,
    userId: mtls.userId,
    tier: body.tier,
    targetApp: body.targetApp,
    range,
    cnf: { "x5t#S256": mtls.fingerprint },
    nonce,
    issuedAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  });

  await db.transaction(async (tx) => {
    await tx.insert(clipGrants).values({
      id: grantId,
      contentId: body.contentId,
      userId: mtls.userId,
      targetApp: body.targetApp,
      tier: body.tier,
      contentVersion: contentRow.version,
      rangeKind: range.kind,
      rangeStart: range.kind === "range" ? range.startIndex : null,
      rangeEnd: range.kind === "range" ? range.endIndex : null,
      rangeStartOffset:
        range.kind === "range" ? (range.startOffset ?? null) : null,
      rangeEndOffset: range.kind === "range" ? (range.endOffset ?? null) : null,
      certFingerprint: mtls.fingerprint,
      nonce,
      expiresAt,
      signature: token,
      createdAt: now,
    });

    await appendAudit(
      "clip.granted",
      mtls.userId,
      body.contentId,
      {
        grantId,
        tier: body.tier,
        targetApp: body.targetApp,
        range,
        via: access.via,
      },
      tx,
    );
  });

  return { grantId, grant: token, expiresAt };
});
