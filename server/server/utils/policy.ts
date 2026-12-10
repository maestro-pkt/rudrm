export const TIERS = ["E", "D"] as const;
export type Tier = (typeof TIERS)[number];

export function isTier(value: unknown): value is Tier {
  return value === "E" || value === "D";
}

export interface PolicyWindow {
  notBefore: Date;
  notAfter: Date;
  leaseTtlDefaultSeconds: number;
  maxOfflineGraceSeconds: number;
  allowedTiers: Tier[];
}

// Window/TTL/tier validation shared by content creation and (later) policy
// edits. Throws on the first violation - callers should catch and turn it
// into a 400.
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
  if (input.leaseTtlDefaultSeconds < 60 || input.leaseTtlDefaultSeconds > 3600) {
    throw new Error("leaseTtlDefaultSeconds must be between 60 and 3600 (1-60 minutes)");
  }
  if (input.maxOfflineGraceSeconds < 0) {
    throw new Error("maxOfflineGraceSeconds must be >= 0");
  }
  if (input.allowedTiers.length === 0 || !input.allowedTiers.every(isTier)) {
    throw new Error("allowedTiers must be a non-empty subset of [E, D]");
  }
}

// A recipient's (or a Share's) tiers/TTL must never exceed the item's own
// superset - see CLAUDE.md "Addressing is distinct from sharing".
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

export function validateLeaseTtlOverride(
  seconds: number | undefined,
  itemDefault: number,
): number {
  if (seconds === undefined) return itemDefault;
  if (seconds < 60 || seconds > 3600) {
    throw new Error("leaseTtlOverrideSeconds must be between 60 and 3600 (1-60 minutes)");
  }
  return seconds;
}
