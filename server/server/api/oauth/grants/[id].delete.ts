/**
 * @module api/oauth/grants/[id].delete
 * DELETE /api/oauth/grants/:id - withdraw a service's permission. Its next call is refused.
 */
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam } from "h3";
import { db } from "../../../db";
import { oauthGrants } from "../../../db/schema";
import { requireUser } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { endGrant } from "../../../utils/oauth";

export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const [grant] = await db
    .select()
    .from(oauthGrants)
    .where(and(eq(oauthGrants.id, id), eq(oauthGrants.userId, caller.userId)));
  if (!grant)
    throw createError({ statusCode: 404, statusMessage: "not found" });
  await endGrant(grant, caller.userId, "withdrawn by the person");
  return { id, revoked: true };
});
