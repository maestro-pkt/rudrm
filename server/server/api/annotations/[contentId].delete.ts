import { defineEventHandler, getRouterParam } from "h3";
import { deleteLayer } from "../../utils/annotations";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";

/**
 * @module api/annotations/[contentId].delete
 * DELETE /api/annotations/:contentId - deletes all of the caller's own
 * annotations on an item. Needs no lease: people can erase their notes after
 * their access has ended.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  return { deleted: await deleteLayer(assertUuid(getRouterParam(event, "contentId"), "contentId"), caller.userId) };
});
