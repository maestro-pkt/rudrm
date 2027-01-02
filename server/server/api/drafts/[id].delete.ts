/**
 * @module api/drafts/[id].delete
 * `DELETE /api/drafts/:id` - the owner throws a draft away. Its members' pages are told.
 */
import { eq } from "drizzle-orm";
import { defineEventHandler, getRouterParam } from "h3";
import { db } from "../../db";
import { drafts } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { draftEveryone, draftUser, findDraft } from "../../utils/drafts";
import { publish } from "../../utils/events";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const row = await findDraft(getRouterParam(event, "id")!, userId, true);
  const people = await draftEveryone(row.id, row.ownerId);
  await db.transaction(async (tx) => {
    await tx.delete(drafts).where(eq(drafts.id, row.id)); // members go with it
    await appendAudit("draft.deleted", userId, null, { draftId: row.id }, tx);
  });
  for (const p of people)
    publish(p, { type: "draft", draftId: row.id, gone: true });
  return { deleted: true };
});
