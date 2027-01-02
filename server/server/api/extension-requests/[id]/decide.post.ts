// POST /api/extension-requests/:id/decide - the item's creator answers an
// extension request (2026-12-12). Body:
//   {decision: "approve", until: ISO}   give the requester access until `until`
//   {decision: "decline"}
//   {decision: "end"}                   take an approval back now
// Only the item's creator decides (read from content.createdBy now, not
// stored on the request). Approving moves only the requester's end
// (utils/extensions.ts accessWindowEnd); for a share it moves only that
// share's notAfter, which may then run past the item's window. The share
// keeps its tier and range. Ending closes it again now (the share had already
// timed out when it was asked for) and revokes the requester's live licenses
// on the item if they no longer have access, with the usual SSE push.
import { and, eq, gt, isNull } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../db";
import {
  content,
  contentRecipients,
  extensionRequests,
  licenses,
  shares,
} from "../../../db/schema";
import { getEffectiveAccess } from "../../../utils/access";
import { appendAudit } from "../../../utils/audit";
import { requireUser } from "../../../utils/auth";
import { publish } from "../../../utils/events";
import { accessWindowEnd } from "../../../utils/extensions";
import { assertUuid } from "../../../utils/ids";
import { revokeLicense } from "../../../utils/revoke";

/** An approval must end at least this far ahead (one minute)... */
const MIN_MS = 60_000;
/** ...and at most this far (a year). */
const MAX_MS = 365 * 24 * 3600_000;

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
 * @module api/extension-requests/[id]/decide.post
 * POST /api/extension-requests/:id/decide {decision: approve|decline|end,
 * until?} - the item's creator answers (user cert; non-creator 404 so ids
 * confirm nothing). Approve moves only that path's end (recipient extension
 * or that share's notAfter); "end" closes it now and revokes live licenses
 * if access is over. Requester told over SSE. Audited.
 *
 * Called by: decide() in app/pages/requests.vue.
 * @returns `{ requestId, status, extendedUntil, revokedLicenses }`.
 * @throws 401 without a user certificate; 400 bad decision or date; 403 item not active; 404
 *   unknown or not theirs;
 *   409 answered already, or the access it extends is gone.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body = await readBody<{ decision?: string; until?: string }>(event);
  const decision = body?.decision;
  if (decision !== "approve" && decision !== "decline" && decision !== "end") {
    fail(400, "decision must be 'approve', 'decline' or 'end'");
  }

  const [req] = await db
    .select()
    .from(extensionRequests)
    .where(eq(extensionRequests.id, id))
    .limit(1);
  if (!req) fail(404, "request not found");
  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, req.contentId))
    .limit(1);
  // Not the owner: 404, so request ids don't confirm anything to anyone else.
  if (!item || item.createdBy !== caller.userId) fail(404, "request not found");

  const now = new Date();
  const expected = decision === "end" ? "approved" : "pending";
  if (req.status !== expected) fail(409, `this request is ${req.status}`);

  let until: Date | null = null;
  if (decision === "approve") {
    if (item.status !== "active") fail(403, "content is not active");
    if (typeof body.until !== "string")
      fail(400, "until is required to approve");
    until = new Date(body.until);
    if (Number.isNaN(until.getTime())) fail(400, "until must be a date");
    if (until.getTime() < now.getTime() + MIN_MS)
      fail(400, "until must be at least a minute from now");
    if (until.getTime() > now.getTime() + MAX_MS)
      fail(400, "until must be within a year");
    if (req.kind === "share") {
      const [share] = await db
        .select()
        .from(shares)
        .where(eq(shares.id, req.shareId!))
        .limit(1);
      if (!share || share.revokedAt)
        fail(409, "the share has been revoked since it was asked for");
    } else {
      const [addressed] = await db
        .select({ id: contentRecipients.id })
        .from(contentRecipients)
        .where(
          and(
            eq(contentRecipients.contentId, item.id),
            eq(contentRecipients.userId, req.requestedBy),
          ),
        )
        .limit(1);
      if (!addressed)
        fail(409, "this person is no longer addressed on the item");
    }
  }

  const status =
    decision === "approve"
      ? "approved"
      : decision === "decline"
        ? "declined"
        : "ended";
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(extensionRequests)
      .set({
        status,
        decidedBy: caller.userId,
        decidedAt: now,
        ...(decision === "approve" ? { extendedUntil: until } : {}),
      })
      .where(
        and(
          eq(extensionRequests.id, id),
          eq(extensionRequests.status, expected),
        ),
      )
      .returning({ id: extensionRequests.id });
    if (!updated) fail(409, "this request was answered meanwhile");

    if (req.kind === "share" && req.shareId) {
      if (decision === "approve") {
        await tx
          .update(shares)
          .set({ notAfter: until! })
          .where(eq(shares.id, req.shareId));
      } else if (decision === "end") {
        // Back to timed out, now. Not the item's end: a share can only be
        // extended after it expired, so its own end was already past -
        // restoring the item's end would have given it more time than it
        // ever had (security review, 2026-12-12).
        await tx
          .update(shares)
          .set({ notAfter: now })
          .where(and(eq(shares.id, req.shareId), gt(shares.notAfter, now)));
      }
    }
    await appendAudit(
      `extension.${status}`,
      caller.userId,
      item.id,
      {
        requestId: id,
        requestedBy: req.requestedBy,
        kind: req.kind,
        shareId: req.shareId,
        ...(until ? { until: until.toISOString() } : {}),
        // "end" takes back an approval: it answers no request.
        ...(decision === "end"
          ? {}
          : {
              waitedSeconds: Math.round(
                (now.getTime() - req.createdAt.getTime()) / 1000,
              ),
            }),
      },
      tx,
    );
  });

  let revokedLicenses: string[] = [];
  if (decision === "end") {
    const access = await getEffectiveAccess(item, req.requestedBy);
    const stillOpen =
      access &&
      new Date() <= (await accessWindowEnd(item, req.requestedBy, access));
    if (!stillOpen) {
      const live = await db
        .select()
        .from(licenses)
        .where(
          and(
            eq(licenses.contentId, item.id),
            eq(licenses.userId, req.requestedBy),
            isNull(licenses.revokedAt),
            gt(licenses.expiresAt, new Date()),
          ),
        );
      for (const l of live)
        if (await revokeLicense(l, caller.userId, "extension ended"))
          revokedLicenses.push(l.id);
    }
  }

  publish(req.requestedBy, {
    type: "extension-decided",
    requestId: id,
    contentId: item.id,
    status,
  });
  return { requestId: id, status, extendedUntil: until, revokedLicenses };
});
