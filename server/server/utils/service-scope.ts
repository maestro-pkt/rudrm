/**
 * @module utils/service-scope
 * The only API routes a service's access token reaches, and the scope each needs. A route that
 * isn't here is closed to services, so a new route is closed until someone adds it.
 * Used by: utils/oauth.ts.
 */
import type { Scope } from "../../shared/oauth.ts";

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Any scope that works on items may also see their metadata. */
const ITEMS: Scope[] = [
  "content:submit",
  "content:change",
  "content:revoke",
  "readers:read",
];
const ROUTES: [string, RegExp, Scope[]][] = [
  ["POST", /^\/api\/recipients\/check$/, ["recipients:check"]],
  ["POST", /^\/api\/content$/, ["content:submit"]],
  ["GET", /^\/api\/content$/, ITEMS],
  ["GET", new RegExp(`^/api/content/${ID}$`, "i"), ITEMS],
  // Which of the two a PATCH needs depends on its body; the route decides.
  [
    "PATCH",
    new RegExp(`^/api/content/${ID}$`, "i"),
    ["content:change", "content:revoke"],
  ],
  ["PUT", new RegExp(`^/api/content/${ID}/body$`, "i"), ["content:change"]],
  ["GET", new RegExp(`^/api/content/${ID}/readers$`, "i"), ["readers:read"]],
];

/** The scopes, any one of which opens this route to a service; undefined: none does. */
export function scopesFor(method: string, path: string): Scope[] | undefined {
  return ROUTES.find(([m, p]) => m === method && p.test(path))?.[2];
}
