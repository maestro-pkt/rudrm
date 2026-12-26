// GET /api/segment/:id?leaseId=... - serves segment CIPHERTEXT (never
// plaintext, never the key - that was already delivered via /api/lease).
// This is the piece milestone 3 explicitly left out ("there's no route
// that serves the ciphertext blobs themselves"); the viewer needs it to
// actually render anything.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getQuery, getRouterParam, send, setResponseHeader } from "h3";
import { db } from "../../db";
import { segments, users } from "../../db/schema";
import { aesGcmDecrypt, aesGcmEncrypt } from "../../utils/aes-gcm";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";
import { unwrapKey } from "../../utils/kms";
import { requireLiveLease } from "../../utils/live-lease";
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
 *
 * Called by: renderAll() in app/pages/viewer/[id].vue.
 * @returns raw bytes (iv || tag || ciphertext), with X-Segment-Kind.
 * @throws 401/403/404 from requireLiveLease(), 403 segment not in the lease or no clean print open,
 *   404 unknown segment.
 */
export default defineEventHandler(async (event) => {
  const mtls = requireUser(event);
  const segmentId = assertUuid(getRouterParam(event, "id"), "id");
  const leaseId = assertUuid(getQuery(event).leaseId, "leaseId");

  const { license: licenseRow, segmentIds } = await requireLiveLease(mtls, leaseId);
  if (!segmentIds.includes(segmentId)) {
    throw createError({ statusCode: 403, statusMessage: "segment not covered by this lease" });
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
    const label = `${userRow?.email ?? mtls.userId} · ${new Date().toISOString()} · lease:${leaseId.slice(0, 8)}`;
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
