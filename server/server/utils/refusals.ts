/**
 * @module utils/refusals
 * Which refused requests are audited as "access.refused" (someone signed in was
 * told no when opening, sharing, clipping or printing), and the flood limit
 * that keeps refusals from bloating the audit log. Pure; plugins/refusals.ts
 * does the writing. The limit is in memory, per process, like the rate limits.
 */

/** What the person was trying to do. */
export type RefusedAction = "open" | "share" | "clip" | "print";

/** Where the request names the item: a body field, or the id in the path. */
export type ItemSource =
  | "contentId"
  | "licenseId"
  | "grantId"
  | "ref"
  | "printId";

const ROUTES: [RegExp, RefusedAction, ItemSource][] = [
  [/^\/api\/license$/, "open", "contentId"],
  [/^\/api\/(clip\/)?lease$/, "open", "licenseId"],
  [/^\/api\/share$/, "share", "contentId"],
  [/^\/api\/clip$/, "clip", "contentId"],
  [/^\/api\/clip\/redeem$/, "clip", "grantId"],
  [/^\/api\/print-requests$/, "print", "contentId"],
  [/^\/api\/print-requests\/[^/]+\/use$/, "print", "printId"],
];

/**
 * The audited action a request is, or undefined. Only POSTs: these routes are
 * the ones that hand out rights.
 * Called by: plugins/refusals.ts.
 * @param method - HTTP method.
 * @param path - URL path, with or without a query.
 */
export function refusedRoute(
  method: string,
  path: string,
): { action: RefusedAction; source: ItemSource } | undefined {
  if (method !== "POST") return undefined;
  const p = path.split("?")[0]!.replace(/\/+$/, "");
  // An email clip is the one clip route that names the item by reference.
  if (p === "/api/clip/read") return { action: "clip", source: "ref" };
  const found = ROUTES.find(([re]) => re.test(p));
  return found && { action: found[1], source: found[2] };
}

export const WINDOW_MS = 10 * 60_000;
/** Most refusal rows one person can add per window. */
export const PER_PERSON = 100;

/**
 * A limiter that lets one (person, what) through once per window ("record"),
 * and at most PER_PERSON different ones per person. The first one over that
 * answers "full", once, so the log can say that it stopped recording; repeats
 * and everything after answer "drop".
 * Called by: plugins/refusals.ts (one per process) and the unit test.
 */
export function refusalLimiter() {
  const people = new Map<
    string,
    { since: number; seen: Set<string>; full?: boolean }
  >();
  return (
    userId: string,
    what: string,
    now = Date.now(),
  ): "record" | "full" | "drop" => {
    let entry = people.get(userId);
    if (!entry || now - entry.since >= WINDOW_MS)
      people.set(userId, (entry = { since: now, seen: new Set() }));
    if (entry.seen.has(what)) return "drop";
    if (entry.seen.size >= PER_PERSON) {
      if (entry.full) return "drop";
      entry.full = true;
      return "full";
    }
    entry.seen.add(what);
    return "record";
  };
}
