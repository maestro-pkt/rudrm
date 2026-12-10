// POST /api/clip/pending - the add-in's "Pending DRM clips" pane (plan.md
// §6 hand-off, "both tiers"). drm-agent asks, device-signed (purpose
// `clip-pending\n<targetApp>`), for the device owner's unredeemed,
// unexpired grants for one target app. Returns grant metadata only.
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { clipGrants, content } from "../../db/schema";
import { authenticateDevice, type DeviceSignedFields } from "../../utils/device-auth";

interface PendingRequest extends DeviceSignedFields {
  targetApp: "word" | "ppt";
}

export default defineEventHandler(async (event) => {
  const body = await readBody<PendingRequest>(event);
  if (body?.targetApp !== "word" && body?.targetApp !== "ppt") {
    throw createError({ statusCode: 400, statusMessage: "targetApp must be 'word' or 'ppt'" });
  }
  const { device } = await authenticateDevice(body, `clip-pending\n${body.targetApp}`);

  const rows = await db
    .select({
      grantId: clipGrants.id,
      contentId: clipGrants.contentId,
      title: content.title,
      tier: clipGrants.tier,
      rangeKind: clipGrants.rangeKind,
      rangeStart: clipGrants.rangeStart,
      rangeEnd: clipGrants.rangeEnd,
      createdAt: clipGrants.createdAt,
      expiresAt: clipGrants.expiresAt,
    })
    .from(clipGrants)
    .innerJoin(content, eq(content.id, clipGrants.contentId))
    .where(
      and(
        eq(clipGrants.userId, device.userId),
        eq(clipGrants.targetApp, body.targetApp),
        isNull(clipGrants.redeemedAt),
        gt(clipGrants.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(clipGrants.createdAt));

  return { grants: rows };
});
