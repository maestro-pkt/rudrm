import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db } from "../db/index.ts";
import { content, contentRecipients, shares } from "../db/schema.ts";
import type { Tier } from "./policy";

// Three ways to legitimately have access to a content item - creator,
// addressed recipient, or share recipient - unified so license.post.ts,
// lease.post.ts, and content/[id].get.ts don't each re-implement (and
// drift on) the same three-way check. A caller with more than one path
// (e.g. addressed *and* shared) gets whichever this finds first, in that
// order - creator/recipient access is unconditional, so it's checked
// before any share.
export type AccessVia = "creator" | "recipient" | "share";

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
