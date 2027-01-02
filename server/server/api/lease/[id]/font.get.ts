// GET /api/lease/:id/font - the per-session glyph-scrambled WOFF2 font
// (plan.md §5) plus the char->codepoint map the client needs to scramble
// decrypted plaintext before inserting it into the DOM. Deterministically
// derived from leaseId, so no server-side cache is needed and repeated
// calls for the same lease return byte-identical output.
import { defineEventHandler, getRouterParam, getQuery } from "h3";
import { requireUser } from "../../../utils/auth";
import { generateSessionFont, isFontFamily } from "../../../utils/glyphfont";
import { assertUuid } from "../../../utils/ids";
import { personMarkFor } from "../../../utils/item-mark-key";
import { requireLiveLease } from "../../../utils/live-lease";

/**
 * @module api/lease/[id]/font.get
 * GET /api/lease/:id/font - the per-lease glyph-scrambled WOFF2 font + char
 * map (utils/glyphfont.ts, deterministic from leaseId), its letters carrying the
 * person's hidden mark (utils/forensic-mark.ts). User cert; lease
 * must be live and the caller's (401 revoked/expired, 403 not yours, 404 unknown).
 *
 * Called by: onMounted in app/pages/viewer/[id].vue.
 * @returns `{ fontWoff2Base64, charMap }`.
 */
export default defineEventHandler(async (event) => {
  const leaseId = assertUuid(getRouterParam(event, "id"), "id");
  const { license } = await requireLiveLease(requireUser(event), leaseId);

  const family = getQuery(event).family; // a document's serif or mono text; the same map for each
  const mark = await personMarkFor(license.contentId, license.userId);
  const { woff2, charMap } = await generateSessionFont(
    leaseId,
    mark,
    isFontFamily(family) ? family : "sans",
  );

  return {
    fontWoff2Base64: woff2.toString("base64"),
    charMap,
  };
});
