// POST /api/print-requests {contentId, justification, clean?} - a viewer asks
// the item's creator for one print (clean: without visible watermarks). Needs access
// to the item and a tier of theirs whose rules say canRequestPrint. One open
// request per person, item and kind. The creator is told over /api/events.
import { and, eq, inArray } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { content, policies, printRequests } from "../../db/schema";
import { getEffectiveAccess } from "../../utils/access";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { publish } from "../../utils/events";
import { assertUuid } from "../../utils/ids";
import { MAX_JUSTIFICATION } from "../../utils/print-requests";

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
 * @module api/print-requests/index.post
 * POST /api/print-requests {contentId, justification, clean?} - ask the
 * creator for one print (clean = without visible watermarks). User cert; needs item
 * access and a tier with canRequestPrint; one open request per
 * person/item/kind. Creator told over SSE. Audited.
 *
 * Called by: sendPrintAsk() in app/pages/viewer/[id].vue.
 * @returns `{ requestId, clean, status, createdAt }`.
 * @throws 401 without a user certificate; 400 bad body or own item; 403 no access, outside the
 *   window or not allowed by
 *   the rules; 404 unknown item; 409 already asked.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const body = await readBody<{
    contentId?: string;
    justification?: string;
    clean?: boolean;
  }>(event);
  if (!body?.contentId) fail(400, "contentId is required");
  assertUuid(body.contentId, "contentId");
  if (typeof body.justification !== "string" || !body.justification.trim())
    fail(400, "a justification is required");
  const justification = body.justification.trim();
  if (justification.length > MAX_JUSTIFICATION)
    fail(400, `justification must be at most ${MAX_JUSTIFICATION} characters`);
  if (body.clean !== undefined && typeof body.clean !== "boolean")
    fail(400, "clean must be true or false");
  const clean = body.clean === true;

  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, body.contentId))
    .limit(1);
  if (!item) fail(404, "content not found");
  if (item.status !== "active") fail(403, "content is not active");
  if (item.createdBy === caller.userId)
    fail(400, "you made this item; printing it is up to you");
  const now = new Date();
  if (now < item.notBefore || now > item.notAfter)
    fail(403, "content is outside its access window");

  const access = await getEffectiveAccess(item, caller.userId);
  if (!access) fail(403, "no access to this content");
  const rules = await db
    .select({ canRequestPrint: policies.canRequestPrint })
    .from(policies)
    .where(
      and(
        eq(policies.contentId, item.id),
        inArray(policies.tier, access.allowedTiers),
      ),
    );
  if (!rules.some((r) => r.canRequestPrint))
    fail(403, "printing can't be requested for this item");

  const row = await db
    .transaction(async (tx) => {
      const [inserted] = await tx
        .insert(printRequests)
        .values({
          contentId: item.id,
          requestedBy: caller.userId,
          clean,
          justification,
        })
        .returning();
      await appendAudit(
        "print.requested",
        caller.userId,
        item.id,
        { requestId: inserted.id, clean },
        tx,
      );
      return inserted;
    })
    .catch((e: any) => {
      // The partial unique index (one pending request per person, item and kind) is the check.
      if (e?.cause?.code === "23505" || e?.code === "23505")
        fail(409, "you already asked; the owner hasn't answered yet");
      throw e;
    });

  publish(item.createdBy, {
    type: "print-request",
    requestId: row.id,
    contentId: item.id,
  });
  return {
    requestId: row.id,
    clean,
    status: row.status,
    createdAt: row.createdAt,
  };
});
