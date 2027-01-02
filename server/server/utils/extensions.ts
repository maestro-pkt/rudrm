/**
 * @module utils/extensions
 * Per-person access extensions (2026-12-12). When someone's access times out
 * (the item's window closed on an addressed item, or a share expired), they
 * can ask the item's creator for more time; an approved request gives that
 * one person a later end date - the item's window stays where it is for
 * everyone else. This file is the only place the extended end is computed:
 * license.post.ts and lease-core.ts use accessWindowEnd() where they used to
 * read content.notAfter, so an extension can't apply on one path and not the
 * other. Clipping (POST /api/clip, /api/clip/redeem) and re-sharing
 * (POST /api/share) still use the item's own window: an extension lets the
 * person view, nothing more.
 *
 * An extension belongs to the access path it was asked for (security review,
 * 2026-12-12): a "recipient" approval extends addressed access only, and a
 * "share" approval extends that one share only (through shares.notAfter). Before
 * this, any approval moved the person's whole window, so extending someone's
 * snippet share also extended their addressed whole-item access.
 */
import { and, eq, inArray, isNotNull, max } from "drizzle-orm";
import { db } from "../db/index.ts";
import { content, extensionRequests } from "../db/schema.ts";
import type { EffectiveAccess } from "./access.ts";

/** One content-table row. */
type ContentRow = typeof content.$inferSelect;

/**
 * The latest approved *recipient* extension for this person on this item, if any (async DB read).
 * Called by: accessWindowEnd().
 * @param contentId - the item.
 * @param userId - the person who asked.
 * @returns the furthest approved end date, or null.
 */
export async function approvedExtensionUntil(
  contentId: string,
  userId: string,
  reader: Pick<typeof db, "select"> = db,
): Promise<Date | null> {
  const [row] = await reader
    .select({ until: max(extensionRequests.extendedUntil) })
    .from(extensionRequests)
    .where(
      and(
        eq(extensionRequests.contentId, contentId),
        eq(extensionRequests.requestedBy, userId),
        eq(extensionRequests.kind, "recipient"),
        eq(extensionRequests.status, "approved"),
        isNotNull(extensionRequests.extendedUntil),
      ),
    );
  return row?.until ? new Date(row.until) : null;
}

/**
 * Whether the creator approved an extension of this share (async DB read).
 * Called by: accessWindowEnd().
 * @param shareId - the share in question.
 */
async function shareIsExtended(
  shareId: string,
  reader: Pick<typeof db, "select">,
): Promise<boolean> {
  const [row] = await reader
    .select({ id: extensionRequests.id })
    .from(extensionRequests)
    .where(
      and(
        eq(extensionRequests.shareId, shareId),
        eq(extensionRequests.kind, "share"),
        eq(extensionRequests.status, "approved"),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Pure core of accessWindowEnd (unit-tested in tests/unit/): the item's end,
 * moved later only by an extension for the *same* access path. `ext` is that
 * path's approved extension end (recipient: approvedExtensionUntil; share:
 * the share's own extended notAfter, when approved) or null.
 * Called by: accessWindowEnd().
 * @param notAfter - the item's own end.
 * @param ext - the same-path approved extension end, or null.
 * @returns the later of the two (never earlier than notAfter).
 */
export function windowEndFromExtension(notAfter: Date, ext: Date | null): Date {
  return ext && ext > notAfter ? ext : notAfter;
}

/**
 * When this person's access to the item ends, through the path `access`
 * describes (getEffectiveAccess): the item's notAfter, moved later only by an
 * extension approved for that same path - a recipient extension for addressed
 * access, the share's own (extended) notAfter for an extended share. Never
 * earlier than the item's own end. No access: the item's end.
 * Called by: api/license.post.ts, issueLease() in utils/lease-core.ts, and the extension-request
 * routes.
 * @param contentRow - the item (its notAfter is the baseline).
 * @param userId - the person whose extension (if any) applies.
 * @param access - their effective access path, or null.
 */
export async function accessWindowEnd(
  contentRow: ContentRow,
  userId: string,
  access: EffectiveAccess | null,
  reader: Pick<typeof db, "select"> = db,
): Promise<Date> {
  let ext: Date | null = null;
  if (access?.via === "recipient") {
    ext = await approvedExtensionUntil(contentRow.id, userId, reader);
  } else if (
    access?.via === "share" &&
    access.shareId &&
    access.shareNotAfter &&
    (await shareIsExtended(access.shareId, reader))
  ) {
    ext = access.shareNotAfter;
  }
  return windowEndFromExtension(contentRow.notAfter, ext);
}

/**
 * Approved recipient extensions for one person across several items: contentId -> until (async).
 * Called by: api/content/received.get.ts.
 * @param userId - the person who asked.
 * @param contentIds - items to look up (empty short-circuits to an empty map).
 */
export async function approvedExtensionsFor(
  userId: string,
  contentIds: string[],
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (contentIds.length === 0) return out;
  const rows = await db
    .select({
      contentId: extensionRequests.contentId,
      until: max(extensionRequests.extendedUntil),
    })
    .from(extensionRequests)
    .where(
      and(
        eq(extensionRequests.requestedBy, userId),
        eq(extensionRequests.kind, "recipient"),
        eq(extensionRequests.status, "approved"),
        inArray(extensionRequests.contentId, contentIds),
      ),
    )
    .groupBy(extensionRequests.contentId);
  for (const r of rows) if (r.until) out.set(r.contentId, new Date(r.until));
  return out;
}

/**
 * Shares with an approved extension: the creator granted them directly (async).
 * Called by: liveShares() in utils/access.ts.
 * @param contentId - the item whose shares to check.
 * @param reader - `db`, or the caller's transaction.
 */
export async function extendedShareIds(
  contentId: string,
  reader: Pick<typeof db, "select"> = db,
): Promise<Set<string>> {
  const rows = await reader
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

/**
 * The latest request (any status) per content item / share, for the inbox (async DB read).
 * Called by: api/content/received.get.ts and api/shares/inbox.get.ts.
 * @param userId - the requester whose requests to fetch.
 * @returns the newest request by content id (addressed access) and by share id.
 */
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
