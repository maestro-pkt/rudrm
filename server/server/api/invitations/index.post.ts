/**
 * @module api/invitations/index.post
 * POST /api/invitations `{ email, contentId?, allowedTiers? }` - invite someone who has no account,
 * and optionally keep an item of yours waiting for them. User cert with canCreate.
 * Repeating it for the same address adds the item and renews the invitation; a new mail goes out at
 * most once an hour per address.
 * Called by: app/pages/content/[id].vue, scripts and mcp/.
 * @returns `{ id, email, expiresAt, status, contentIds, mailSent }`.
 * @throws 400 (address, domain, item, tiers, too many waiting), 401, 403, 409 (they have an
 *   account, or invitations are off), 502 (the mail server refused it: nothing is kept).
 */
import { and, eq, gt, isNull, max } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { content, invitationItems, invitations, users } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";
import {
  allowedAddress,
  inviteMail,
  inviteSettings,
  listInvitations,
  MAX_OPEN,
  openCount,
  RESEND_MS,
} from "../../utils/invitations";
import { sendMail } from "../../utils/mail";
import { validateSubsetTiers, type Tier } from "../../utils/policy";
import { normalizeEmail } from "../../utils/recipients";

/** Refuses the request. */
function fail(statusCode: number, statusMessage: string): never {
  throw createError({ statusCode, statusMessage });
}

export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const [me] = await db
    .select()
    .from(users)
    .where(eq(users.id, caller.userId))
    .limit(1);
  if (!me?.canCreate) fail(403, "you don't have permission to create content");
  const settings = inviteSettings();
  if (!settings) fail(409, "invitations aren't set up on this server");

  const body =
    (await readBody<{
      email?: unknown;
      contentId?: unknown;
      allowedTiers?: unknown;
    }>(event)) ?? {};
  const email = normalizeEmail(body.email);
  if (!allowedAddress(email, settings.domains))
    fail(
      400,
      `invitations go only to addresses at ${settings.domains.join(", ")}`,
    );
  const [there] = await db
    .select({ status: users.status })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (there) {
    fail(
      409,
      there.status === "active"
        ? "they already have an account: add them as a recipient"
        : "that address can't be invited",
    );
  }

  let item: { id: string; tiers: Tier[] } | undefined;
  if (body.contentId !== undefined) {
    const id = assertUuid(body.contentId, "contentId");
    const [row] = await db
      .select()
      .from(content)
      .where(eq(content.id, id))
      .limit(1);
    if (!row || row.deletedAt || row.createdBy !== caller.userId)
      fail(400, "contentId must be an item of yours");
    if (row.status === "revoked") fail(400, "that item is revoked");
    const tiers = (body.allowedTiers ?? row.allowedTiers) as Tier[];
    try {
      validateSubsetTiers(tiers, row.allowedTiers as Tier[], "invitation");
    } catch (e) {
      fail(400, (e as Error).message);
    }
    item = { id, tiers };
  } else if (body.allowedTiers !== undefined) {
    fail(400, "allowedTiers goes with a contentId");
  }

  const now = new Date();
  const open = and(
    eq(invitations.email, email),
    isNull(invitations.acceptedAt),
    isNull(invitations.cancelledAt),
  );
  const [mine] = await db
    .select()
    .from(invitations)
    .where(and(open, eq(invitations.invitedBy, caller.userId)))
    .limit(1);
  if (!mine && (await openCount(caller.userId)) >= MAX_OPEN)
    fail(400, `you already have ${MAX_OPEN} invitations waiting`);
  // Whoever asked last: one address isn't mailed more than hourly.
  const [last] = await db
    .select({ at: max(invitations.sentAt) })
    .from(invitations)
    .where(
      and(open, gt(invitations.sentAt, new Date(now.getTime() - RESEND_MS))),
    );
  const mailSent = !last?.at;
  const expiresAt = new Date(now.getTime() + settings.days * 86_400_000);

  if (mailSent) {
    // Before writing anything, so that a mail that can't be sent leaves no invitation behind.
    const mail = inviteMail(me, email, settings.url, settings.days);
    await sendMail(email, mail.subject, mail.text).catch((err) => {
      console.error("invitation mail:", err.message);
      fail(
        502,
        "the mail server didn't accept the invitation; try again later",
      );
    });
  }

  const id = await db.transaction(async (tx) => {
    const [row] = mine
      ? await tx
          .update(invitations)
          .set({ expiresAt, ...(mailSent ? { sentAt: now } : {}) })
          .where(eq(invitations.id, mine.id))
          .returning()
      : // An unsent one is dated as the mail that stands for it.
        await tx
          .insert(invitations)
          .values({
            email,
            invitedBy: caller.userId,
            expiresAt,
            sentAt: last?.at ?? now,
          })
          .returning();
    if (item) {
      await tx
        .insert(invitationItems)
        .values({
          invitationId: row!.id,
          contentId: item.id,
          allowedTiers: item.tiers,
        })
        .onConflictDoUpdate({
          target: [invitationItems.invitationId, invitationItems.contentId],
          set: { allowedTiers: item.tiers },
        });
    }
    await appendAudit(
      "invitation.sent",
      caller.userId,
      item?.id ?? null,
      { invitationId: row!.id, email, mailSent },
      tx,
    );
    return row!.id;
  });

  const [result] = await listInvitations(caller.userId, undefined, id);
  return {
    id,
    email,
    expiresAt,
    status: result!.status,
    contentIds: result!.contentIds,
    mailSent,
  };
});
