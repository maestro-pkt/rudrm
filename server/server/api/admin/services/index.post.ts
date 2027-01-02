/**
 * @module api/admin/services/index.post
 * POST /api/admin/services - register an outside service (admin). Its certificate is added next.
 */
import { defineEventHandler, readBody } from "h3";
import { db } from "../../../db";
import { services } from "../../../db/schema";
import { appendAudit } from "../../../utils/audit";
import { requireAdmin } from "../../../utils/auth";
import { serviceInput } from "../../../utils/service-input";

export default defineEventHandler(async (event) => {
  const caller = await requireAdmin(event);
  const input = serviceInput(
    (await readBody<Record<string, unknown>>(event)) ?? {},
    true,
  );
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(services)
      .values({
        name: input.name!,
        description: input.description,
        contact: input.contact,
        redirectUris: input.redirectUris!,
        allowedScopes: input.allowedScopes!,
        createdBy: caller.userId,
      })
      .returning();
    await appendAudit(
      "service.registered",
      caller.userId,
      null,
      {
        serviceId: row!.id,
        name: row!.name,
        redirectUris: row!.redirectUris,
        scopes: row!.allowedScopes,
      },
      tx,
    );
    return row!;
  });
});
