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
import { clipGrants, content, licenses, policies, revocations, shares } from "../db/schema";
import { getEffectiveAccess, type EffectiveAccess } from "./access";
import { appendAudit } from "./audit";
import { publish } from "./events";
import { extendedShareIds } from "./extensions.ts";
import { CLIP_FLAG } from "./policy";

/** One licenses-table row (inferred from the schema). */
type LicenseRow = typeof licenses.$inferSelect;
/** One shares-table row (inferred from the schema). */
type ShareRow = typeof shares.$inferSelect;
/** One tier's rights on an item. */
type PolicyRow = typeof policies.$inferSelect;

/**
 * Revoke one license: next lease 401s, open viewers/agents get the SSE push now. (async)
 * @param row - the license row to revoke.
 * @param actorId - who revoked it (null for system actions), for the audit row.
 * @param reason - recorded on the revocations row/audit entry.
 * @returns whether this call revoked it (false if already revoked).
 */
export async function revokeLicense(row: LicenseRow, actorId: string | null, reason: string): Promise<boolean> {
  if (row.revokedAt) return false;
  const done = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(licenses)
      .set({ revokedAt: new Date() })
      .where(and(eq(licenses.id, row.id), isNull(licenses.revokedAt)))
      .returning({ id: licenses.id });
    if (!updated) return false; // revoked concurrently
    await tx.insert(revocations).values({ targetType: "license", targetId: row.id, revokedBy: actorId, reason });
    await appendAudit("license.revoked", actorId, row.contentId, {
      licenseId: row.id,
      licenseOwner: row.userId,
      reason,
    }, tx);
    return true;
  });
  if (done) publish(row.userId, { type: "revoke", licenseId: row.id, contentId: row.contentId });
  return done;
}

/**
 * Revokes one share (async; same transaction/audit/SSE shape as revokeLicense).
 * @param row - the share row to revoke.
 * @param actorId - who revoked it, for the audit row.
 * @param reason - recorded on the revocations row/audit entry.
 * @returns whether this call revoked it (false if already revoked).
 */
export async function revokeShare(row: ShareRow, actorId: string, reason: string): Promise<boolean> {
  if (row.revokedAt) return false;
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(shares)
      .set({ revokedAt: new Date() })
      .where(and(eq(shares.id, row.id), isNull(shares.revokedAt)))
      .returning({ id: shares.id });
    if (!updated) return false;
    await tx.insert(revocations).values({ targetType: "share", targetId: row.id, revokedBy: actorId, reason });
    await appendAudit("share.revoked", actorId, row.contentId, {
      shareId: row.id,
      sharedTo: row.sharedTo,
      reason,
    }, tx);
    return true;
  });
}

/**
 * Whether a share's sharer could make it again today: they still hold its tier,
 * over at least its range and time, and the tier still lets people share that
 * much (the rules POST /api/share applies). The creator's own shares don't end
 * with the sharing right: that right is about what other people may pass on.
 */
function sharerCanStillGive(share: ShareRow, sharer: EffectiveAccess | null, right: PolicyRow | undefined): boolean {
  if (!sharer?.allowedTiers.includes(share.tier)) return false;
  if (sharer.via === "creator") return true;
  const whole = share.sourceRangeKind === "whole";
  if (!(whole ? right?.canShareWhole : right?.canShare)) return false;
  if (sharer.shareNotAfter && share.notAfter > sharer.shareNotAfter) return false;
  const held = sharer.shareRange;
  if (held?.kind !== "range") return true;
  return !whole && share.sourceRangeStart! >= held.startIndex && share.sourceRangeEnd! <= held.endIndex;
}

/**
 * After a content item's policy, addressing or status changed: revoke
 * every share and live license that the new state no longer allows,
 * including those whose right (View, an app's clip, sharing) was switched
 * off (threat model T-46).
 *
 * Shares first, to a fixed point: a share is only as good as its sharer's
 * own access (CLAUDE.md "A Share can never be broader than its source"),
 * so removing a recipient also removes the shares they made, and the
 * shares made from those. Then each live license is checked against its
 * holder's access now. lease-core re-checks the holder's side of this on the
 * next lease anyway; revoking here is what makes it immediate.
 * @param contentId - the item whose access changed.
 * @param actorId - who caused the change, for audit rows.
 * @param reason - recorded on each revocation.
 */
export async function reconcileContentAccess(
  contentId: string,
  actorId: string,
  reason: string,
): Promise<{ revokedLicenses: string[]; revokedShares: string[] }> {
  const revokedLicenses: string[] = [];
  const revokedShares: string[] = [];
  const [item] = await db.select().from(content).where(eq(content.id, contentId)).limit(1);
  if (!item) return { revokedLicenses, revokedShares };
  const now = new Date();
  const inactive = item.status !== "active";
  const rights = new Map(
    (await db.select().from(policies).where(eq(policies.contentId, contentId))).map((p) => [p.tier, p]),
  );

  for (;;) {
    const live = await db
      .select()
      .from(shares)
      .where(and(eq(shares.contentId, contentId), isNull(shares.revokedAt), gt(shares.notAfter, now)));
    let changed = false;
    // A share the creator extended (an approved extension request) is the
    // creator's own grant from then on, so it no longer hangs on its
    // sharer's access - only on the item and its tiers.
    const extended = await extendedShareIds(contentId);
    for (const s of live) {
      const ok =
        !inactive &&
        item.allowedTiers.includes(s.tier) &&
        (extended.has(s.id) || sharerCanStillGive(s, await getEffectiveAccess(item, s.sharedBy), rights.get(s.tier)));
      if (!ok && (await revokeShare(s, actorId, reason))) {
        revokedShares.push(s.id);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const liveLicenses = await db
    .select({ license: licenses, clipApp: clipGrants.targetApp })
    .from(licenses)
    .leftJoin(clipGrants, eq(clipGrants.licenseId, licenses.id))
    .where(and(eq(licenses.contentId, contentId), isNull(licenses.revokedAt), gt(licenses.expiresAt, now)));
  for (const { license: l, clipApp } of liveLicenses) {
    const right = rights.get(l.tier);
    const allowed = !inactive && right?.canView && (!clipApp || right[CLIP_FLAG[clipApp]]);
    const access = allowed ? await getEffectiveAccess(item, l.userId) : null;
    if (access && access.allowedTiers.includes(l.tier)) continue;
    if (await revokeLicense(l, actorId, reason)) revokedLicenses.push(l.id);
  }
  return { revokedLicenses, revokedShares };
}

/**
 * Disabling a user: every live license they hold, on any item. (async)
 * @param userId - the disabled user.
 * @param actorId - who disabled them, for audit rows.
 * @param reason - recorded on each revocation.
 * @returns the license ids revoked by this call.
 */
export async function revokeUserLicenses(userId: string, actorId: string, reason: string): Promise<string[]> {
  const live = await db
    .select()
    .from(licenses)
    .where(and(eq(licenses.userId, userId), isNull(licenses.revokedAt), gt(licenses.expiresAt, new Date())));
  const out: string[] = [];
  for (const l of live) if (await revokeLicense(l, actorId, reason)) out.push(l.id);
  return out;
}

/**
 * Retiring a device: its Tier E licenses and the clip licenses it redeemed. (async)
 * @param deviceId - the retired device.
 * @param actorId - who retired it (null for system actions).
 * @param reason - recorded on each revocation.
 * @returns the license ids revoked by this call.
 */
export async function revokeDeviceLicenses(deviceId: string, actorId: string | null, reason: string): Promise<string[]> {
  const clipLicenseIds = (
    await db.select({ id: clipGrants.licenseId }).from(clipGrants).where(eq(clipGrants.redeemedByDeviceId, deviceId))
  ).map((r) => r.id).filter((id): id is string => !!id);
  const live = await db
    .select()
    .from(licenses)
    .where(and(
      isNull(licenses.revokedAt),
      gt(licenses.expiresAt, new Date()),
      clipLicenseIds.length
        ? inArray(licenses.id, [...clipLicenseIds, ...(await attestedIds(deviceId))])
        : inArray(licenses.id, await attestedIds(deviceId)),
    ));
  const out: string[] = [];
  for (const l of live) if (await revokeLicense(l, actorId, reason)) out.push(l.id);
  return out;
}

/** License ids whose attested_device_id is `deviceId` (a sentinel when none, since inArray needs a non-empty list). */
async function attestedIds(deviceId: string): Promise<string[]> {
  const rows = await db.select({ id: licenses.id }).from(licenses).where(eq(licenses.attestedDeviceId, deviceId));
  // inArray() needs a non-empty list.
  return rows.length ? rows.map((r) => r.id) : ["00000000-0000-0000-0000-000000000000"];
}
