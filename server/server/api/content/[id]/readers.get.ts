import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import { content } from "../../../db/schema";
import { requireUser } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { readersOf } from "../../../utils/readers";
import { readTracking } from "../../../utils/reading";

/**
 * @module api/content/[id]/readers.get
 * GET /api/content/:id/readers - who has opened the item and what they had on
 * screen, including those who never opened it. The creator only: not even an
 * administrator.
 *
 * Called by: load() in app/pages/content/[id].vue, scripts and the MCP server.
 * @returns `{ tracking, readers }` (utils/readers.ts).
 * @throws 401, 403 not the creator, 404 unknown or deleted.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const [item] = await db
    .select()
    .from(content)
    .where(eq(content.id, id))
    .limit(1);
  if (!item || item.deletedAt)
    throw createError({ statusCode: 404, statusMessage: "not found" });
  if (item.createdBy !== caller.userId) {
    throw createError({
      statusCode: 403,
      statusMessage: "only the content creator can see who has read it",
    });
  }
  return { tracking: readTracking(), readers: await readersOf(item) };
});
