// GET /api/lease/:id/font - the per-session glyph-scrambled WOFF2 font
// (plan.md §5) plus the char->codepoint map the client needs to scramble
// decrypted plaintext before inserting it into the DOM. Deterministically
// derived from leaseId, so no server-side cache is needed and repeated
// calls for the same lease return byte-identical output.
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import { leases, licenses } from "../../../db/schema";
import type { MtlsContext } from "../../../middleware/mtls";
import { generateSessionFont } from "../../../utils/glyphfont";
import { assertUuid } from "../../../utils/ids";

/**
 * @module api/lease/[id]/font.get
 * GET /api/lease/:id/font - the per-lease glyph-scrambled WOFF2 font + char
 * map (utils/glyphfont.ts, deterministic from leaseId). User cert; lease
 * must be live and the caller's (401 revoked/expired, 403 not yours, 404 unknown).
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({ statusCode: 401, statusMessage: "a user client certificate is required" });
  }

  const leaseId = assertUuid(getRouterParam(event, "id"), "id");

  const [leaseRow] = await db.select().from(leases).where(eq(leases.id, leaseId)).limit(1);
  if (!leaseRow) throw createError({ statusCode: 404, statusMessage: "lease not found" });
  if (leaseRow.revokedAt) throw createError({ statusCode: 401, statusMessage: "lease revoked" });
  if (new Date() > leaseRow.expiresAt) {
    throw createError({ statusCode: 401, statusMessage: "lease expired" });
  }

  const [licenseRow] = await db.select().from(licenses).where(eq(licenses.id, leaseRow.licenseId)).limit(1);
  if (!licenseRow || licenseRow.userId !== mtls.userId || licenseRow.certFingerprint !== mtls.fingerprint) {
    throw createError({ statusCode: 403, statusMessage: "lease does not belong to you" });
  }

  const { woff2, charMap } = await generateSessionFont(leaseId);

  return {
    fontWoff2Base64: woff2.toString("base64"),
    charMap,
  };
});
