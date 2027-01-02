/**
 * @module routes/oauth/token.post
 * POST /oauth/token - a code or a refresh token for new tokens, bound to the service's certificate.
 * Each works once: a second use ends the grant.
 */
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../db";
import { oauthCodes, oauthGrants, oauthTokens } from "../../db/schema";
import { appendAudit } from "../../utils/audit";
import {
  endGrant,
  hashSecret,
  issueTokens,
  liveGrant,
  scopeList,
  type Grant,
  type Service,
} from "../../utils/oauth";
import { OauthError, oauthEndpoint } from "../../utils/oauth-endpoint";

const invalidGrant = (why: string) => new OauthError("invalid_grant", why);

/** A code or refresh token presented a second time: whoever has it, the grant is over. */
async function reused(grant: Grant, what: string): Promise<never> {
  await db.transaction(async (tx) => {
    await appendAudit(
      "oauth.reuse_detected",
      null,
      null,
      {
        serviceId: grant.serviceId,
        grantId: grant.id,
        userId: grant.userId,
        what,
      },
      tx,
    );
    await endGrant(grant, null, `${what} used twice`, tx);
  });
  throw invalidGrant(`the ${what} was already used; the permission has ended`);
}

/** Code for tokens (RFC 6749 §4.1.3, with PKCE). */
async function fromCode(
  service: Service,
  fingerprint: string,
  form: Record<string, string>,
) {
  const [row] = await db
    .select({ code: oauthCodes, grant: oauthGrants })
    .from(oauthCodes)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthCodes.grantId))
    .where(eq(oauthCodes.hash, hashSecret(String(form.code))));
  if (!row || row.grant.serviceId !== service.id)
    throw invalidGrant("unknown code");
  const { code, grant } = row;
  if (code.usedAt) return reused(grant, "code");
  if (code.expiresAt.getTime() <= Date.now() || !liveGrant(grant))
    throw invalidGrant("the code has expired");
  if (form.redirect_uri !== code.redirectUri)
    throw invalidGrant("redirect_uri doesn't match");
  const challenge = createHash("sha256")
    .update(String(form.code_verifier))
    .digest("base64url");
  if (challenge !== code.codeChallenge)
    throw invalidGrant("code_verifier doesn't match");
  const tokens = await db.transaction(async (tx) => {
    const claimed = await tx
      .update(oauthCodes)
      .set({ usedAt: new Date() })
      .where(and(eq(oauthCodes.hash, code.hash), isNull(oauthCodes.usedAt)))
      .returning({ hash: oauthCodes.hash });
    return claimed.length
      ? issueTokens(tx, grant, grant.scopes, fingerprint)
      : undefined;
  });
  return tokens ?? reused(grant, "code");
}

/** Rotates a refresh token; `scope` may narrow the access token, never widen it. */
async function fromRefresh(
  service: Service,
  fingerprint: string,
  form: Record<string, string>,
) {
  const [row] = await db
    .select({ token: oauthTokens, grant: oauthGrants })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .where(
      and(
        eq(oauthTokens.hash, hashSecret(String(form.refresh_token))),
        eq(oauthTokens.kind, "refresh"),
      ),
    );
  if (!row || row.grant.serviceId !== service.id)
    throw invalidGrant("unknown refresh token");
  const { token, grant } = row;
  if (token.usedAt) return reused(grant, "refresh token");
  if (token.expiresAt.getTime() <= Date.now() || !liveGrant(grant))
    throw invalidGrant("the permission has ended");
  const asked = form.scope === undefined ? token.scopes : scopeList(form.scope);
  if (!asked.length || asked.some((s) => !token.scopes.includes(s))) {
    throw new OauthError(
      "invalid_scope",
      "scope may narrow what was granted, not widen it",
    );
  }
  const tokens = await db.transaction(async (tx) => {
    const claimed = await tx
      .update(oauthTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(oauthTokens.hash, token.hash), isNull(oauthTokens.usedAt)))
      .returning({ hash: oauthTokens.hash });
    return claimed.length
      ? issueTokens(tx, grant, asked, fingerprint)
      : undefined;
  });
  return tokens ?? reused(grant, "refresh token");
}

export default oauthEndpoint(async ({ service, fingerprint, form }) => {
  if (form.grant_type === "authorization_code")
    return fromCode(service, fingerprint, form);
  if (form.grant_type === "refresh_token")
    return fromRefresh(service, fingerprint, form);
  throw new OauthError(
    "unsupported_grant_type",
    "grant_type must be authorization_code or refresh_token",
  );
});
