// Per-person access extensions (2026-12-12). When someone's access times out
// (the item's window closed on an addressed item, or a share expired), they
// can ask the item's creator for more time; an approved request gives that
// one person a later end date - the item's window stays where it is for
// everyone else. This file is the only place the extended end is computed:
// license.post.ts and lease-core.ts use accessWindowEnd() where they used to
// read content.notAfter, so an extension can't apply on one path and not the
// other. Clipping (POST /api/clip, /api/clip/redeem) and re-sharing
// (POST /api/share) still use the item's own window: an extension lets the
// person view, nothing more.
import { and, eq, inArray, isNotNull, max } from "drizzle-orm";
import { db } from "../db/index.ts";
import { content, extensionRequests } from "../db/schema.ts";

type ContentRow = typeof content.$inferSelect;

/** The latest approved extension for this person on this item, if any. */
export async function approvedExtensionUntil(contentId: string, userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ until: max(extensionRequests.extendedUntil) })
    .from(extensionRequests)
    .where(
      and(
        eq(extensionRequests.contentId, contentId),
        eq(extensionRequests.requestedBy, userId),
        eq(extensionRequests.status, "approved"),
        isNotNull(extensionRequests.extendedUntil),
      ),
    );
  return row?.until ? new Date(row.until) : null;
}

/**
 * When this person's access to the item ends: the item's notAfter, or their
 * approved extension if that's later. Never earlier than the item's own end.
 */
export async function accessWindowEnd(contentRow: ContentRow, userId: string): Promise<Date> {
  const ext = await approvedExtensionUntil(contentRow.id, userId);
  return ext && ext > contentRow.notAfter ? ext : contentRow.notAfter;
}

/** Approved extensions for one person across several items: contentId -> until. */
export async function approvedExtensionsFor(userId: string, contentIds: string[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (contentIds.length === 0) return out;
  const rows = await db
    .select({ contentId: extensionRequests.contentId, until: max(extensionRequests.extendedUntil) })
    .from(extensionRequests)
    .where(
      and(
        eq(extensionRequests.requestedBy, userId),
        eq(extensionRequests.status, "approved"),
        inArray(extensionRequests.contentId, contentIds),
      ),
    )
    .groupBy(extensionRequests.contentId);
  for (const r of rows) if (r.until) out.set(r.contentId, new Date(r.until));
  return out;
}

/** Shares with an approved extension: the creator granted them directly. */
export async function extendedShareIds(contentId: string): Promise<Set<string>> {
  const rows = await db
    .select({ shareId: extensionRequests.shareId })
    .from(extensionRequests)
    .where(
      and(
        eq(extensionRequests.contentId, contentId),
        eq(extensionRequests.status, "approved"),
        isNotNull(extensionRequests.shareId),
      ),
    );
  return new Set(rows.map((r) => r.shareId!));
}

/** The latest request (any status) per content item / share, for the inbox. */
export async function latestRequestsBy(userId: string) {
  const rows = await db
    .select({
      id: extensionRequests.id,
      contentId: extensionRequests.contentId,
      shareId: extensionRequests.shareId,
      kind: extensionRequests.kind,
      status: extensionRequests.status,
      extendedUntil: extensionRequests.extendedUntil,
      createdAt: extensionRequests.createdAt,
    })
    .from(extensionRequests)
    .where(eq(extensionRequests.requestedBy, userId))
    .orderBy(extensionRequests.createdAt);
  // Oldest first, so later rows overwrite: the map keeps the newest.
  const byContent = new Map<string, (typeof rows)[number]>();
  const byShare = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (r.kind === "recipient") byContent.set(r.contentId, r);
    else if (r.shareId) byShare.set(r.shareId, r);
  }
  return { byContent, byShare };
}
