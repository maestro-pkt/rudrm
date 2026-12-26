/**
 * @module utils/policy
 * Window/TTL/tier validation shared by content creation (api/content.post.ts)
 * and policy edits (api/content/[id].patch.ts), so the two can't drift.
 * A recipient's (or a Share's) tiers/TTL must never exceed the item's own
 * superset (addressing is distinct from sharing). Validators throw plain
 * Errors on the first violation; callers turn them into a 400.
 */

/** The endpoint tiers: E (enforced, managed device) and D (deterrence, any browser). */
export const TIERS = ["E", "D"] as const;
/** One endpoint tier. */
export type Tier = (typeof TIERS)[number];

/**
 * Whether `value` is a tier ("E" or "D").
 * Called by: the validators here, api/content.post.ts and api/content/[id].patch.ts.
 * @param value - untrusted input.
 */
export function isTier(value: unknown): value is Tier {
  return value === "E" || value === "D";
}

/** The apps a clip can go to. */
export type ClipApp = "word" | "ppt" | "outlook";

/** The `policies` column that allows each app. */
export const CLIP_FLAG = { word: "canClipWord", ppt: "canClipPpt", outlook: "canClipOutlook" } as const;

/** An item's window and defaults: valid from `notBefore` to `notAfter`, default lease TTL, offline grace, and the tier superset. */
export interface PolicyWindow {
  notBefore: Date;
  notAfter: Date;
  leaseTtlDefaultSeconds: number;
  maxOfflineGraceSeconds: number;
  allowedTiers: Tier[];
}

/**
 * Whether a value from a request body is a whole number from `min` to `max`. A string such as
 * "abc" compares as neither below nor above, so a range check alone lets it through.
 * Called by: validatePolicyWindow() and validateLeaseTtlOverride().
 */
function isWholeIn(value: unknown, min: number, max: number): boolean {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

/**
 * Window/TTL/tier validation shared by content creation and policy edits. Throws on the first
 * violation - callers catch it and turn it into a 400.
 * Called by: api/content.post.ts and api/content/[id].patch.ts.
 * @param input - the merged window/TTL/tier fields to check.
 * @throws Error when dates are invalid/out of order, TTL outside 60-3600 s, grace negative, or tiers empty/invalid.
 */
export function validatePolicyWindow(input: PolicyWindow): void {
  if (!(input.notBefore instanceof Date) || Number.isNaN(input.notBefore.getTime())) {
    throw new Error("notBefore must be a valid date");
  }
  if (!(input.notAfter instanceof Date) || Number.isNaN(input.notAfter.getTime())) {
    throw new Error("notAfter must be a valid date");
  }
  if (input.notAfter <= input.notBefore) {
    throw new Error("notAfter must be after notBefore");
  }
  // plan.md §3: leaseTtl default 10 min, range 1-60 min.
  if (!isWholeIn(input.leaseTtlDefaultSeconds, 60, 3600)) {
    throw new Error("leaseTtlDefaultSeconds must be between 60 and 3600 (1-60 minutes)");
  }
  // The column is a 32-bit integer.
  if (!isWholeIn(input.maxOfflineGraceSeconds, 0, 2_147_483_647)) {
    throw new Error("maxOfflineGraceSeconds must be a whole number >= 0");
  }
  if (input.allowedTiers.length === 0 || !input.allowedTiers.every(isTier)) {
    throw new Error("allowedTiers must be a non-empty subset of [E, D]");
  }
}

/**
 * A recipient's (or a Share's) tiers/TTL must never exceed the item's own
 * superset - see CLAUDE.md "Addressing is distinct from sharing".
 * Called by: api/content.post.ts and api/content/[id].patch.ts, for each recipient.
 * @param tiers - the tiers being granted.
 * @param itemAllowedTiers - the item's tier superset.
 * @param label - names the grant in error messages (e.g. a recipient email).
 * @throws Error when `tiers` is empty, invalid, or outside the superset.
 */
export function validateSubsetTiers(tiers: Tier[], itemAllowedTiers: Tier[], label: string): void {
  if (tiers.length === 0 || !tiers.every(isTier)) {
    throw new Error(`${label}: allowedTiers must be a non-empty subset of [E, D]`);
  }
  for (const t of tiers) {
    if (!itemAllowedTiers.includes(t)) {
      throw new Error(`${label}: tier ${t} is not in the item's allowedTiers`);
    }
  }
}

/**
 * A per-recipient lease TTL override: undefined falls back to the item default.
 * Called by: api/content.post.ts, for each recipient.
 * @param seconds - the requested override, or undefined.
 * @param itemDefault - the item's default lease TTL (seconds).
 * @returns the effective TTL in seconds.
 * @throws Error when an override is outside 60-3600 s (1-60 minutes).
 */
export function validateLeaseTtlOverride(
  seconds: number | undefined,
  itemDefault: number,
): number {
  if (seconds === undefined) return itemDefault;
  if (!isWholeIn(seconds, 60, 3600)) {
    throw new Error("leaseTtlOverrideSeconds must be between 60 and 3600 (1-60 minutes)");
  }
  return seconds;
}
