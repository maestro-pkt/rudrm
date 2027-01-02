// POST /api/clip/lease - leases keys for a redeemed clip to the rudrm-agent
// that redeemed it. Same checks as a browser lease (utils/lease-core.ts),
// plus: the caller presents the person's cert and a device signature
// (utils/clip-caller.ts; the purpose binds the license, KEM key, segment
// list and previous lease - see clipLeasePurpose), the license must be bound
// to that cert and redeemed by that device, and the segments can't go
// outside the clipped range.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { clipGrants, content, users } from "../../db/schema";
import { authenticateClipCaller } from "../../utils/clip-caller";
import {
  leaseRequestDigest,
  type DeviceSignedFields,
} from "../../utils/device-auth";
import {
  issueLease,
  validateLeaseFields,
  type LeaseRequestFields,
} from "../../utils/lease-core";

/** The body: a browser lease's fields plus the device's signature over them. */
type ClipLeaseRequest = DeviceSignedFields & LeaseRequestFields;

/**
 * The string the device signs for this request (after the nonce). rudrm-agent's lease_purpose()
 * (agent/src/lease_crypto.rs) builds the identical one - change both together.
 * Called by: the handler below.
 * @param body - the request, already through validateLeaseFields().
 */
const clipLeasePurpose = (body: LeaseRequestFields) =>
  `clip-lease\n${body.licenseId}\n${leaseRequestDigest(body)}`;

/**
 * @module api/clip/lease.post
 * POST /api/clip/lease - leases DEKs for a redeemed clip to the rudrm-agent
 * that redeemed it. Two identities (utils/clip-caller.ts: person cert +
 * device signature binding license/KEM/segments/previous lease), the same
 * checks as a browser lease (utils/lease-core.ts), plus the license must be
 * device-bound by that device and segments stay inside the clipped range.
 * Returns the grant's trim offsets on every lease (from the grant row), and the caller's user
 * number, which rudrm-agent writes into the clipped text.
 *
 * Called by: open() in agent/src/clip.rs, each time a clip is shown or renewed.
 * @returns issueLease()'s answer plus `trim`: the snippet's text offsets, or null for whole segments, and
 *   `userNumber`: the authenticated caller's 7-digit number.
 * @throws 404 no clip for this license, 403 redeemed by another device; the rest from
 *   authenticateClipCaller() and issueLease().
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<ClipLeaseRequest>(event);
  validateLeaseFields(body);
  const { user, device } = await authenticateClipCaller(
    event,
    body,
    clipLeasePurpose(body),
  );

  const [grant] = await db
    .select()
    .from(clipGrants)
    .where(eq(clipGrants.licenseId, body.licenseId))
    .limit(1);
  if (!grant)
    throw createError({
      statusCode: 404,
      statusMessage: "no clip is associated with this license",
    });
  if (grant.redeemedByDeviceId !== device.id) {
    throw createError({
      statusCode: 403,
      statusMessage: "clip was redeemed by a different device",
    });
  }

  const [item] = await db
    .select({ version: content.version })
    .from(content)
    .where(eq(content.id, grant.contentId))
    .limit(1);
  if (item?.version !== grant.contentVersion) {
    throw createError({
      statusCode: 403,
      statusMessage:
        "the item has a newer version; copy it again from the viewer",
    });
  }

  const lease = await issueLease(
    { userId: user.userId, fingerprint: user.fingerprint, channel: "agent" },
    body,
    grant.rangeKind === "range"
      ? {
          segmentIndexRange: {
            startIndex: grant.rangeStart!,
            endIndex: grant.rangeEnd!,
          },
        }
      : {},
  );
  // A snippet clip: rudrm-agent trims the decrypted text to this before it
  // hands anything to Office. It comes from the grant row on every lease, so
  // an edited package in the document can't widen it.
  const trim =
    grant.rangeKind === "range" &&
    grant.rangeStartOffset !== null &&
    grant.rangeEndOffset !== null
      ? {
          startIndex: grant.rangeStart!,
          startOffset: grant.rangeStartOffset,
          endIndex: grant.rangeEnd!,
          endOffset: grant.rangeEndOffset,
        }
      : null;
  // The viewer's number, never anything from the body: it names who is looking.
  const [viewer] = await db
    .select({ userNumber: users.userNumber })
    .from(users)
    .where(eq(users.id, user.userId))
    .limit(1);
  return { ...lease, trim, userNumber: viewer?.userNumber };
});
