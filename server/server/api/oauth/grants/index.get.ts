/**
 * @module api/oauth/grants/index.get
 * GET /api/oauth/grants - the services that may act for the caller now ("Connected services").
 */
import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { defineEventHandler } from "h3";
import { db } from "../../../db";
import { oauthGrants, services } from "../../../db/schema";
import { requireUser } from "../../../utils/auth";

export default defineEventHandler((event) => {
  const caller = requireUser(event);
  return db
    .select({
      id: oauthGrants.id,
      service: services.name,
      serviceStatus: services.status,
      scopes: oauthGrants.scopes,
      createdAt: oauthGrants.createdAt,
      expiresAt: oauthGrants.expiresAt,
      lastUsedAt: oauthGrants.lastUsedAt,
    })
    .from(oauthGrants)
    .innerJoin(services, eq(services.id, oauthGrants.serviceId))
    .where(
      and(
        eq(oauthGrants.userId, caller.userId),
        isNull(oauthGrants.revokedAt),
        gt(oauthGrants.expiresAt, new Date()),
        isNotNull(oauthGrants.lastUsedAt),
      ),
    )
    .orderBy(desc(oauthGrants.createdAt));
});
