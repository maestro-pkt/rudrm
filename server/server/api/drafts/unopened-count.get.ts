/**
 * @module api/drafts/unopened-count.get
 * `GET /api/drafts/unopened-count` - the drafts the caller was invited to and hasn't opened.
 * Called by: composables/useDrmEvents, for the badge on My content.
 */
import { and, count, eq, isNull } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../db";
import { draftMembers } from "../../db/schema";
import { draftUser } from "../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const [{ n }] = await db
    .select({ n: count() })
    .from(draftMembers)
    .where(and(eq(draftMembers.userId, userId), isNull(draftMembers.openedAt)));
  return { count: Number(n) };
});
