// POST /api/clip - plan.md §6 "Clip to Word / PowerPoint", steps 1-2.
// The viewer (user mTLS cert) asks to clip a range (or the whole item)
// into Word or PowerPoint. Runs the policy check, then issues an
// ML-DSA-signed, single-use ClipGrant. No keys or plaintext move here -
// the grant is redeemed later by rudrm-agent (POST /api/clip/redeem), which
// is what actually receives the encrypted segments.
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, gte, lte, max } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../db";
import { clipGrants, content, policies, segments } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";
import { getEffectiveAccess } from "../utils/access";
import { appendAudit } from "../utils/audit";
import { assertClipFits } from "../utils/clip-segments";
import { assertUuid } from "../utils/ids";
import { signClipGrant, type ClipGrantPayload } from "../utils/license-token";
import type { Tier } from "../utils/policy";

// How long a grant can sit unredeemed in the "Authorized clips" pane.
// Short on purpose: it's a hand-off token, not an access grant - the
// clip's lifetime after redemption comes from its license + leases.
const REDEEM_WINDOW_MS = 10 * 60 * 1000;

interface ClipRequest {
  contentId: string;
  tier: Tier;
  targetApp: "word" | "ppt";
  range?: ClipGrantPayload["range"];
}

function fail(statusCode: number, statusMessage: string): never {
  throw createError({ statusCode, statusMessage });
}

/**
 * @module api/clip.post
 * POST /api/clip - the viewer (user cert) asks to clip a range or the whole
 * item into Word/PowerPoint. Checks the tier's canClipWord/canClipPpt, the
 * caller's share range and picture limits (utils/clip-segments.ts), then
 * issues a single-use ML-DSA ClipGrant (10 min; utils/license-token.ts) and
 * stores its row. No keys/plaintext move here - rudrm-agent redeems it via
 * POST /api/clip/redeem. Audited ("clip.requested").
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") fail(401, "a user client certificate is required");

  const body = await readBody<ClipRequest>(event);
  if (!body?.contentId) fail(400, "contentId is required");
  assertUuid(body.contentId, "contentId");
  if (body.tier !== "E" && body.tier !== "D") fail(400, "tier must be 'E' or 'D'");
  if (body.targetApp !== "word" && body.targetApp !== "ppt") fail(400, "targetApp must be 'word' or 'ppt'");
  const asked: ClipGrantPayload["range"] = body.range ?? { kind: "whole" };
  const range = asked;
  if (range.kind === "range") {
    if (!Number.isInteger(range.startIndex) || !Number.isInteger(range.endIndex) || range.startIndex < 0 || range.endIndex < range.startIndex) {
      fail(400, "range must be {kind:'range', startIndex, endIndex} with 0 <= startIndex <= endIndex");
    }
    // A snippet: both offsets or neither.
    const { startOffset: so, endOffset: eo } = range;
    if (so !== undefined || eo !== undefined) {
      if (!Number.isInteger(so) || !Number.isInteger(eo) || so! < 0 || eo! < 0 || so! > 1_000_000 || eo! > 1_000_000) {
        fail(400, "range.startOffset and range.endOffset must both be non-negative integers");
      }
      if (range.startIndex === range.endIndex && eo! <= so!) fail(400, "range.endOffset must be after range.startOffset");
    }
  } else if (range.kind !== "whole") {
    fail(400, "range.kind must be 'whole' or 'range'");
  }
  // Only the known fields go into the signed grant and the row.
  const snippet = range.kind === "range" && range.startOffset !== undefined;
  const clean: ClipGrantPayload["range"] =
    range.kind === "whole"
      ? { kind: "whole" }
      : {
          kind: "range",
          startIndex: range.startIndex,
          endIndex: range.endIndex,
          ...(snippet ? { startOffset: range.startOffset, endOffset: range.endOffset } : {}),
        };

  const [contentRow] = await db.select().from(content).where(eq(content.id, body.contentId)).limit(1);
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
    .where(and(eq(policies.contentId, body.contentId), eq(policies.tier, body.tier)))
    .limit(1);
  const allowed = body.targetApp === "word" ? policyRow?.canClipWord : policyRow?.canClipPpt;
  if (!allowed) fail(403, `tier ${body.tier} policy does not allow clipping to ${body.targetApp}`);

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
      .select({ kind: segments.kind, blockIndex: segments.blockIndex, sizeBytes: segments.sizeBytes })
      .from(segments)
      .where(and(
        eq(segments.contentId, body.contentId),
        range.kind === "range" ? and(gte(segments.segmentIndex, range.startIndex), lte(segments.segmentIndex, range.endIndex)) : undefined,
      )),
  );

  // A share recipient can only clip within what was shared to them.
  if (access.via === "share" && access.shareRange?.kind === "range") {
    const { startIndex, endIndex } = access.shareRange;
    if (range.kind === "whole" || range.startIndex < startIndex || range.endIndex > endIndex) {
      fail(403, "clip range is outside the shared range");
    }
  }

  // The grant must be redeemed within REDEEM_WINDOW_MS, and never after the
  // caller's own access ends.
  const cap = Math.min(contentRow.notAfter.getTime(), access.shareNotAfter?.getTime() ?? Infinity);
  const expiresAt = new Date(Math.min(now.getTime() + REDEEM_WINDOW_MS, cap));
  const grantId = randomUUID();
  const nonce = randomBytes(32).toString("base64url");

  const token = await signClipGrant({
    grantId,
    contentId: body.contentId,
    userId: mtls.userId,
    tier: body.tier,
    targetApp: body.targetApp,
    range: clean,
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
      rangeKind: range.kind,
      rangeStart: range.kind === "range" ? range.startIndex : null,
      rangeEnd: range.kind === "range" ? range.endIndex : null,
      rangeStartOffset: clean.kind === "range" ? (clean.startOffset ?? null) : null,
      rangeEndOffset: clean.kind === "range" ? (clean.endOffset ?? null) : null,
      certFingerprint: mtls.fingerprint,
      nonce,
      expiresAt,
      signature: token,
      createdAt: now,
    });

    await appendAudit("clip.granted", mtls.userId, body.contentId, {
      grantId,
      tier: body.tier,
      targetApp: body.targetApp,
      range: clean,
      via: access.via,
    }, tx);
  });

  return { grantId, grant: token, expiresAt };
});
