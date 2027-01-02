/**
 * @module api/oauth/consent.post
 * POST /api/oauth/consent - the person's answer on the consent page. middleware/cross-site.ts
 * requires same origin and JSON, so no other site can answer for them. The request is checked again
 * in full; Allow writes the grant and a one-time code, and answers where to send the browser.
 */
import { eq } from "drizzle-orm";
import { createError, defineEventHandler, readBody } from "h3";
import { db } from "../../db";
import { oauthCodes, oauthGrants, users } from "../../db/schema";
import { MAX_GRANT_DAYS } from "../../../shared/oauth";
import { appendAudit } from "../../utils/audit";
import { requireUser } from "../../utils/auth";
import {
  authorizationRequest,
  CODE_SECONDS,
  hashSecret,
  newSecret,
  replyTo,
} from "../../utils/oauth";

export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const body =
    (await readBody<{
      params?: Record<string, unknown>;
      allow?: unknown;
      scopes?: unknown;
      days?: unknown;
    }>(event)) ?? {};
  const request = await authorizationRequest(body.params ?? {});
  if (request.redirect !== undefined) return { redirect: request.redirect };
  const { service, redirectUri, state, codeChallenge } = request;
  if (body.allow !== true)
    return {
      redirect: replyTo(redirectUri, { error: "access_denied", state }),
    };

  const [person] = await db
    .select({ canCreate: users.canCreate })
    .from(users)
    .where(eq(users.id, caller.userId));
  if (!person?.canCreate)
    throw createError({
      statusCode: 403,
      statusMessage: "you don't have permission to create content",
    });
  const chosen = Array.isArray(body.scopes) ? body.scopes : [];
  const scopes = request.scopes.filter((s) => chosen.includes(s));
  if (!scopes.length || scopes.length !== chosen.length) {
    throw createError({
      statusCode: 400,
      statusMessage: "choose at least one scope, out of those asked for",
    });
  }
  const days = body.days;
  if (
    typeof days !== "number" ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > MAX_GRANT_DAYS
  ) {
    throw createError({
      statusCode: 400,
      statusMessage: `days must be 1-${MAX_GRANT_DAYS}`,
    });
  }

  const code = newSecret();
  await db.transaction(async (tx) => {
    const [grant] = await tx
      .insert(oauthGrants)
      .values({
        serviceId: service.id,
        userId: caller.userId,
        scopes,
        expiresAt: new Date(Date.now() + days * 86_400_000),
      })
      .returning();
    await tx.insert(oauthCodes).values({
      hash: hashSecret(code),
      grantId: grant!.id,
      redirectUri,
      codeChallenge,
      expiresAt: new Date(Date.now() + CODE_SECONDS * 1000),
    });
    await appendAudit(
      "oauth.granted",
      caller.userId,
      null,
      {
        serviceId: service.id,
        grantId: grant!.id,
        scopes,
        days,
      },
      tx,
    );
  });
  return { redirect: replyTo(redirectUri, { code, state }) };
});
