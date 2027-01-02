/**
 * @module utils/paging
 * Offset paging for list routes: ?limit=<1-100, default 25>&offset=<n>.
 * Routes answer { rows, total } so the page can show a paginator
 * (app/composables/usePagedList.ts). Invalid values are a 400, not a clamp.
 */
import { count, type SQL } from "drizzle-orm";
import { createError, getQuery, type H3Event } from "h3";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "../db";

/** Default page size when ?limit is absent. */
export const DEFAULT_PAGE_SIZE = 25;
/** Maximum page size a caller may ask for. */
export const MAX_PAGE_SIZE = 100;

/**
 * Reads ?limit/?offset from the query, with defaults.
 * Called by: api/content/index.get.ts, api/content/received.get.ts and api/shares/inbox.get.ts.
 * @param event - the current request.
 * @throws 400 when limit is not an integer 1-100 or offset is not an integer >= 0.
 */
export function pageParams(event: H3Event): { limit: number; offset: number } {
  const q = getQuery(event);
  const limit = q.limit === undefined ? DEFAULT_PAGE_SIZE : Number(q.limit);
  const offset = q.offset === undefined ? 0 : Number(q.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw createError({
      statusCode: 400,
      statusMessage: `limit must be 1-${MAX_PAGE_SIZE}`,
    });
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw createError({
      statusCode: 400,
      statusMessage: "offset must be 0 or more",
    });
  }
  return { limit, offset };
}

/**
 * Row count for a table under a filter; `from` must carry the joins the filter needs. (async)
 * Called by: api/content/index.get.ts.
 * @param from - the Drizzle from/join expression.
 * @param where - the filter SQL, or undefined for all rows.
 */
export async function countRows(
  from: PgTable,
  where: SQL | undefined,
): Promise<number> {
  return (await db.select({ n: count() }).from(from).where(where))[0].n;
}
