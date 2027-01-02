/**
 * @module utils/revoke
 * The one place licenses and shares are revoked. Every path goes through
 * here: the revoke routes, policy edits (PATCH /api/content/:id) and
 * disabling a user, so each revocation gets its row, its audit entry and
 * its live SSE push the same way. Each revocation, its revocations row and
 * its audit entry commit in one transaction (threat model T-13); the SSE
 * push goes out only after that commit. lease-core re-checks access on the
 * next lease anyway; revoking here is what makes it immediate.
 */
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { db } from "../db";
import {
  clipGrants,
  content,
  licenses,
  policies,
  printRequests,
  readingPositions,
  revocations,
  shares,
} from "../db/schema";
import { getEffectiveAccess, liveShares } from "./access";
import { appendAudit, type Tx } from "./audit";
import { publish } from "./events";
import { CLIP_FLAG } from "./policy";

/** One licenses-table row (inferred from the schema). */
type LicenseRow = typeof licenses.$inferSelect;
/** One shares-table row (inferred from the schema). */
type ShareRow = typeof shares.$inferSelect;

/**
 * Revoke one license: next lease 401s, open viewers/agents get the SSE push now. (async)
 * Called by: the other functions here, api/license/[id]/revoke.post.ts and
 * api/extension-requests/[id]/decide.post.ts.
 * @param row - the license row to revoke.
 * @param actorId - who revoked it (null for system actions), for the audit row.
 * @param reason - recorded on the revocations row/audit entry.
 * @returns whether this call revoked it (false if already revoked).
 */
export async function revokeLicense(
  row: LicenseRow,
  actorId: string | null,
  reason: string,
): Promise<boolean> {
  if (row.revokedAt) return false;
  const done = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(licenses)
      .set({ revokedAt: new Date() })
      .where(and(eq(licenses.id, row.id), isNull(licenses.revokedAt)))
      .returning({ id: licenses.id });
    if (!updated) return false; // revoked concurrently
    await tx.insert(revocations).values({
      targetType: "license",
      targetId: row.id,
      revokedBy: actorId,
      reason,
    });
    await appendAudit(
      "license.revoked",
      actorId,
      row.contentId,
      {
        licenseId: row.id,
        licenseOwner: row.userId,
        reason,
      },
      tx,
    );
    return true;
  });
  if (done)
    publish(row.userId, {
      type: "revoke",
      licenseId: row.id,
      contentId: row.contentId,
    });
  return done;
}

/**
 * Revokes one share (async; same transaction/audit/SSE shape as revokeLicense).
 * Called by: reconcileContentAccess() here and api/share/[id]/revoke.post.ts.
 * @param row - the share row to revoke.
 * @param actorId - who revoked it, for the audit row.
 * @param reason - recorded on the revocations row/audit entry.
 * @returns whether this call revoked it (false if already revoked).
 */
export async function revokeShare(
  row: ShareRow,
  actorId: string,
  reason: string,
): Promise<boolean> {
  if (row.revokedAt) return false;
  return db.transaction(async (tx) => {
    // Behind the item's lock, so POST /api/share can't re-share this one meanwhile.
    await tx
      .select({ id: content.id })
      .from(content)
      .where(eq(content.id, row.contentId))
      .for("no key update");
    const [updated] = await tx
      .update(shares)
      .set({ revokedAt: new Date() })
      .where(and(eq(shares.id, row.id), isNull(shares.revokedAt)))
      .returning({ id: shares.id });
    if (!updated) return false;
    await tx.insert(revocations).values({
      targetType: "share",
      targetId: row.id,
      revokedBy: actorId,
      reason,
    });
    await appendAudit(
      "share.revoked",
      actorId,
      row.contentId,
      {
        shareId: row.id,
        sharedTo: row.sharedTo,
        reason,
      },
      tx,
    );
    return true;
  });
}

/**
 * After a content item's policy, addressing or status changed: revoke
 * every share and live license that the new state no longer allows,
 * including those whose right (View, an app's clip, sharing) was switched
 * off (threat model T-46).
 *
 * Shares first: those that no longer stand (utils/access.ts liveShares), so
 * removing a recipient also removes the shares they made, and the shares made
 * from those. Then each live license is checked against its holder's access
 * now. lease-core applies the same rules on the next lease anyway; revoking
 * here is what makes it immediate.
 * Called by: api/content/[id].patch.ts, api/content/[id].delete.ts and
 * api/share/[id]/revoke.post.ts.
 * @param contentId - the item whose access changed.
 * @param actorId - who caused the change, for audit rows.
 * @param reason - recorded on each revocation.
 * @returns the ids revoked by this call.
 */
export async function reconcileContentAccess(
  contentId: string,
  actorId: string,
  reason: string,
): Promise<{ revokedLicenses: string[]; revokedShares: string[] }> {
  const revokedLicenses: string[] = [];
  const revokedShares: string[] = [];
  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, contentId))
    .limit(1);
  if (!item) return { revokedLicenses, revokedShares };
  const now = new Date();
  const inactive = item.status !== "active";
  const rights = new Map(
    (
      await db.select().from(policies).where(eq(policies.contentId, contentId))
    ).map((p) => [p.tier, p]),
  );

  const { standing, fallen } = await liveShares(item);
  for (const s of inactive ? [...standing, ...fallen] : fallen) {
    if (await revokeShare(s, actorId, reason)) revokedShares.push(s.id);
  }

  const liveLicenses = await db
    .select({ license: licenses, clipApp: clipGrants.targetApp })
    .from(licenses)
    .leftJoin(clipGrants, eq(clipGrants.licenseId, licenses.id))
    .where(
      and(
        eq(licenses.contentId, contentId),
        isNull(licenses.revokedAt),
        gt(licenses.expiresAt, now),
      ),
    );
  for (const { license: l, clipApp } of liveLicenses) {
    const right = rights.get(l.tier);
    const allowed =
      !inactive && right?.canView && (!clipApp || right[CLIP_FLAG[clipApp]]);
    const access = allowed ? await getEffectiveAccess(item, l.userId) : null;
    if (access && access.allowedTiers.includes(l.tier)) continue;
    if (await revokeLicense(l, actorId, reason)) revokedLicenses.push(l.id);
  }
  return { revokedLicenses, revokedShares };
}

/**
 * Inside the transaction that replaces an item's content (api/content/[id]/body.put.ts): revoke
 * every live license, move or revoke the shares of paragraphs, move reading places, and decline
 * print requests made for the old text. In the same transaction so that nothing issued for the old
 * version can ever read the new one by paragraph number.
 * @param tx - the caller's transaction, holding the item's row lock.
 * @param versions - `moved` says where an old paragraph range is now, or undefined.
 * @returns the ids revoked, and `announce`, to call after the commit.
 */
export async function revokeForNewVersion(
  tx: Tx,
  contentId: string,
  actorId: string,
  versions: {
    moved: (
      start: number,
      end: number,
    ) => { start: number; end: number } | undefined;
  },
) {
  const reason = "a new version replaced the content";
  const revokedLicenses: string[] = [];
  const revokedShares: string[] = [];

  const live = await tx
    .update(licenses)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(licenses.contentId, contentId),
        isNull(licenses.revokedAt),
        gt(licenses.expiresAt, new Date()),
      ),
    )
    .returning({ id: licenses.id, userId: licenses.userId });
  for (const l of live) {
    await tx.insert(revocations).values({
      targetType: "license",
      targetId: l.id,
      revokedBy: actorId,
      reason,
    });
    await appendAudit(
      "license.revoked",
      actorId,
      contentId,
      { licenseId: l.id, licenseOwner: l.userId, reason },
      tx,
    );
    revokedLicenses.push(l.id);
  }

  // Expired shares too: an approved extension can bring one back.
  const ranged = await tx
    .select()
    .from(shares)
    .where(
      and(
        eq(shares.contentId, contentId),
        isNull(shares.revokedAt),
        eq(shares.sourceRangeKind, "range"),
      ),
    );
  for (const s of ranged) {
    const to = versions.moved(s.sourceRangeStart!, s.sourceRangeEnd!);
    if (to) {
      await tx
        .update(shares)
        .set({ sourceRangeStart: to.start, sourceRangeEnd: to.end })
        .where(eq(shares.id, s.id));
      continue;
    }
    await tx
      .update(shares)
      .set({ revokedAt: new Date() })
      .where(eq(shares.id, s.id));
    await tx.insert(revocations).values({
      targetType: "share",
      targetId: s.id,
      revokedBy: actorId,
      reason,
    });
    await appendAudit(
      "share.revoked",
      actorId,
      contentId,
      { shareId: s.id, sharedTo: s.sharedTo, reason },
      tx,
    );
    revokedShares.push(s.id);
  }

  const places = await tx
    .select()
    .from(readingPositions)
    .where(eq(readingPositions.contentId, contentId));
  for (const place of places) {
    const mine = and(
      eq(readingPositions.contentId, contentId),
      eq(readingPositions.userId, place.userId),
    );
    const to = versions.moved(place.segmentIndex, place.segmentIndex);
    if (to)
      await tx
        .update(readingPositions)
        .set({ segmentIndex: to.start })
        .where(mine);
    else await tx.delete(readingPositions).where(mine);
  }

  await tx
    .update(printRequests)
    .set({ status: "declined", decidedBy: actorId, decidedAt: new Date() })
    .where(
      and(
        eq(printRequests.contentId, contentId),
        inArray(printRequests.status, ["pending", "approved"]),
      ),
    );

  return {
    revokedLicenses,
    revokedShares,
    announce: () => {
      for (const l of live)
        publish(l.userId, { type: "revoke", licenseId: l.id, contentId });
    },
  };
}

/**
 * Disabling a user: every live license they hold, on any item. (async)
 * Called by: api/admin/users/[id].patch.ts and api/admin/users/[id].delete.ts.
 * @param userId - the disabled user.
 * @param actorId - who disabled them, for audit rows.
 * @param reason - recorded on each revocation.
 * @returns the license ids revoked by this call.
 */
export async function revokeUserLicenses(
  userId: string,
  actorId: string,
  reason: string,
): Promise<string[]> {
  const live = await db
    .select()
    .from(licenses)
    .where(
      and(
        eq(licenses.userId, userId),
        isNull(licenses.revokedAt),
        gt(licenses.expiresAt, new Date()),
      ),
    );
  const out: string[] = [];
  for (const l of live)
    if (await revokeLicense(l, actorId, reason)) out.push(l.id);
  return out;
}

/**
 * What follows from a person being disabled for what they shared: on each item they shared, the
 * shares that no longer stand (theirs, and those made from them) and the licenses that rested on
 * them are revoked, so enabling the person again doesn't bring them back. (async)
 * Called by: api/admin/users/[id].patch.ts and api/admin/users/[id].delete.ts.
 * @param userId - the disabled person.
 * @param actorId - who disabled them, for audit rows.
 * @param reason - recorded on each revocation.
 * @returns the ids revoked by this call.
 */
export async function reconcileSharesBy(
  userId: string,
  actorId: string,
  reason: string,
): Promise<{ revokedLicenses: string[]; revokedShares: string[] }> {
  const items = await db
    .selectDistinct({ id: shares.contentId })
    .from(shares)
    .where(and(eq(shares.sharedBy, userId), isNull(shares.revokedAt)));
  const revokedLicenses: string[] = [];
  const revokedShares: string[] = [];
  for (const item of items) {
    const done = await reconcileContentAccess(item.id, actorId, reason);
    revokedLicenses.push(...done.revokedLicenses);
    revokedShares.push(...done.revokedShares);
  }
  return { revokedLicenses, revokedShares };
}

/**
 * Retiring a device: its Tier E licenses and the clip licenses it redeemed. (async)
 * Called by: api/admin/devices/[id]/retire.post.ts, and admitAtOnce() in utils/enrollment.ts.
 * @param deviceId - the retired device.
 * @param actorId - who retired it (null for system actions).
 * @param reason - recorded on each revocation.
 * @returns the license ids revoked by this call.
 */
export async function revokeDeviceLicenses(
  deviceId: string,
  actorId: string | null,
  reason: string,
): Promise<string[]> {
  const clipLicenseIds = (
    await db
      .select({ id: clipGrants.licenseId })
      .from(clipGrants)
      .where(eq(clipGrants.redeemedByDeviceId, deviceId))
  )
    .map((r) => r.id)
    .filter((id): id is string => !!id);
  const live = await db
    .select()
    .from(licenses)
    .where(
      and(
        isNull(licenses.revokedAt),
        gt(licenses.expiresAt, new Date()),
        clipLicenseIds.length
          ? inArray(licenses.id, [
              ...clipLicenseIds,
              ...(await attestedIds(deviceId)),
            ])
          : inArray(licenses.id, await attestedIds(deviceId)),
      ),
    );
  const out: string[] = [];
  for (const l of live)
    if (await revokeLicense(l, actorId, reason)) out.push(l.id);
  return out;
}

/**
 * License ids whose attested_device_id is `deviceId` (a sentinel when none, since inArray needs a
 * non-empty list).
 * Called by: revokeDeviceLicenses().
 */
async function attestedIds(deviceId: string): Promise<string[]> {
  const rows = await db
    .select({ id: licenses.id })
    .from(licenses)
    .where(eq(licenses.attestedDeviceId, deviceId));
  // inArray() needs a non-empty list.
  return rows.length
    ? rows.map((r) => r.id)
    : ["00000000-0000-0000-0000-000000000000"];
}
