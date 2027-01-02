/**
 * @module api/groups/[id].patch
 * PATCH /api/groups/:id `{ name?, members? }` - rename a group or replace who is on it. Items
 * already sent are not changed. Owner only: anyone else gets 404.
 * Called by: app/pages/groups.vue.
 * @returns the group, as GET lists it.
 * @throws 400, 401, 404, 409 (name in use).
 */
import { and, eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../db";
import { recipientGroupMembers, recipientGroups } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import { groupName, listGroups, memberIds } from "../../utils/groups";
import { assertUuid } from "../../utils/ids";

export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body =
    (await readBody<{ name?: unknown; members?: unknown }>(event)) ?? {};
  const mine = and(
    eq(recipientGroups.id, id),
    eq(recipientGroups.ownerId, caller.userId),
  );
  const [group] = await db.select().from(recipientGroups).where(mine).limit(1);
  if (!group)
    throw createError({ statusCode: 404, statusMessage: "not found" });
  if (body.name === undefined && body.members === undefined) {
    throw createError({ statusCode: 400, statusMessage: "nothing to change" });
  }
  const name = body.name === undefined ? group.name : groupName(body.name);
  const current = await db
    .select({ userId: recipientGroupMembers.userId })
    .from(recipientGroupMembers)
    .where(eq(recipientGroupMembers.groupId, id));
  const ids =
    body.members === undefined
      ? undefined
      : await memberIds(
          caller.userId,
          body.members,
          new Set(current.map((m) => m.userId)),
        );

  await db
    .transaction(async (tx) => {
      await tx
        .update(recipientGroups)
        .set({ name, updatedAt: new Date() })
        .where(mine);
      if (ids) {
        await tx
          .delete(recipientGroupMembers)
          .where(eq(recipientGroupMembers.groupId, id));
        if (ids.length)
          await tx
            .insert(recipientGroupMembers)
            .values(ids.map((userId) => ({ groupId: id, userId })));
      }
      await appendAudit(
        "group.updated",
        caller.userId,
        null,
        { groupId: id, memberCount: ids?.length ?? current.length },
        tx,
      );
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
