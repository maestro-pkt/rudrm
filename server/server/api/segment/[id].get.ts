// GET /api/segment/:id?leaseId=... - serves segment CIPHERTEXT (never
// plaintext, never the key - that was already delivered via /api/lease).
// This is the piece milestone 3 explicitly left out ("there's no route
// that serves the ciphertext blobs themselves"); the viewer needs it to
// actually render anything.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getQuery, getRouterParam, send, setResponseHeader } from "h3";
import { db } from "../../db";
import { leases, licenses, segments, users } from "../../db/schema";
import type { MtlsContext } from "../../middleware/mtls";
import { aesGcmDecrypt, aesGcmEncrypt } from "../../utils/aes-gcm";
import { assertUuid } from "../../utils/ids";
import { unwrapKey } from "../../utils/kms";
import { getObject } from "../../utils/s3";
import { cleanPrintOpen } from "../../utils/print-requests";
import { applyVisibleWatermark } from "../../utils/watermark";

/**
 * @module api/segment/[id].get
 * GET /api/segment/:id?leaseId=...[&clean=1] - serves segment CIPHERTEXT
 * (never plaintext; keys came via /api/lease). User cert; lease must be
 * live, belong to the caller, and cover this segment. Image tiles get a
 * visible per-viewer watermark burned in and are re-encrypted under the
 * same DEK (fresh IV). ?clean=1 (approved clean print, 2-min window) skips it.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({ statusCode: 401, statusMessage: "a user client certificate is required" });
  }

  const segmentId = assertUuid(getRouterParam(event, "id"), "id");
  const leaseId = assertUuid(getQuery(event).leaseId, "leaseId");

  const [leaseRow] = await db.select().from(leases).where(eq(leases.id, leaseId)).limit(1);
  if (!leaseRow) throw createError({ statusCode: 404, statusMessage: "lease not found" });
  if (leaseRow.revokedAt) throw createError({ statusCode: 401, statusMessage: "lease revoked" });

  const now = new Date();
  if (now > leaseRow.expiresAt) {
    throw createError({ statusCode: 401, statusMessage: "lease expired" });
  }

  const leaseSegmentIds = leaseRow.segmentIds as string[];
  if (!leaseSegmentIds.includes(segmentId)) {
    throw createError({ statusCode: 403, statusMessage: "segment not covered by this lease" });
  }

  const [licenseRow] = await db.select().from(licenses).where(eq(licenses.id, leaseRow.licenseId)).limit(1);
  if (!licenseRow || licenseRow.revokedAt) {
    throw createError({ statusCode: 401, statusMessage: "license revoked" });
  }
  // Same channel binding as /api/lease: this lease's key material was
  // encapsulated for a specific cert - don't serve ciphertext to anyone else.
  if (licenseRow.userId !== mtls.userId || licenseRow.certFingerprint !== mtls.fingerprint) {
    throw createError({ statusCode: 403, statusMessage: "lease does not belong to you" });
  }

  const [segRow] = await db.select().from(segments).where(eq(segments.id, segmentId)).limit(1);
  if (!segRow || segRow.contentId !== licenseRow.contentId) {
    throw createError({ statusCode: 404, statusMessage: "segment not found" });
  }

  let blob = await getObject(segRow.objectKey);

  // ?clean=1 skips the burned-in mark, only inside the window after the
  // person spent an approved clean-print request (utils/print-requests.ts).
  const wantClean = getQuery(event).clean === "1";
  if (wantClean && !(await cleanPrintOpen(licenseRow.contentId, mtls.userId))) {
    throw createError({ statusCode: 403, statusMessage: "no approved clean print" });
  }

  if (segRow.kind === "image_tile" && !wantClean) {
    // Per-viewer visible watermark (plan.md §5), burned in at serve time
    // since the label depends on who's viewing and when. Re-encrypted
    // with the SAME DEK the client already has from /api/lease (fresh
    // IV/tag - AES-GCM keys are safe to reuse across independent
    // encryptions, only the (key, IV) pair must be unique), so no new key
    // delivery round-trip is needed for this.
    const [userRow] = await db.select().from(users).where(eq(users.id, mtls.userId)).limit(1);
    const label = `${userRow?.email ?? mtls.userId} · ${now.toISOString()} · lease:${leaseId.slice(0, 8)}`;
    const dek = await unwrapKey(segRow.wrappedDek);
    const plaintext = aesGcmDecrypt(dek, blob);
    const watermarked = await applyVisibleWatermark(
      plaintext,
      label,
      segRow.tileWidth ?? 0,
      segRow.tileHeight ?? 0,
    );
    blob = aesGcmEncrypt(dek, watermarked);
  }

  setResponseHeader(event, "Content-Type", "application/octet-stream");
  setResponseHeader(event, "X-Segment-Kind", segRow.kind);
  setResponseHeader(event, "Cache-Control", "no-store");
  return send(event, blob);
});
