// POST /api/clip/lease - leases keys for a redeemed clip to the rudrm-agent
// that redeemed it. Same checks as a browser lease (utils/lease-core.ts),
// plus: the caller presents the person's cert and a device signature
// (utils/clip-caller.ts; the purpose binds the license, KEM key, segment
// list and previous lease - see clipLeasePurpose), the license must be bound
// to that cert and redeemed by that device, and the segments can't go
// outside the clipped range or include images.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { clipGrants } from "../../db/schema";
import { authenticateClipCaller } from "../../utils/clip-caller";
import { leaseRequestDigest, type DeviceSignedFields } from "../../utils/device-auth";
import { issueLease, validateLeaseFields, type LeaseRequestFields } from "../../utils/lease-core";

type ClipLeaseRequest = DeviceSignedFields & LeaseRequestFields;

// rudrm-agent's device_api.rs builds the identical string - change both together.
const clipLeasePurpose = (body: LeaseRequestFields) => `clip-lease\n${body.licenseId}\n${leaseRequestDigest(body)}`;

/**
 * @module api/clip/lease.post
 * POST /api/clip/lease - leases DEKs for a redeemed clip to the rudrm-agent
 * that redeemed it. Two identities (utils/clip-caller.ts: person cert +
 * device signature binding license/KEM/segments/previous lease), the same
 * checks as a browser lease (utils/lease-core.ts), plus the license must be
 * device-bound by that device and segments stay inside the clipped range.
 * Returns the grant's trim offsets on every lease (from the grant row).
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<ClipLeaseRequest>(event);
  validateLeaseFields(body);
  const { user, device } = await authenticateClipCaller(event, body, clipLeasePurpose(body));

  const [grant] = await db.select().from(clipGrants).where(eq(clipGrants.licenseId, body.licenseId)).limit(1);
  if (!grant) throw createError({ statusCode: 404, statusMessage: "no clip is associated with this license" });
  if (grant.redeemedByDeviceId !== device.id) {
    throw createError({ statusCode: 403, statusMessage: "clip was redeemed by a different device" });
  }

  const lease = await issueLease(
    { userId: user.userId, fingerprint: user.fingerprint, channel: "agent" },
    body,
    {
      ...(grant.rangeKind === "range" ? { segmentIndexRange: { startIndex: grant.rangeStart!, endIndex: grant.rangeEnd! } } : {}),
    },
  );
  // A snippet clip: rudrm-agent trims the decrypted text to this before it
  // hands anything to Office. It comes from the grant row on every lease, so
  // an edited package in the document can't widen it.
  const trim =
    grant.rangeKind === "range" && grant.rangeStartOffset !== null && grant.rangeEndOffset !== null
      ? { startIndex: grant.rangeStart!, startOffset: grant.rangeStartOffset, endIndex: grant.rangeEnd!, endOffset: grant.rangeEndOffset }
      : null;
  return { ...lease, trim };
});
