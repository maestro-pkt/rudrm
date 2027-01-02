// POST /api/print-requests/:id/decide {decision: "approve" | "decline"} - the
// item's creator answers. Not the creator: 404, so ids confirm nothing. The
// requester is told over /api/events. An approval is spent by one print
// (use.post.ts).
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../db";
import { content, printRequests } from "../../../db/schema";
import { appendAudit } from "../../../utils/audit";
import { requireUser } from "../../../utils/auth";
import { publish } from "../../../utils/events";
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
 * @module api/print-requests/[id]/decide.post
 * POST /api/print-requests/:id/decide {decision: approve|decline} - the
 * item's creator answers (user cert; non-creator 404). Requester told over
 * SSE. An approval is spent by exactly one print (POST .../use). Audited.
 *
 * Called by: decide() in app/pages/requests.vue.
 * @returns `{ requestId, status }`.
 * @throws 401 without a user certificate, 400 bad decision, 403 item not active, 404 (see above),
 *   409 answered already.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body = await readBody<{ decision?: string }>(event);
  if (body?.decision !== "approve" && body?.decision !== "decline")
    fail(400, "decision must be approve or decline");

  const [req] = await db
    .select()
    .from(printRequests)
    .where(eq(printRequests.id, id))
    .limit(1);
  if (!req) fail(404, "request not found");
  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, req.contentId))
    .limit(1);
  if (!item || item.createdBy !== caller.userId) fail(404, "request not found");
  if (req.status !== "pending") fail(409, "this request was answered already");
  if (body.decision === "approve" && item.status !== "active")
    fail(403, "content is not active");

  const status = body.decision === "approve" ? "approved" : "declined";
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(printRequests)
      .set({ status, decidedBy: caller.userId, decidedAt: new Date() })
      .where(and(eq(printRequests.id, id), eq(printRequests.status, "pending")))
      .returning({ id: printRequests.id });
    if (!updated) fail(409, "this request was answered meanwhile");
    await appendAudit(
      `print.${status}`,
      caller.userId,
      item.id,
      {
        requestId: id,
        requestedBy: req.requestedBy,
        clean: req.clean,
        waitedSeconds: Math.round(
          (Date.now() - req.createdAt.getTime()) / 1000,
        ),
      },
      tx,
    );
  });

  publish(req.requestedBy, {
    type: "print-decided",
    requestId: id,
    contentId: item.id,
    status,
    clean: req.clean,
  });
  return { requestId: id, status };
});
