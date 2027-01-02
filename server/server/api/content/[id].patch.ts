// PATCH /api/content/:id - the policy editor (plan.md §10): window, TTLs,
// tier superset, per-tier rights, the addressing table, and status. Creator
// only. Every field is optional; `policies` and `recipients`, when given,
// replace the whole set.
//
// The merged result is validated with the same rules as creation (window,
// TTL range, recipients' tiers within the item's). Then everything the new
// state no longer allows is revoked at once (utils/revoke.ts): a removed
// recipient's licenses and the shares they made, licenses for a dropped
// tier, everything when the item is revoked. Other edits (window, TTLs)
// apply from the next lease, because lease-core re-reads them every time.
import { and, eq, inArray } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../db";
import { content, contentRecipients, policies, users } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";
import { publish } from "../../utils/events";
import { expandGroups, type Skipped } from "../../utils/groups";
import {
  isTier,
  validatePolicyWindow,
  validateSubsetTiers,
  type Tier,
} from "../../utils/policy";
import { reconcileContentAccess } from "../../utils/revoke";
import { viaDetail } from "../../utils/oauth";
import { canBeAddressed, normalizeEmail } from "../../utils/recipients";

/** One tier's rights; a missing flag takes the default applied at the insert below. */
interface PolicyInput {
  tier: Tier;
  canView?: boolean;
  canClipWord?: boolean;
  canClipPpt?: boolean;
  canClipOutlook?: boolean;
  canShare?: boolean;
  canShareWhole?: boolean;
  canRequestPrint?: boolean;
  canAnnotate?: boolean;
}
/** One addressed person; a null or missing override means the item's default lease length. */
interface RecipientInput {
  email: string;
  /** Instead of `email`: everyone on this group of the caller's (utils/groups.ts). */
  groupId?: string;
  allowedTiers: Tier[];
  leaseTtlOverrideSeconds?: number | null;
}
/** The PATCH body: only the fields given change. */
interface PatchBody {
  title?: string;
  notBefore?: string;
  notAfter?: string;
  leaseTtlDefaultSeconds?: number;
  maxOfflineGraceSeconds?: number;
  allowedTiers?: Tier[];
  policies?: PolicyInput[];
  recipients?: RecipientInput[];
  status?: "active" | "revoked";
  /** With `status: "active"`: the `revision` of the item the person looked at (GET). */
  reviewed?: string;
}

/**
 * Every field PATCH accepts; anything else is a 400. Also what the audit entry's `changed` is built
 * from.
 */
const FIELDS = [
  "title",
  "notBefore",
  "notAfter",
  "leaseTtlDefaultSeconds",
  "maxOfflineGraceSeconds",
  "allowedTiers",
  "policies",
  "recipients",
  "status",
] as const;

/** A service may only revoke an item once the person has released it. */
const released = () =>
  createError({
    statusCode: 409,
    statusMessage: "the item has been released; a service can only revoke it",
  });

/**
 * Refuses the request with a 400.
 * Called by: the handler below.
 * @param message - what is wrong, shown to the creator.
 */
function bad(message: string): never {
  throw createError({ statusCode: 400, statusMessage: message });
}

/**
 * @module api/content/[id].patch
 * PATCH /api/content/:id - the creator's policy editor: window, TTLs, tier
 * superset, per-tier rights, addressing table, status (all optional;
 * policies/recipients replace wholesale). The merged state is validated
 * with creation's rules, writes in one transaction (+audit), then whatever
 * the new state no longer allows is revoked (utils/revoke.ts). 403 non-creator,
 * 404 unknown, 409 revoked item.
 *
 * Called by: save() and revokeItem() in app/pages/content/[id].vue.
 * @returns `{ id, changed, status, revokedLicenses, revokedShares }`.
 * @throws 401 without a user certificate, 400 invalid field or merged state, 403, 404, 409 (see above).
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body = (await readBody<PatchBody>(event)) ?? {};

  const unknown = Object.keys(body).filter(
    (k) => k !== "reviewed" && !(FIELDS as readonly string[]).includes(k),
  );
  if (unknown.length) bad(`unknown field(s): ${unknown.join(", ")}`);
  const changed = FIELDS.filter((k) => body[k] !== undefined);
  if (changed.length === 0) bad("nothing to change");

  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, id))
    .limit(1);
  if (!item) throw createError({ statusCode: 404, statusMessage: "not found" });
  if (item.createdBy !== caller.userId) {
    throw createError({
      statusCode: 403,
      statusMessage: "only the content creator can edit it",
    });
  }
  if (item.status === "revoked") {
    throw createError({
      statusCode: 409,
      statusMessage: "content is revoked; it can't be edited or re-activated",
    });
  }

  // An outside service may revoke, or change an item that is still held; never release one.
  const via = caller.viaService;
  const revoking = body.status === "revoked" && changed.length === 1;
  if (via) {
    if (body.status !== undefined && !revoking) {
      throw createError({
        statusCode: 403,
        statusMessage:
          "a service can't release an item; it may revoke one with status alone",
      });
    }
    const scope = revoking ? "content:revoke" : "content:change";
    if (!via.scopes.includes(scope))
      throw createError({
        statusCode: 403,
        statusMessage: `this needs the ${scope} scope`,
      });
    if (!revoking && item.status !== "draft") throw released();
    if (body.recipients?.some((r) => r?.groupId !== undefined))
      bad("a service can't name a group");
  }

  // ---- the merged state
  if (body.title !== undefined && !String(body.title).trim())
    bad("title can't be empty");
  if (
    body.status !== undefined &&
    body.status !== "active" &&
    body.status !== "revoked"
  ) {
    bad("status must be 'active' or 'revoked'");
  }
  const next = {
    title: body.title?.trim() ?? item.title,
    notBefore:
      body.notBefore !== undefined ? new Date(body.notBefore) : item.notBefore,
    notAfter:
      body.notAfter !== undefined ? new Date(body.notAfter) : item.notAfter,
    leaseTtlDefaultSeconds:
      body.leaseTtlDefaultSeconds ?? item.leaseTtlDefaultSeconds,
    maxOfflineGraceSeconds:
      body.maxOfflineGraceSeconds ?? item.maxOfflineGraceSeconds,
    allowedTiers: (body.allowedTiers ?? item.allowedTiers) as Tier[],
    status: body.status ?? item.status,
  };
  try {
    validatePolicyWindow(next);
  } catch (e) {
    bad((e as Error).message);
  }
  if (new Set(next.allowedTiers).size !== next.allowedTiers.length)
    bad("allowedTiers has duplicates");

  if (body.policies !== undefined) {
    if (!Array.isArray(body.policies)) bad("policies must be an array");
    const seen = new Set<string>();
    for (const p of body.policies) {
      if (!isTier(p?.tier) || !next.allowedTiers.includes(p.tier))
        bad(`policy tier ${p?.tier} is not in allowedTiers`);
      if (seen.has(p.tier)) bad(`policy tier ${p.tier} given twice`);
      seen.add(p.tier);
    }
  }

  /** A checked recipient, as written to content_recipients. */
  type Recipient = {
    userId: string;
    email: string;
    allowedTiers: Tier[];
    leaseTtlOverrideSeconds: number | null;
  };
  let recipients: Recipient[];
  const skipped: Skipped[] = [];
  const existing = await db
    .select({
      userId: contentRecipients.userId,
      email: users.email,
      allowedTiers: contentRecipients.allowedTiers,
      leaseTtlOverrideSeconds: contentRecipients.leaseTtlOverrideSeconds,
    })
    .from(contentRecipients)
    .innerJoin(users, eq(users.id, contentRecipients.userId))
    .where(eq(contentRecipients.contentId, id));
  if (body.recipients !== undefined) {
    if (!Array.isArray(body.recipients)) bad("recipients must be an array");
    recipients = [];
    const seen = new Set<string>();
    for (const r of await expandGroups(caller.userId, body.recipients)) {
      const email = normalizeEmail(r?.email);
      if (!email) bad("recipient email is required");
      if (seen.has(email)) bad(`recipient ${email} given twice`);
      seen.add(email);
      const [u] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (!u) bad(`no such recipient: ${email}`);
      if (u.id === caller.userId)
        bad(
          "you can't address content to yourself; the creator always has access",
        );
      // Someone already addressed may stay on the list even if they can no longer receive new content.
      const already = existing.some((x) => x.userId === u.id);
      if (!already && !(await canBeAddressed(u))) {
        if (r.groupId === undefined) bad(`${email} can't receive content`);
        skipped.push({ email, groupId: r.groupId });
        continue;
      }
      const ttl = r.leaseTtlOverrideSeconds ?? null;
      if (ttl !== null && (!Number.isInteger(ttl) || ttl < 60 || ttl > 3600)) {
        bad(
          `recipient ${email}: leaseTtlOverrideSeconds must be between 60 and 3600 (1-60 minutes)`,
        );
      }
      recipients.push({
        userId: u.id,
        email,
        allowedTiers: r.allowedTiers,
        leaseTtlOverrideSeconds: ttl,
      });
    }
  } else {
    recipients = existing.map((r) => ({
      ...r,
      allowedTiers: r.allowedTiers as Tier[],
    }));
  }
  for (const r of recipients) {
    try {
      validateSubsetTiers(
        r.allowedTiers,
        next.allowedTiers,
        `recipient ${r.email}`,
      );
    } catch (e) {
      bad(
        (e as Error).message +
          (body.recipients === undefined
            ? " (change that recipient's tiers in the same request)"
            : ""),
      );
    }
  }

  // ---- write
  await db.transaction(async (tx) => {
    // A release that happens meanwhile wins: the item must still be held as this is written.
    if (via && !revoking) {
      const [now] = await tx
        .select({ status: content.status })
        .from(content)
        .where(eq(content.id, id))
        .for("update");
      if (now?.status !== "draft") throw released();
    }
    // Releasing what an outside service submitted or changed needs the revision the person looked at:
    // the service can write until the release. Its writes take the same row lock.
    if (item.status === "draft" && next.status === "active") {
      const [now] = await tx
        .select({
          updatedAt: content.updatedAt,
          serviceId: content.serviceId,
          changedBy: content.changedByServiceId,
        })
        .from(content)
        .where(eq(content.id, id))
        .for("update");
      const needed =
        body.reviewed !== undefined || now?.serviceId || now?.changedBy;
      if (needed && now?.updatedAt.toISOString() !== body.reviewed) {
        throw createError({
          statusCode: 409,
          statusMessage:
            "the item changed since you looked at it; check it again, then release",
        });
      }
    }
    await tx
      .update(content)
      .set({
        ...next,
        updatedAt: new Date(),
        ...(via && !revoking ? { changedByServiceId: via.serviceId } : {}),
      })
      .where(eq(content.id, id));

    // Rights rows for a tier that's no longer allowed go too.
    const dropTiers = (["E", "D"] as Tier[]).filter(
      (t) => !next.allowedTiers.includes(t),
    );
    if (dropTiers.length) {
      await tx
        .delete(policies)
        .where(
          and(eq(policies.contentId, id), inArray(policies.tier, dropTiers)),
        );
    }
    if (body.policies !== undefined) {
      await tx.delete(policies).where(eq(policies.contentId, id));
      if (body.policies.length) {
        await tx.insert(policies).values(
          body.policies.map((p) => ({
            contentId: id,
            tier: p.tier,
            canView: p.canView ?? true,
            canClipWord: p.canClipWord ?? false,
            canClipPpt: p.canClipPpt ?? false,
            canClipOutlook: p.canClipOutlook ?? false,
            canShare: p.canShare ?? false,
            canShareWhole: p.canShareWhole ?? false,
            canRequestPrint: p.canRequestPrint ?? false,
            canAnnotate: p.canAnnotate ?? true,
          })),
        );
      }
    }

    if (body.recipients !== undefined) {
      const keep = new Set(recipients.map((r) => r.userId));
      const gone = existing
        .filter((r) => !keep.has(r.userId))
        .map((r) => r.userId);
      if (gone.length) {
        await tx
          .delete(contentRecipients)
          .where(
            and(
              eq(contentRecipients.contentId, id),
              inArray(contentRecipients.userId, gone),
            ),
          );
      }
      for (const r of recipients) {
        await tx
          .insert(contentRecipients)
          .values({
            contentId: id,
            userId: r.userId,
            allowedTiers: r.allowedTiers,
            leaseTtlOverrideSeconds: r.leaseTtlOverrideSeconds,
            addressedBy: caller.userId,
          })
          .onConflictDoUpdate({
            target: [contentRecipients.contentId, contentRecipients.userId],
            set: {
              allowedTiers: r.allowedTiers,
              leaseTtlOverrideSeconds: r.leaseTtlOverrideSeconds,
              updatedAt: new Date(),
            },
          });
      }
    }

    // In the same transaction as the edit (T-13). The revocations the edit
    // causes come after the commit, each with its own audit entry:
    // reconcileContentAccess reads access through `db`, so it must see the
    // committed edit. If the process dies in between, lease-core re-checks
    // access on the next lease anyway.
    await appendAudit(
      "content.updated",
      caller.userId,
      id,
      {
        changed,
        status: next.status,
        allowedTiers: next.allowedTiers,
        recipientCount: recipients.length,
        ...viaDetail(event),
      },
      tx,
    );
  });

  // Only the people this edit added hear about it; releasing a held item tells everyone on it.
  if (next.status === "active") {
    const released = item.status === "draft";
    for (const r of recipients) {
      if (released || !existing.some((x) => x.userId === r.userId))
        publish(r.userId, { type: "new-content", contentId: id });
    }
  }

  const reason =
    next.status === "revoked"
      ? "content revoked"
      : "access removed by a policy edit";
  const { revokedLicenses, revokedShares } = await reconcileContentAccess(
    id,
    caller.userId,
    reason,
  );

  const grouped = body.recipients?.some((r) => r?.groupId !== undefined);
  return {
    id,
    changed,
    status: next.status,
    revokedLicenses,
    revokedShares,
    ...(grouped ? { skipped } : {}),
  };
});
