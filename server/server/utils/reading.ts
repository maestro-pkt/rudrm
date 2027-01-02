/**
 * @module utils/reading
 * Who has had what on screen. The viewer reports it (POST /api/content/:id/reading), so it can be
 * faked or blocked, and "on screen" isn't "read". READ_TRACKING=off collects nothing.
 */
import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import { readingActivity, readingTotals } from "../db/schema.ts";

/** Most seconds one report may add: the viewer sends one about every 15 s. */
export const MAX_REPORT_SECONDS = 60;
/** How long figures are kept after the person's last report. */
const RETENTION_DAYS = Number(process.env.READING_RETENTION_DAYS ?? 90);

/** Whether reading time is collected at all. */
export const readTracking = (): boolean =>
  (process.env.READ_TRACKING ?? "").toLowerCase() !== "off";

/**
 * The seconds a report may claim: what it says, but no more than the time since `since`.
 * @param claimed - the viewer's figure.
 * @param since - the previous report, or the first license for the item.
 * @param now - this report.
 */
export function cappedSeconds(claimed: number, since: Date, now: Date): number {
  const elapsed = Math.floor((now.getTime() - since.getTime()) / 1000);
  return Math.max(
    0,
    Math.min(Math.floor(claimed), elapsed, MAX_REPORT_SECONDS),
  );
}

/**
 * Add one report. The person's total row is locked, so reports sent together can't count the same
 * time twice.
 * Called by: api/content/[id]/reading.post.ts.
 * @param seen - parts on screen, each with its seconds; indexes already checked against the lease.
 * @param since - when this person could first have been reading (their first license).
 * @param version - the content version they have on screen; figures are kept per version.
 * @returns the seconds added to their total.
 */
export async function recordReading(
  contentId: string,
  userId: string,
  seen: { segmentIndex: number; seconds: number }[],
  since: Date,
  now = new Date(),
  version = 1,
): Promise<number> {
  return db.transaction(async (tx) => {
    const mine = and(
      eq(readingTotals.contentId, contentId),
      eq(readingTotals.userId, userId),
      eq(readingTotals.version, version),
    );
    await tx
      .insert(readingTotals)
      .values({ contentId, userId, version, lastReportAt: since })
      .onConflictDoNothing();
    const [total] = await tx
      .select()
      .from(readingTotals)
      .where(mine)
      .for("update");
    const allowed = cappedSeconds(MAX_REPORT_SECONDS, total!.lastReportAt, now);
    let longest = 0;
    for (const s of seen) {
      const seconds = Math.min(Math.max(0, Math.floor(s.seconds)), allowed);
      if (seconds === 0) continue;
      longest = Math.max(longest, seconds);
      await tx
        .insert(readingActivity)
        .values({
          contentId,
          userId,
          version,
          segmentIndex: s.segmentIndex,
          seconds,
          firstSeenAt: now,
          lastSeenAt: now,
        })
        .onConflictDoUpdate({
          target: [
            readingActivity.contentId,
            readingActivity.userId,
            readingActivity.version,
            readingActivity.segmentIndex,
          ],
          set: {
            seconds: sql`${readingActivity.seconds} + ${seconds}`,
            lastSeenAt: now,
          },
        });
    }
    if (longest > 0) {
      await tx
        .update(readingTotals)
        .set({ seconds: total!.seconds + longest, lastReportAt: now })
        .where(mine);
    }
    return longest;
  });
}

/**
 * Delete figures older than the retention period.
 * Called by: plugins/annotation-retention.ts, hourly.
 * @returns how many people's totals went.
 */
export async function purgeOldReading(now = new Date()): Promise<number> {
  if (!(RETENTION_DAYS > 0)) return 0;
  const before = new Date(now.getTime() - RETENTION_DAYS * 86_400_000);
  await db
    .delete(readingActivity)
    .where(lt(readingActivity.lastSeenAt, before));
  const gone = await db
    .delete(readingTotals)
    .where(lt(readingTotals.lastReportAt, before))
    .returning({ u: readingTotals.userId });
  return gone.length;
}
