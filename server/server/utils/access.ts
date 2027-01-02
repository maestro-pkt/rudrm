import { and, desc, eq, gt, isNull, inArray } from "drizzle-orm";
import { db } from "../db/index.ts";
import {
  content,
  contentRecipients,
  policies,
  shares,
  users,
} from "../db/schema.ts";
import { extendedShareIds } from "./extensions.ts";
import type { Tier } from "./policy";

/**
 * @module utils/access
 * The single place that decides whether a person may access a content item,
 * and through which path. Used by api/license.post.ts, utils/lease-core.ts,
 * the clip and share routes and several metadata routes; adding a fourth
 * access path means extending this module, not the routes.
 * Invariants: a creator-deleted tombstone grants access to nobody; creator
 * and addressed-recipient access outrank shares (first match wins); a share
 * is capped by its own tier, range and expiry (never broader than its source).
 */

/** Which of the three access paths applied: the item's creator, an addressed recipient, or a share recipient. */
export type AccessVia = "creator" | "recipient" | "share";

/**
 * The caller's effective rights on one item, as resolved by getEffectiveAccess.
 * Fields beyond `via`/`allowedTiers` are present only for the path they belong to.
 */
export interface EffectiveAccess {
  via: AccessVia;
  allowedTiers: Tier[];
  // Recipient-only: per-user lease TTL override. Absent for creator/share
  // access, which fall back to the content's own default.
  leaseTtlOverrideSeconds?: number;
  // Share-only: the share can never be re-leased wider than what the
  // sharer themselves handed over - a whole-item share grants the whole
  // item, a snippet share caps segmentIds to this index range.
  shareRange?:
    | { kind: "whole" }
    | { kind: "range"; startIndex: number; endIndex: number };
  // Share-only: a share's own expiry, which may be earlier than the
  // content's notAfter (plan.md §8: "never broader than the original").
  shareNotAfter?: Date;
  // Share-only: which share, so an extension approved for it can be found
  // (utils/extensions.ts accessWindowEnd).
  shareId?: string;
}

/** One shares-table row. */
type ShareRow = typeof shares.$inferSelect;
/** The database, or a transaction whose locks the reads must sit behind. */
type Reader = Pick<typeof db, "select">;

/**
 * An item's live shares, split by whether they still stand (async DB reads).
 * A share stands while its sharer could make it again (the rules POST
 * /api/share applies): they hold its tier over at least its range and time,
 * and the tier still allows that kind of sharing. What the sharer holds must
 * itself trace back to the creator, an addressed recipient, or a share the
 * creator extended, so two people sharing with each other can't keep access
 * alive (threat model T-46). The creator's own shares don't need the sharing
 * right: it is about what others may pass on.
 * Called by: getEffectiveAccess() here and reconcileContentAccess() in utils/revoke.ts.
 * @param contentRow - the item.
 * @param reader - `db`, or the caller's transaction.
 * @returns `standing` shares grant access, newest first; `fallen` ones no longer do and are for
 *   revoking.
 */
export async function liveShares(
  contentRow: typeof content.$inferSelect,
  reader: Reader = db,
): Promise<{ standing: ShareRow[]; fallen: ShareRow[] }> {
  let fallen = await reader
    .select()
    .from(shares)
    .where(
      and(
        eq(shares.contentId, contentRow.id),
        isNull(shares.revokedAt),
        gt(shares.notAfter, new Date()),
      ),
    )
    .orderBy(desc(shares.createdAt));
  const standing: ShareRow[] = [];
  if (!fallen.length) return { standing, fallen };

  const extended = await extendedShareIds(contentRow.id, reader);
  const rights = await reader
    .select()
    .from(policies)
    .where(eq(policies.contentId, contentRow.id));
  const recipients = await reader
    .select()
    .from(contentRecipients)
    .where(eq(contentRecipients.contentId, contentRow.id));

  // Disabling someone ends what they passed on (threat model T-64).
  const active = new Set(
    (
      await reader
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            inArray(
              users.id,
              fallen.map((s) => s.sharedBy),
            ),
            eq(users.status, "active"),
          ),
        )
    ).map((u) => u.id),
  );

  /**
   * Whether a share still stands, given the shares already found standing.
   * Called by: the passes at the end of liveShares().
   */
  const stands = (s: ShareRow): boolean => {
    if (!contentRow.allowedTiers.includes(s.tier)) return false;
    if (extended.has(s.id)) return true;
    if (!active.has(s.sharedBy)) return false;
    if (s.sharedBy === contentRow.createdBy) return true;
    const right = rights.find((p) => p.tier === s.tier);
    if (
      !(s.sourceRangeKind === "whole" ? right?.canShareWhole : right?.canShare)
    )
      return false;
    return (
      recipients.some(
        (r) => r.userId === s.sharedBy && r.allowedTiers.includes(s.tier),
      ) ||
      standing.some((held) => held.sharedTo === s.sharedBy && covers(held, s))
    );
  };
  // From the roots outwards, until a pass adds nothing.
  for (;;) {
    const found = fallen.filter(stands);
    if (!found.length) break;
    standing.push(...found);
    fallen = fallen.filter((s) => !found.includes(s));
  }
  standing.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return { standing, fallen };
}

/**
 * Whether `held` spans `s`: same tier, at least its range, and no earlier end.
 * Called by: liveShares().
 * @param held - the share its sharer holds.
 * @param s - the share made from it.
 */
function covers(held: ShareRow, s: ShareRow): boolean {
  if (held.tier !== s.tier || s.notAfter > held.notAfter) return false;
  if (held.sourceRangeKind === "whole") return true;
  return (
    s.sourceRangeKind === "range" &&
    s.sourceRangeStart! >= held.sourceRangeStart! &&
    s.sourceRangeEnd! <= held.sourceRangeEnd!
  );
}

/**
 * Resolves access for `userId` to `contentRow` (async: reads the recipients
 * and shares tables). Returns null when there is no live path - including
 * always for a tombstone. Callers must re-run this on every license/lease,
 * never cache a previous answer, so addressing edits take effect promptly.
 * Called by: issueLease() in utils/lease-core.ts, reconcileContentAccess() in utils/revoke.ts, and
 * the license, clip, share, content, extension-request and print-request routes.
 * @param contentRow - the content row being accessed (already loaded by the caller).
 * @param userId - the authenticated user (from the client cert), never a client-supplied id.
 * @param reader - `db`, or the caller's transaction.
 * @returns the effective access, or null if the caller has none.
 */
export async function getEffectiveAccess(
  contentRow: typeof content.$inferSelect,
  userId: string,
  reader: Reader = db,
): Promise<EffectiveAccess | null> {
  // A creator-deleted item (tombstone, schema.ts) has no access path at
  // all - not even the creator's. Every caller (license, lease, clip,
  // metadata) then refuses it, on top of the status checks.
  if (contentRow.deletedAt) return null;
  if (contentRow.createdBy === userId) {
    return { via: "creator", allowedTiers: contentRow.allowedTiers };
  }

  const [recipientRow] = await reader
    .select()
    .from(contentRecipients)
    .where(
      and(
        eq(contentRecipients.contentId, contentRow.id),
        eq(contentRecipients.userId, userId),
      ),
    )
    .limit(1);
  if (recipientRow) {
    return {
      via: "recipient",
      allowedTiers: recipientRow.allowedTiers,
      leaseTtlOverrideSeconds:
        recipientRow.leaseTtlOverrideSeconds ?? undefined,
    };
  }

  // With several shares to the same person, the newest that stands wins.
  const shareRow = (await liveShares(contentRow, reader)).standing.find(
    (s) => s.sharedTo === userId,
  );
  if (shareRow) {
    return {
      via: "share",
      allowedTiers: [shareRow.tier],
      shareRange:
        shareRow.sourceRangeKind === "whole"
          ? { kind: "whole" }
          : {
              kind: "range",
              startIndex: shareRow.sourceRangeStart!,
              endIndex: shareRow.sourceRangeEnd!,
            },
      shareNotAfter: shareRow.notAfter,
      shareId: shareRow.id,
    };
  }

  return null;
}
