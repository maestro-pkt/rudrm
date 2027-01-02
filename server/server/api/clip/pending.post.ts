// POST /api/clip/pending - the add-in's "Authorized clips" pane (plan.md
// §6 hand-off, "both tiers"). rudrm-agent asks, with the person's client cert
// and a device signature (purpose `clip-pending\n<targetApp>`, see
// utils/clip-caller.ts), for that person's unredeemed, unexpired grants for
// one target app. Returns grant metadata only.
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { clipGrants, content } from "../../db/schema";
import { authenticateClipCaller } from "../../utils/clip-caller";
import type { DeviceSignedFields } from "../../utils/device-auth";

/** The body: the Office app asking, plus the device's signature. */
interface PendingRequest extends DeviceSignedFields {
  targetApp: "word" | "ppt";
}

/**
 * @module api/clip/pending.post
 * POST /api/clip/pending {targetApp} - rudrm-agent lists the cert holder's
 * unredeemed, unexpired clip grants for Word or PowerPoint (person cert +
 * device signature, purpose clip-pending). Returns grant metadata only
 * (never plaintext or keys). 400 for a bad targetApp.
 *
 * Called by: pending() in agent/src/clip.rs, for the add-in's pane.
 * @returns `{ grants }`, newest first; `snippet` marks a grant that starts or ends inside a segment.
 * @throws 400 above, or authenticateClipCaller()'s 401s.
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<PendingRequest>(event);
  if (body?.targetApp !== "word" && body?.targetApp !== "ppt") {
    throw createError({
      statusCode: 400,
      statusMessage: "targetApp must be 'word' or 'ppt'",
    });
  }
  const { user } = await authenticateClipCaller(
    event,
    body,
    `clip-pending\n${body.targetApp}`,
  );

  const rows = await db
    .select({
      grantId: clipGrants.id,
      contentId: clipGrants.contentId,
      title: content.title,
      tier: clipGrants.tier,
      rangeKind: clipGrants.rangeKind,
      rangeStart: clipGrants.rangeStart,
      rangeEnd: clipGrants.rangeEnd,
      snippet: sql<boolean>`${clipGrants.rangeStartOffset} is not null`,
      createdAt: clipGrants.createdAt,
      expiresAt: clipGrants.expiresAt,
    })
    .from(clipGrants)
    .innerJoin(
      content,
      and(
        eq(content.id, clipGrants.contentId),
        eq(content.version, clipGrants.contentVersion),
      ),
    )
    .where(
      and(
        eq(clipGrants.userId, user.userId),
        eq(clipGrants.targetApp, body.targetApp),
        isNull(clipGrants.redeemedAt),
        gt(clipGrants.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(clipGrants.createdAt));

  return { grants: rows };
});
