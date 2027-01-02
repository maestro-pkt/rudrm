// POST /api/print-requests/:id/use - the requester spends their approval by
// printing. Atomic, so one approval gives one print. They must still have
// access to the item. A clean print may then fetch un-watermarked tiles for a
// short while (utils/print-requests.ts). Not theirs: 404.
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import { content, printRequests } from "../../../db/schema";
import { getEffectiveAccess } from "../../../utils/access";
import { appendAudit } from "../../../utils/audit";
import { requireUser } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";

/**
 * Refuses the request.
 * Called by: the handler below.
 * @param statusCode - HTTP status.
 * @param statusMessage - the reason, shown to the person.
 */
function fail(statusCode: number, statusMessage: string): never {
  throw createError({ statusCode, statusMessage });
}

/**
 * @module api/print-requests/[id]/use.post
 * POST /api/print-requests/:id/use - the requester spends their approval by
 * printing: atomic approved->used, item access re-checked. User cert; not
 * theirs/unknown 404. A used clean approval opens ?clean=1 tiles for 2 min
 * (utils/print-requests.ts). Audited.
 *
 * Called by: printNow() in app/pages/viewer/[id].vue, just before it prints.
 * @returns `{ requestId, clean }`.
 * @throws 401 without a user certificate, 403 item or access gone, 404 (see above), 409 not
 *   approved or already used.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const [req] = await db
    .select()
    .from(printRequests)
    .where(eq(printRequests.id, id))
    .limit(1);
  if (!req || req.requestedBy !== caller.userId) fail(404, "request not found");
  if (req.status !== "approved")
    fail(
      409,
      req.status === "used"
        ? "this approval was already used"
        : "this request isn't approved",
    );

  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, req.contentId))
    .limit(1);
  const now = new Date();
  if (
    !item ||
    item.status !== "active" ||
    now < item.notBefore ||
    now > item.notAfter
  )
    fail(403, "content is not available");
  if (!(await getEffectiveAccess(item, caller.userId)))
    fail(403, "no access to this content");

  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(printRequests)
      .set({ status: "used", usedAt: now })
      .where(
        and(eq(printRequests.id, id), eq(printRequests.status, "approved")),
      )
      .returning({ id: printRequests.id });
    if (!updated) fail(409, "this approval was already used");
    await appendAudit(
      "print.used",
      caller.userId,
      item.id,
      { requestId: id, clean: req.clean },
      tx,
    );
  });
  return { requestId: id, clean: req.clean };
});
