/**
 * @module utils/policy-form
 * Form-conversion layer for the creator console's rules + recipients editor,
 * shared by "New item" (content/new) and the item policy page
 * (content/[id]): the same component state (RulesForm/RecipientRow) is
 * created from GET /api/content/:id (describeContent, rulesFromMeta,
 * recipientsFromMeta), validated locally (rulesProblems), and sent back as
 * POST /api/content / PATCH /api/content/:id bodies (rulesBody). Times are
 * minutes in the form and seconds on the wire. Validation here is only a
 * pre-send check, shown beside the form: server/utils/policy.ts decides, and
 * checks everything again. Keep the two in sync when adding rights fields.
 */
// The rules + recipients form shared by "New item" and the item page, and
// its conversion to and from the API's shape (POST /api/content,
// GET/PATCH /api/content/:id). Times are minutes in the form, seconds on
// the wire.
/** How strongly a device protects what it shows: E is enforced, D only deters. */
export type Tier = "E" | "D";
/**
 * "12 paragraphs and 2 images", from GET /api/content/:id segments.
 * Called by: pages/content/[id].vue.
 * @param meta - the item, from GET /api/content/:id
 */
export function describeContent(meta: {
  contentType: string;
  segments: { kind: string; blockIndex?: number | null }[];
  imageWidth?: number | null;
  imageHeight?: number | null;
}) {
  if (meta.contentType === "image")
    return `Image, ${meta.imageWidth} by ${meta.imageHeight} pixels`;
  if (meta.contentType === "text")
    return `${meta.segments.length} paragraphs of text`;
  const text = meta.segments.filter((s) => s.kind === "rich_text").length;
  const images = new Set(
    meta.segments
      .filter((s) => s.kind === "image_tile")
      .map((s) => s.blockIndex),
  ).size;
  const parts = [];
  if (text) parts.push(`${text} paragraph${text === 1 ? "" : "s"}`);
  if (images) parts.push(`${images} image${images === 1 ? "" : "s"}`);
  return `Document: ${parts.join(" and ")}`;
}

/** The order tiers are listed and stored in. */
export const TIER_ORDER: Tier[] = ["E", "D"];
/** What each tier is called on screen. */
export const TIER_NAMES: Record<Tier, string> = {
  E: "Managed device (Tier E)",
  D: "Any browser (Tier D)",
};
/** A line about each tier, under its checkbox in RulesEditor.vue. */
export const TIER_HELP: Record<Tier, string> = {
  E: "Windows with the RUDRM agent. Screenshots and recording are blocked.",
  D: "Chrome or Edge with nothing installed. Watermarked and copy-blocked, but screenshots can't be stopped.",
};

/** What people may do with an item on one tier. */
export interface Rights {
  canView: boolean;
  canClipWord: boolean;
  canClipPpt: boolean;
  canClipOutlook: boolean;
  canShare: boolean;
  canShareWhole: boolean;
  canRequestPrint: boolean;
  canAnnotate: boolean;
}
/** The rows of the rights table in RulesEditor.vue, in order. */
export const RIGHT_LABELS: [keyof Rights, string][] = [
  ["canView", "View"],
  ["canClipWord", "Copy to Word"],
  ["canClipPpt", "Copy to PowerPoint"],
  ["canClipOutlook", "Copy to Outlook"],
  ["canShare", "Share a part"],
  ["canShareWhole", "Share all of it"],
  ["canRequestPrint", "Ask to print"],
  ["canAnnotate", "Annotate"],
];

/** What RulesEditor.vue edits. */
export interface RulesForm {
  notBefore: Date;
  notAfter: Date;
  leaseTtlMinutes: number;
  offlineGraceMinutes: number;
  allowedTiers: Tier[];
  rights: Record<Tier, Rights>;
}

/** One person in RecipientsEditor.vue. */
export interface RecipientRow {
  email: string;
  displayName: string;
  allowedTiers: Tier[];
  ttlMinutes: number | null; // null: the item's default
}

/**
 * What a new item allows: viewing, and annotating, which is private to the viewer.
 * Called by: defaultRules() and rulesFromMeta().
 */
const startRights = (): Rights => ({
  canView: true,
  canClipWord: false,
  canClipPpt: false,
  canClipOutlook: false,
  canShare: false,
  canShareWhole: false,
  canRequestPrint: false,
  canAnnotate: true,
});

/**
 * The form for a new item: viewable from now for 30 days, on both tiers, with a 10 minute key
 * lifetime.
 * Called by: pages/content/new.vue.
 */
export function defaultRules(): RulesForm {
  const now = new Date();
  now.setSeconds(0, 0);
  return {
    notBefore: now,
    notAfter: new Date(now.getTime() + 30 * 24 * 3600e3),
    leaseTtlMinutes: 10,
    offlineGraceMinutes: 0,
    allowedTiers: ["E", "D"],
    rights: { E: startRights(), D: startRights() },
  };
}

/**
 * The form for an existing item. A tier without a policy row gets the starting rights, so turning
 * it on later has something to show.
 * Called by: pages/content/[id].vue, when it loads or discards.
 * @param meta - the item, from GET /api/content/:id
 */
export function rulesFromMeta(meta: any): RulesForm {
  const rights = { E: startRights(), D: startRights() } as Record<Tier, Rights>;
  for (const p of meta.policies ?? []) {
    rights[p.tier as Tier] = {
      canView: p.canView,
      canClipWord: p.canClipWord,
      canClipPpt: p.canClipPpt,
      canClipOutlook: p.canClipOutlook,
      canShare: p.canShare,
      canShareWhole: p.canShareWhole,
      canRequestPrint: !!p.canRequestPrint,
      canAnnotate: p.canAnnotate ?? true,
    };
  }
  return {
    notBefore: new Date(meta.notBefore),
    notAfter: new Date(meta.notAfter),
    leaseTtlMinutes: Math.round(meta.leaseTtlDefaultSeconds / 60),
    offlineGraceMinutes: Math.round((meta.maxOfflineGraceSeconds ?? 0) / 60),
    allowedTiers: TIER_ORDER.filter((t) => meta.allowedTiers.includes(t)),
    rights,
  };
}

/**
 * The people table for an existing item. An override equal to the item's default shows as
 * "default".
 * Called by: pages/content/[id].vue, when it loads or discards.
 * @param meta - the item, from GET /api/content/:id
 */
export function recipientsFromMeta(meta: any): RecipientRow[] {
  return (meta.recipients ?? []).map((r: any) => ({
    email: r.email,
    displayName: r.displayName,
    allowedTiers: TIER_ORDER.filter((t) => r.allowedTiers.includes(t)),
    ttlMinutes:
      r.leaseTtlOverrideSeconds == null ||
      r.leaseTtlOverrideSeconds === meta.leaseTtlDefaultSeconds
        ? null
        : Math.round(r.leaseTtlOverrideSeconds / 60),
  }));
}

/**
 * Fields shared by create and PATCH.
 * Tiers the item no longer allows are dropped from each person here.
 * Called by: pages/content/new.vue and pages/content/[id].vue, on submit.
 * @param r - the rules form
 * @param recipients - the people table
 */
export function rulesBody(r: RulesForm, recipients: RecipientRow[]) {
  return {
    notBefore: r.notBefore.toISOString(),
    notAfter: r.notAfter.toISOString(),
    leaseTtlDefaultSeconds: r.leaseTtlMinutes * 60,
    maxOfflineGraceSeconds: r.offlineGraceMinutes * 60,
    allowedTiers: r.allowedTiers,
    policies: r.allowedTiers.map((tier) => ({ tier, ...r.rights[tier] })),
    recipients: recipients.map((x) => ({
      email: x.email,
      allowedTiers: x.allowedTiers.filter((t) => r.allowedTiers.includes(t)),
      ...(x.ttlMinutes == null
        ? {}
        : { leaseTtlOverrideSeconds: x.ttlMinutes * 60 }),
    })),
  };
}

/**
 * Problems to fix before sending, in the order a person meets them.
 * Called by: pages/content/new.vue and pages/content/[id].vue, on every edit.
 * @param r - the rules form
 * @param recipients - the people table
 * @returns a sentence for each problem; empty when the form can be sent
 */
export function rulesProblems(
  r: RulesForm,
  recipients: RecipientRow[],
): string[] {
  const out: string[] = [];
  if (!(r.notAfter > r.notBefore))
    out.push("The end of the viewing window must be after its start.");
  if (r.allowedTiers.length === 0)
    out.push("Choose at least one kind of device.");
  if (!(r.leaseTtlMinutes >= 1 && r.leaseTtlMinutes <= 60))
    out.push("Key lifetime must be 1 to 60 minutes.");
  for (const x of recipients) {
    if (!x.allowedTiers.some((t) => r.allowedTiers.includes(t))) {
      out.push(`${x.displayName || x.email} has no allowed device kind left.`);
    }
  }
  return out;
}
