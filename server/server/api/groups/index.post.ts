/**
 * @module api/groups/index.post
 * POST /api/groups `{ name, members }` - a new group of the caller's. User cert with canCreate.
 * Called by: app/pages/groups.vue.
 * @returns the group, as GET lists it.
 * @throws 400 (name, a member, too many groups), 401, 403, 409 (name in use).
 */
import { count, eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { recipientGroupMembers, recipientGroups, users } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import {
  groupName,
  listGroups,
  MAX_GROUPS,
  memberIds,
} from "../../utils/groups";

export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const [me] = await db
    .select({ canCreate: users.canCreate })
    .from(users)
    .where(eq(users.id, caller.userId))
    .limit(1);
  if (!me?.canCreate)
    throw createError({
      statusCode: 403,
      statusMessage: "you don't have permission to create content",
    });

  const body = await readBody<{ name?: unknown; members?: unknown }>(event);
  const name = groupName(body?.name);
  const ids = await memberIds(caller.userId, body?.members ?? []);
  const [{ n }] = await db
    .select({ n: count() })
    .from(recipientGroups)
    .where(eq(recipientGroups.ownerId, caller.userId));
  if (Number(n) >= MAX_GROUPS)
    throw createError({
      statusCode: 400,
      statusMessage: `you already have ${MAX_GROUPS} groups`,
    });

  const id = await db
    .transaction(async (tx) => {
      const [group] = await tx
        .insert(recipientGroups)
        .values({ ownerId: caller.userId, name })
        .returning();
      if (ids.length)
        await tx
          .insert(recipientGroupMembers)
          .values(ids.map((userId) => ({ groupId: group.id, userId })));
      await appendAudit(
        "group.created",
        caller.userId,
        null,
        { groupId: group.id, memberCount: ids.length },
        tx,
      );
      return group.id;
    })
    .catch((err) => {
      if ((err?.cause?.code ?? err?.code) === "23505") {
        throw createError({
          statusCode: 409,
          statusMessage: "you already have a group with that name",
        });
      }
      throw err;
    });
  return (await listGroups(caller.userId, id))[0];
});
