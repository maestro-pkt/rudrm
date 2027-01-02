// POST /api/extension-requests - someone whose access timed out asks the
// item's creator for more time (2026-12-12). Two kinds, matching the two
// lists in Shared with me:
//   {contentId}            "recipient": an item addressed to you whose window closed
//   {contentId, shareId}   "share": a share to you that expired
// Only access that ended by time can be extended: a revoked share, a removed
// recipient or a revoked/draft item can't, and neither can access that is
// still live. One open request per person and item. The creator is told over
// /api/events; nothing is granted until they approve (see [id]/decide.post.ts).
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import {
  content,
  contentRecipients,
  extensionRequests,
  shares,
} from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { publish } from "../../utils/events";
import { getEffectiveAccess } from "../../utils/access";
import { accessWindowEnd } from "../../utils/extensions";
import { assertUuid } from "../../utils/ids";

/** Longest message to the creator, in characters. */
const MAX_MESSAGE = 500;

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
 * @module api/extension-requests/index.post
 * POST /api/extension-requests {contentId, shareId?} - ask the creator for
 * more time after access timed out (addressed window closed, or a share
 * expired). User cert. Only time-ended access qualifies; one open request
 * per person/item (unique index catches races). Creator told over SSE;
 * nothing granted until decided. Audited.
 *
 * Called by: sendAsk() in app/pages/inbox.vue.
 * @returns `{ requestId, kind, status, createdAt }`.
 * @throws 401 without a user certificate; 400 bad body or own item; 403 not addressed, share
 *   revoked or item not active;
 *   404 unknown item or share; 409 access not timed out, or already asked.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const body = await readBody<{
    contentId?: string;
    shareId?: string;
    message?: string;
  }>(event);
  if (!body?.contentId) fail(400, "contentId is required");
  assertUuid(body.contentId, "contentId");
  if (body.shareId !== undefined && body.shareId !== null)
    assertUuid(body.shareId, "shareId");
  if (
    body.message !== undefined &&
    body.message !== null &&
    typeof body.message !== "string"
  )
    fail(400, "message must be text");
  const message = body.message?.trim() || null;
  if (message && message.length > MAX_MESSAGE)
    fail(400, `message must be at most ${MAX_MESSAGE} characters`);

  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, body.contentId))
    .limit(1);
  if (!item) fail(404, "content not found");
  if (item.status !== "active") fail(403, "content is not active");
  if (item.createdBy === caller.userId)
    fail(400, "you made this item; change its window instead");

  const now = new Date();
  let kind: "recipient" | "share";
  if (body.shareId) {
    kind = "share";
    const [share] = await db
      .select()
      .from(shares)
      .where(eq(shares.id, body.shareId))
      .limit(1);
    if (
      !share ||
      share.sharedTo !== caller.userId ||
      share.contentId !== item.id
    )
      fail(404, "share not found");
    if (share.revokedAt) fail(403, "this share was revoked, not timed out");
    if (now <= share.notAfter) fail(409, "this share hasn't timed out");
    // Someone addressed on the item uses their addressed access, never the
    // share (access.ts checks recipient first), so extending the share would
    // do nothing for them - and the owner would think it did. They ask for
    // their own access instead (security review, 2026-12-12).
    const [addressed] = await db
      .select({ id: contentRecipients.id })
      .from(contentRecipients)
      .where(
        and(
          eq(contentRecipients.contentId, item.id),
          eq(contentRecipients.userId, caller.userId),
        ),
      )
      .limit(1);
    if (addressed)
      fail(
        409,
        "this item is addressed to you; ask for an extension of your own access instead",
      );
  } else {
    kind = "recipient";
    const [addressed] = await db
      .select({ id: contentRecipients.id })
      .from(contentRecipients)
      .where(
        and(
          eq(contentRecipients.contentId, item.id),
          eq(contentRecipients.userId, caller.userId),
        ),
      )
      .limit(1);
    if (!addressed) fail(403, "this item isn't addressed to you");
    if (now < item.notBefore) fail(409, "this item's window hasn't opened yet");
    const access = await getEffectiveAccess(item, caller.userId);
    if (now <= (await accessWindowEnd(item, caller.userId, access)))
      fail(409, "your access hasn't timed out");
  }

  const row = await db
    .transaction(async (tx) => {
      const [pending] = await tx
        .select({ id: extensionRequests.id })
        .from(extensionRequests)
        .where(
          and(
            eq(extensionRequests.contentId, item.id),
            eq(extensionRequests.requestedBy, caller.userId),
            eq(extensionRequests.status, "pending"),
          ),
        )
        .limit(1);
      if (pending)
        fail(409, "you already asked; the owner hasn't answered yet");
      const [inserted] = await tx
        .insert(extensionRequests)
        .values({
          contentId: item.id,
          requestedBy: caller.userId,
          kind,
          shareId: body.shareId ?? null,
          message,
        })
        .returning();
      await appendAudit(
        "extension.requested",
        caller.userId,
        item.id,
        {
          requestId: inserted.id,
          kind,
          shareId: body.shareId ?? null,
        },
        tx,
      );
      return inserted;
    })
    .catch((e: any) => {
      // Two requests at once: the partial unique index catches the second.
      if (e?.cause?.code === "23505" || e?.code === "23505")
        fail(409, "you already asked; the owner hasn't answered yet");
      throw e;
    });

  publish(item.createdBy, {
    type: "extension-request",
    requestId: row.id,
    contentId: item.id,
  });
  return {
    requestId: row.id,
    kind,
    status: row.status,
    createdAt: row.createdAt,
  };
});
