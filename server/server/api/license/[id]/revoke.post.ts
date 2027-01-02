// POST /api/license/:id/revoke - plan.md §3 step 4: "Revocation is
// immediate: the server stops renewing leases, and an SSE channel
// /api/events pushes a revoke so clients wipe right away." Marks the
// license revoked (so the next /api/lease call 401s) and pushes to
// /api/events at once - both in utils/revoke.ts.
// Allowed: the content's creator, or an admin (milestone 8).
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import { content, licenses } from "../../../db/schema";
import { isAdmin, requireUser } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { revokeLicense } from "../../../utils/revoke";

/**
 * @module api/license/[id]/revoke.post
 * POST /api/license/:id/revoke - immediate revocation: next lease 401s and
 * open clients wipe via the SSE push (utils/revoke.ts revokeLicense).
 * Allowed: the content's creator or an admin (403 otherwise, 404 unknown).
 *
 * Called by: revokeLicense() in app/pages/content/[id].vue.
 * @returns `{ licenseId, revoked: true }`, also when it was revoked already.
 * @throws 401 without a user certificate, 403, 404 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);

  const id = assertUuid(getRouterParam(event, "id"), "id");

  const [licenseRow] = await db
    .select()
    .from(licenses)
    .where(eq(licenses.id, id))
    .limit(1);
  if (!licenseRow)
    throw createError({ statusCode: 404, statusMessage: "not found" });

  const [contentRow] = await db
    .select()
    .from(content)
    .where(eq(content.id, licenseRow.contentId))
    .limit(1);
  if (!contentRow)
    throw createError({ statusCode: 404, statusMessage: "content not found" });

  const admin =
    contentRow.createdBy !== caller.userId && (await isAdmin(caller.userId));
  if (contentRow.createdBy !== caller.userId && !admin) {
    throw createError({
      statusCode: 403,
      statusMessage:
        "only the content creator or an admin can revoke this license",
    });
  }

  await revokeLicense(
    licenseRow,
    caller.userId,
    admin ? "revoked by admin" : "revoked by creator",
  );
  return { licenseId: id, revoked: true };
});
