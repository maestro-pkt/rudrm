import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db } from "../db/index.ts";
import { content, contentRecipients, shares } from "../db/schema.ts";
import type { Tier } from "./policy";

/**
 * @module utils/access
 * The single place that decides whether a person may access a content item,
 * and through which path. Called by api/license.post.ts, utils/lease-core.ts
 * and api/clip.post.ts (via getEffectiveAccess) and several metadata routes;
 * adding a fourth access path means extending this module, not the routes.
 * Invariants: a creator-deleted tombstone grants access to nobody; creator
 * and addressed-recipient access outrank shares (first match wins); a share
 * is capped by its own tier, range and expiry (never broader than its source).
 */
// addressed recipient, or share recipient - unified so license.post.ts,
// lease.post.ts, and content/[id].get.ts don't each re-implement (and
// drift on) the same three-way check. A caller with more than one path
// (e.g. addressed *and* shared) gets whichever this finds first, in that
// order - creator/recipient access is unconditional, so it's checked
// before any share.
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
  shareRange?: { kind: "whole" } | { kind: "range"; startIndex: number; endIndex: number };
  // Share-only: a share's own expiry, which may be earlier than the
  // content's notAfter (plan.md §8: "never broader than the original").
  shareNotAfter?: Date;
  // Share-only: which share, so an extension approved for it can be found
  // (utils/extensions.ts accessWindowEnd).
  shareId?: string;
}

/**
 * Resolves access for `userId` to `contentRow` (async: reads the recipients
 * and shares tables). Returns null when there is no live path - including
 * always for a tombstone. Callers must re-run this on every license/lease,
 * never cache a previous answer, so addressing edits take effect promptly.
 *
 * @param contentRow - the content row being accessed (already loaded by the caller).
 * @param userId - the authenticated user (from the client cert), never a client-supplied id.
 * @returns the effective access, or null if the caller has none.
 */
export async function getEffectiveAccess(
  contentRow: typeof content.$inferSelect,
  userId: string,
): Promise<EffectiveAccess | null> {
  // A creator-deleted item (tombstone, schema.ts) has no access path at
  // all - not even the creator's. Every caller (license, lease, clip,
  // metadata) then refuses it, on top of the status checks.
  if (contentRow.deletedAt) return null;
  if (contentRow.createdBy === userId) {
    return { via: "creator", allowedTiers: contentRow.allowedTiers };
  }

  const [recipientRow] = await db
    .select()
    .from(contentRecipients)
    .where(and(eq(contentRecipients.contentId, contentRow.id), eq(contentRecipients.userId, userId)))
    .limit(1);
  if (recipientRow) {
    return {
      via: "recipient",
      allowedTiers: recipientRow.allowedTiers,
      leaseTtlOverrideSeconds: recipientRow.leaseTtlOverrideSeconds ?? undefined,
    };
  }

  const now = new Date();
  const [shareRow] = await db
    .select()
    .from(shares)
    // Only live shares: filtering after .limit(1) let a revoked or expired
    // share hide a live one to the same user (found 2026-12-08). With
    // several live shares, the newest wins.
    .where(
      and(
        eq(shares.contentId, contentRow.id),
        eq(shares.sharedTo, userId),
        isNull(shares.revokedAt),
        gt(shares.notAfter, now),
      ),
    )
    .orderBy(desc(shares.createdAt))
    .limit(1);
  if (shareRow) {
    return {
      via: "share",
      allowedTiers: [shareRow.tier],
      shareRange:
        shareRow.sourceRangeKind === "whole"
          ? { kind: "whole" }
          : { kind: "range", startIndex: shareRow.sourceRangeStart!, endIndex: shareRow.sourceRangeEnd! },
      shareNotAfter: shareRow.notAfter,
      shareId: shareRow.id,
    };
  }

  return null;
}
