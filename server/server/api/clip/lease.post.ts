// POST /api/clip/lease - leases keys for a redeemed clip to the drm-agent
// that redeemed it. Same checks as a browser lease (utils/lease-core.ts),
// plus: the caller is device-authenticated (purpose binds the license,
// KEM key, segment list and previous lease - see clipLeasePurpose), the
// license must be bound to that device's cert, and the segments can't go
// outside the clipped range.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { clipGrants } from "../../db/schema";
import { authenticateDevice, purposeDigest, type DeviceSignedFields } from "../../utils/device-auth";
import { issueLease, validateLeaseFields, type LeaseRequestFields } from "../../utils/lease-core";

type ClipLeaseRequest = DeviceSignedFields & LeaseRequestFields;

// `clip-lease\n<licenseId>\n<digest>`, digest = base64url(SHA-256(
// kemPub + "\n" + segmentIds.join(",") + "\n" + (previousLeaseId ?? ""))).
// drm-agent's lease.rs builds the identical string - change both together.
function clipLeasePurpose(body: LeaseRequestFields): string {
  const digest = purposeDigest(
    `${body.clientKemPub.pub}\n${body.segmentIds.join(",")}\n${body.previousLeaseId ?? ""}`,
  );
  return `clip-lease\n${body.licenseId}\n${digest}`;
}

export default defineEventHandler(async (event) => {
  const body = await readBody<ClipLeaseRequest>(event);
  validateLeaseFields(body);
  const { device, fingerprint } = await authenticateDevice(body, clipLeasePurpose(body));

  const [grant] = await db.select().from(clipGrants).where(eq(clipGrants.licenseId, body.licenseId)).limit(1);
  if (!grant) throw createError({ statusCode: 404, statusMessage: "no clip is associated with this license" });
  if (grant.redeemedByDeviceId !== device.id) {
    throw createError({ statusCode: 403, statusMessage: "clip was redeemed by a different device" });
  }

  return issueLease(
    { userId: device.userId, fingerprint, channel: "agent" },
    body,
    grant.rangeKind === "range" ? { segmentIndexRange: { startIndex: grant.rangeStart!, endIndex: grant.rangeEnd! } } : {},
  );
});
