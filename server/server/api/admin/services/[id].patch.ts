/**
 * @module api/admin/services/[id].patch
 * PATCH /api/admin/services/:id - change a service, disable it or enable it again (admin).
 * Disabling ends every permission people gave it; enabling brings none back.
 */
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, getRouterParam, readBody } from "h3";
import { db } from "../../../db";
import { services } from "../../../db/schema";
import { appendAudit } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";
import { assertUuid } from "../../../utils/ids";
import { endGrants } from "../../../utils/oauth";
import { serviceInput } from "../../../utils/service-input";

export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const id = assertUuid(getRouterParam(event, "id"), "id");
  const body = (await readBody<Record<string, unknown>>(event)) ?? {};
  const status = body.status;
  if (status !== undefined && status !== "active" && status !== "disabled") {
    throw createError({
      statusCode: 400,
      statusMessage: "status must be 'active' or 'disabled'",
    });
  }
  const changes = {
    ...serviceInput(body, false),
    ...(status ? { status: status as "active" | "disabled" } : {}),
  };
  if (!Object.keys(changes).length)
    throw createError({ statusCode: 400, statusMessage: "nothing to change" });
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(services)
      .set(changes)
      .where(eq(services.id, id))
      .returning();
    if (!row)
      throw createError({ statusCode: 404, statusMessage: "not found" });
    if (status === "disabled")
      await endGrants(tx, { serviceId: id }, caller.userId, "service disabled");
    await appendAudit(
      status === "disabled" ? "service.disabled" : "service.updated",
      caller.userId,
      null,
      {
        serviceId: id,
        changed: Object.keys(changes),
      },
      tx,
    );
    return row;
  });
});
