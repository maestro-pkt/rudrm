// POST /api/license - plan.md §3 step 1. Issues an ML-DSA-signed,
// cert-bound license for one content item + tier. Never contains keys.
import { randomInt, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../db";
import { content, licenses, policies } from "../db/schema";
import type { MtlsContext } from "../middleware/mtls";
import { accessWindowEnd } from "../utils/extensions";
import { getEffectiveAccess } from "../utils/access";
import { appendAudit } from "../utils/audit";
import { assertUuid } from "../utils/ids";
import { signLicense } from "../utils/license-token";
import type { Tier } from "../utils/policy";
import { requireDeviceAttestation } from "../utils/tier-e";
import { firstOpenNotice } from "../utils/readers";

/** The body. */
interface LicenseRequest {
  contentId: string;
  tier: Tier;
  // Tier E only: the token POST /api/attest returned (utils/tier-e.ts).
  attestation?: string;
}

/**
 * @module api/license.post
 * POST /api/license {contentId, tier, attestation?} - issues a
 * ML-DSA-signed, cert-bound license (never contains keys). User cert;
 * effective tier from utils/access.ts, window via utils/extensions.ts,
 * View right and Tier E device proof enforced (403s). License capped at
 * the access window (share expiry included). Audited ("license.granted").
 *
 * Called by: onMounted in app/pages/viewer/[id].vue.
 * @returns `{ licenseId, license, expiresAt, viewCode }`; license is the signed token, viewCode the six
 *   digits the viewer's visible marks carry (app/utils/text-watermark.ts).
 * @throws 401 without a user certificate, 400 bad body, 403 (see above), 404 unknown item.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required",
    });
  }

  const body = await readBody<LicenseRequest>(event);
  if (!body?.contentId) {
    throw createError({
      statusCode: 400,
      statusMessage: "contentId is required",
    });
  }
  assertUuid(body.contentId, "contentId");
  if (body.tier !== "E" && body.tier !== "D") {
    throw createError({
      statusCode: 400,
      statusMessage: "tier must be 'E' or 'D'",
    });
  }

  const [contentRow] = await db
    .select()
    .from(content)
    .where(eq(content.id, body.contentId))
    .limit(1);
  if (!contentRow)
    throw createError({ statusCode: 404, statusMessage: "content not found" });
  if (contentRow.status !== "active") {
    throw createError({
      statusCode: 403,
      statusMessage: "content is not active",
    });
  }

  const now = new Date();
  // Creator, addressed recipient, or share recipient - see access.ts for
  // why a share can never grant more than the sharer themselves had.
  const access = await getEffectiveAccess(contentRow, mtls.userId);
  // The item's window, or an extension approved for this access path (utils/extensions.ts).
  const windowEnd = await accessWindowEnd(contentRow, mtls.userId, access);
  if (now < contentRow.notBefore || now > windowEnd) {
    throw createError({
      statusCode: 403,
      statusMessage: "content is outside its access window",
    });
  }
  if (!access) {
    throw createError({
      statusCode: 403,
      statusMessage: "not addressed on this content",
    });
  }
  if (!access.allowedTiers.includes(body.tier)) {
    throw createError({
      statusCode: 403,
      statusMessage: `tier ${body.tier} is not available to you for this content`,
    });
  }

  // Tier E must be proven with a device attestation (threat model T-01).
  const attested =
    body.tier === "E" ? await requireDeviceAttestation(body.attestation) : null;
  const [policyRow] = await db
    .select()
    .from(policies)
    .where(
      and(eq(policies.contentId, body.contentId), eq(policies.tier, body.tier)),
    )
    .limit(1);
  if (!policyRow) {
    throw createError({
      statusCode: 403,
      statusMessage: `no policy defined for tier ${body.tier}`,
    });
  }
  // Threat model T-02: the View right was stored and shown but never enforced.
  if (!policyRow.canView) {
    throw createError({
      statusCode: 403,
      statusMessage: `viewing isn't allowed on tier ${body.tier}`,
    });
  }

  // A license carries no keys. It records what this person may do, signed and
  // bound to this certificate (cnf.x5t#S256); POST /api/lease delivers keys
  // against it and rechecks everything each time.
  const licenseId = randomUUID();
  const viewCode = String(randomInt(1_000_000)).padStart(6, "0");
  const issuedAt = now;
  // A share's own expiry caps the license below the content's notAfter
  // (plan.md §8: "never broader than the original").
  const expiresAt =
    access.via === "share" && access.shareNotAfter
      ? new Date(Math.min(access.shareNotAfter.getTime(), windowEnd.getTime()))
      : windowEnd;
  const rights = {
    canView: policyRow.canView,
    canClipWord: policyRow.canClipWord,
    canClipPpt: policyRow.canClipPpt,
    canClipOutlook: policyRow.canClipOutlook,
    canShare: policyRow.canShare,
    canShareWhole: policyRow.canShareWhole,
  };

  const token = await signLicense({
    licenseId,
    contentId: body.contentId,
    userId: mtls.userId,
    tier: body.tier,
    rights,
    cnf: { "x5t#S256": mtls.fingerprint },
    notBefore: contentRow.notBefore.toISOString(),
    notAfter: windowEnd.toISOString(),
    issuedAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  });

  const firstOpen = await firstOpenNotice(contentRow, mtls.userId);
  await db.transaction(async (tx) => {
    await tx.insert(licenses).values({
      id: licenseId,
      contentId: body.contentId,
      userId: mtls.userId,
      certFingerprint: mtls.fingerprint,
      tier: body.tier,
      rightsSnapshot: rights,
      issuedAt,
      expiresAt,
      signature: token,
      attestedDeviceId: attested?.deviceId ?? null,
      viewCode,
    });
    await appendAudit(
      "license.granted",
      mtls.userId,
      body.contentId,
      {
        licenseId,
        tier: body.tier,
        via: access.via,
        ...(attested
          ? { attestedDeviceId: attested.deviceId, attestation: attested.jti }
          : {}),
      },
      tx,
    );
  });
  firstOpen();

  return { licenseId, license: token, expiresAt, viewCode };
});
