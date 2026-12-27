/**
 * @module api/drafts/[id].get
 * `GET /api/drafts/:id` - the draft's merged state and its members. Owner and members only (404).
 * Called by: utils/draft-sync.ts, when it opens and after each reconnect.
 */
import { defineEventHandler, getRouterParam } from "h3";
import { draftMembersOf, draftUser, findDraft, openState } from "../../utils/drafts";

export default defineEventHandler(async (event) => {
  const userId = draftUser(event);
  const row = await findDraft(getRouterParam(event, "id")!, userId);
  return {
    id: row.id,
    title: row.title,
    isOwner: row.ownerId === userId,
    members: await draftMembersOf(row.id),
    state: (await openState(row)).toString("base64"),
  };
});
