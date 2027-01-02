/**
 * @module utils/readers
 * The creator's answer to "who has read it": everyone the item was addressed or shared to, whether
 * they ever opened it, how, and what their viewer reported having on screen.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/index.ts";
import {
  clipGrants,
  contentRecipients,
  licenses,
  printRequests,
  readingActivity,
  readingTotals,
  segments,
  shares,
  users,
} from "../db/schema.ts";
import { publish } from "./events.ts";
import { readTracking } from "./reading.ts";

/** How an item was opened: in the viewer, or into an Office application or email. */
type Channel = "viewer" | "word" | "ppt" | "outlook";

/** One person in the report. */
export interface Reader {
  userId: string;
  email: string;
  displayName: string;
  /** How they got it. */
  via: ("addressed" | "shared")[];
  firstOpened: Date | null;
  lastOpened: Date | null;
  /** Whether they have opened the version there is now; the reading figures below are for it too. */
  openedThisVersion: boolean;
  openCount: number;
  channels: Channel[];
  printed: number;
  /** Null when reading time isn't collected. */
  secondsViewed: number | null;
  partsSeen: number | null;
  partsTotal: number;
}

/**
 * Tell the creator the first time someone opens their item. Call before writing the license; send
 * with the returned function after it is committed.
 * Called by: api/license.post.ts and utils/clip-issue.ts.
 * @returns a function that publishes, or does nothing.
 */
export async function firstOpenNotice(
  item: { id: string; createdBy: string },
  userId: string,
): Promise<() => void> {
  if (item.createdBy === userId) return () => {};
  const [seen] = await db
    .select({ id: licenses.id })
    .from(licenses)
    .where(and(eq(licenses.contentId, item.id), eq(licenses.userId, userId)))
    .limit(1);
  return seen
    ? () => {}
    : () =>
        publish(item.createdBy, { type: "first-opened", contentId: item.id });
}

/**
 * Everyone who was given the item or has opened it, apart from its creator, by name.
 * Called by: api/content/[id]/readers.get.ts.
 * @param item - the item, already checked to be the caller's.
 */
export async function readersOf(item: {
  id: string;
  createdBy: string;
  version?: number;
  replacedAt?: Date | null;
}): Promise<Reader[]> {
  const version = item.version ?? 1;
  const addressed = await db
    .select({ userId: contentRecipients.userId })
    .from(contentRecipients)
    .where(eq(contentRecipients.contentId, item.id));
  const shared = await db
    .select({ userId: shares.sharedTo })
    .from(shares)
    .where(eq(shares.contentId, item.id));
  const opens = await db
    .select({
      userId: licenses.userId,
      at: licenses.issuedAt,
      clip: clipGrants.targetApp,
    })
    .from(licenses)
    .leftJoin(clipGrants, eq(clipGrants.licenseId, licenses.id))
    .where(eq(licenses.contentId, item.id));
  const prints = await db
    .select({ userId: printRequests.requestedBy })
    .from(printRequests)
    .where(
      and(
        eq(printRequests.contentId, item.id),
        eq(printRequests.status, "used"),
      ),
    );
  const totals = await db
    .select()
    .from(readingTotals)
    .where(
      and(
        eq(readingTotals.contentId, item.id),
        eq(readingTotals.version, version),
      ),
    );
  const activity = await db
    .select({
      userId: readingActivity.userId,
      segmentIndex: readingActivity.segmentIndex,
    })
    .from(readingActivity)
    .where(
      and(
        eq(readingActivity.contentId, item.id),
        eq(readingActivity.version, version),
      ),
    );
  const parts = await db
    .select({
      index: segments.segmentIndex,
      kind: segments.kind,
      block: segments.blockIndex,
    })
    .from(segments)
    .where(eq(segments.contentId, item.id));
  // A part is a block of a document (its picture's tiles together), else a segment.
  const partOf = new Map(
    parts
      .filter((p) => p.kind !== "page_text")
      .map((p) => [p.index, p.block ?? p.index]),
  );
  const partsTotal = new Set(partOf.values()).size;

  const ids = [
    ...new Set([...addressed, ...shared, ...opens].map((r) => r.userId)),
  ].filter((id) => id !== item.createdBy);
  if (ids.length === 0) return [];
  const people = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
    })
    .from(users)
    .where(inArray(users.id, ids));
  const tracking = readTracking();

  return people
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
    .map((p) => {
      const mine = opens.filter((o) => o.userId === p.id);
      const times = mine.map((o) => o.at.getTime());
      const seen = new Set(
        activity
          .filter((a) => a.userId === p.id)
          .map((a) => partOf.get(a.segmentIndex)),
      );
      seen.delete(undefined);
      return {
        userId: p.id,
        email: p.email,
        displayName: p.displayName,
        via: [
          ...(addressed.some((r) => r.userId === p.id)
            ? ["addressed" as const]
            : []),
          ...(shared.some((r) => r.userId === p.id) ? ["shared" as const] : []),
        ],
        firstOpened: times.length ? new Date(Math.min(...times)) : null,
        lastOpened: times.length ? new Date(Math.max(...times)) : null,
        openedThisVersion: times.some(
          (t) => t >= (item.replacedAt?.getTime() ?? 0),
        ),
        openCount: mine.length,
        channels: [
          ...new Set(mine.map((o): Channel => o.clip ?? "viewer")),
        ].sort(),
        printed: prints.filter((r) => r.userId === p.id).length,
        secondsViewed: tracking
          ? (totals.find((t) => t.userId === p.id)?.seconds ?? 0)
          : null,
        partsSeen: tracking ? seen.size : null,
        partsTotal,
      };
    });
}
