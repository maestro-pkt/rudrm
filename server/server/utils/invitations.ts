/**
 * @module utils/invitations
 * Inviting someone who has a PKI certificate but no account. An invitation is only an email and a
 * note on the server: the person is added the first time they sign in with a user certificate that
 * names the invited address, can receive only, and is then addressed to whatever was waiting.
 * The mail grants nothing, so it may be forwarded or read by others.
 *
 * On only when INVITE_DOMAINS, SMTP_URL, MAIL_FROM and RUDRM_PUBLIC_URL are all set.
 */
import type { X509Certificate } from "node:crypto";
import { and, count, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { db } from "../db/index.ts";
import {
  certs,
  content,
  contentRecipients,
  invitationItems,
  invitations,
  users,
} from "../db/schema.ts";
import { appendAudit } from "./audit.ts";
import { mailSettings } from "./mail.ts";
import { checkUserCertificate, EMAIL_RE } from "./user-certs.ts";
import { insertUserWithNumber } from "./user-number.ts";

/** Most invitations one person can have waiting. */
export const MAX_OPEN = 50;
/** The least time between two mails to one address, whoever invites. */
export const RESEND_MS = 3600_000;

/** The invitation settings, or undefined when invitations are off. */
export function inviteSettings(env = process.env) {
  const domains = (env.INVITE_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  const url = env.RUDRM_PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (!domains.length || !url || !mailSettings(env)) return undefined;
  const days = Number(env.INVITE_DAYS ?? 14);
  return { domains, url, days: days > 0 ? days : 14 };
}

/** Whether `email` is an address in one of the listed domains. */
export const allowedAddress = (email: string, domains: string[]) =>
  EMAIL_RE.test(email) &&
  domains.includes(email.slice(email.lastIndexOf("@") + 1));

/** The mail: who is asking and where to go. Never anything about the content. */
export function inviteMail(
  from: { displayName: string; email: string },
  to: string,
  url: string,
  days: number,
) {
  const name = from.displayName.replace(/\s+/g, " ");
  return {
    subject: `${name} invited you to RUDRM`,
    text: `${name} (${from.email}) would like to send you protected content with RUDRM.

Open ${url} and choose your certificate for ${to} when the browser asks. That is all: there is no
password and nothing to register. The invitation lasts ${days} days.

If you weren't expecting this, you can ignore it.
`,
  };
}

/**
 * Invitations with their waiting items, newest first.
 * Called by: api/invitations/index.get.ts and index.post.ts.
 * @param by - only this inviter's; undefined for everyone's (administrators).
 * @param contentId - only those with this item waiting.
 */
export async function listInvitations(
  by: string | undefined,
  contentId?: string,
  id?: string,
) {
  const rows = await db
    .select({ i: invitations, inviter: users.email })
    .from(invitations)
    .innerJoin(users, eq(users.id, invitations.invitedBy))
    .where(
      and(
        by ? eq(invitations.invitedBy, by) : undefined,
        id ? eq(invitations.id, id) : undefined,
      ),
    )
    .orderBy(desc(invitations.createdAt))
    .limit(500);
  const items = rows.length
    ? await db
        .select()
        .from(invitationItems)
        .where(
          inArray(
            invitationItems.invitationId,
            rows.map((r) => r.i.id),
          ),
        )
    : [];
  const now = Date.now();
  return rows
    .map(({ i, inviter }) => ({
      id: i.id,
      email: i.email,
      invitedBy: inviter,
      createdAt: i.createdAt,
      sentAt: i.sentAt,
      expiresAt: i.expiresAt,
      status: i.acceptedAt
        ? ("accepted" as const)
        : i.cancelledAt
          ? ("cancelled" as const)
          : i.expiresAt.getTime() <= now
            ? ("expired" as const)
            : ("waiting" as const),
      contentIds: items
        .filter((x) => x.invitationId === i.id)
        .map((x) => x.contentId),
    }))
    .filter((r) => !contentId || r.contentIds.includes(contentId));
}

/**
 * How many invitations `userId` has waiting.
 * Called by: api/invitations/index.post.ts.
 */
export async function openCount(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(invitations)
    .where(
      and(
        eq(invitations.invitedBy, userId),
        isNull(invitations.acceptedAt),
        isNull(invitations.cancelledAt),
        gt(invitations.expiresAt, new Date()),
      ),
    );
  return Number(row!.n);
}

/**
 * Add the person named by `cert`, if someone who still may has invited that address. A person who
 * already exists is left alone, whatever their status. What was waiting is addressed now, after
 * checking again that the inviter still owns the item and it is still open.
 * Called by: checkClientCert() in middleware/mtls.ts, for a certificate that isn't enrolled.
 * @param cert - a certificate already found to be from a user CA and not revoked.
 */
export async function acceptInvitation(cert: X509Certificate): Promise<void> {
  const settings = inviteSettings();
  if (!settings) return;
  const email = cert.subject
    .split("\n")
    .find((l) => l.startsWith("CN="))
    ?.slice(3)
    .toLowerCase();
  if (!email || !allowedAddress(email, settings.domains)) return;
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existing) return;
  const now = new Date();
  const waiting = await db
    .select({ i: invitations })
    .from(invitations)
    .innerJoin(users, eq(users.id, invitations.invitedBy))
    .where(
      and(
        eq(invitations.email, email),
        isNull(invitations.acceptedAt),
        isNull(invitations.cancelledAt),
        gt(invitations.expiresAt, now),
        eq(users.status, "active"),
        eq(users.canCreate, true),
      ),
    );
  if (!waiting.length) return;
  const check = await checkUserCertificate(cert.toString(), email);
  if (!check.ok) return;
  const ids = waiting.map((w) => w.i.id);

  try {
    await db.transaction(async (tx) => {
      const user = await insertUserWithNumber(
        {
          email,
          displayName: email.slice(0, email.indexOf("@")),
          canCreate: false,
          canReceive: true,
          isAdmin: false,
        },
        tx,
      );
      await tx.insert(certs).values({
        ownerType: "user",
        ownerId: user.id,
        hierarchy: "classical",
        ...check.info,
      });
      await appendAudit(
        "user.created",
        null,
        null,
        { userId: user.id, email, userNumber: user.userNumber, invited: true },
        tx,
      );
      await appendAudit(
        "user.cert_enrolled",
        null,
        null,
        {
          userId: user.id,
          fingerprint: check.info.fingerprintSha256,
          serial: check.info.serialNumber,
          notAfter: check.info.notAfter.toISOString(),
        },
        tx,
      );
      const items = await tx
        .select({
          tiers: invitationItems.allowedTiers,
          item: content,
          by: invitations.invitedBy,
        })
        .from(invitationItems)
        .innerJoin(
          invitations,
          eq(invitations.id, invitationItems.invitationId),
        )
        .innerJoin(content, eq(content.id, invitationItems.contentId))
        .where(inArray(invitations.id, ids));
      for (const { tiers, item, by } of items) {
        const allowed = tiers.filter((t) => item.allowedTiers.includes(t));
        if (
          item.createdBy !== by ||
          item.deletedAt ||
          item.status === "revoked" ||
          item.notAfter <= now ||
          !allowed.length
        )
          continue;
        await tx
          .insert(contentRecipients)
          .values({
            contentId: item.id,
            userId: user.id,
            allowedTiers: allowed,
            addressedBy: by,
          })
          .onConflictDoNothing();
        await appendAudit(
          "content.updated",
          by,
          item.id,
          { changed: ["recipients"], userId: user.id, invited: true },
          tx,
        );
      }
      await tx
        .update(invitations)
        .set({ acceptedAt: now })
        .where(inArray(invitations.id, ids));
      for (const w of waiting) {
        await appendAudit(
          "invitation.accepted",
          user.id,
          null,
          { invitationId: w.i.id, invitedBy: w.i.invitedBy },
          tx,
        );
      }
    });
  } catch (err) {
    // A browser opens with several requests at once: another one added them. 23505: unique_violation.
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.cause ?? e).code !== "23505") throw err;
  }
}
