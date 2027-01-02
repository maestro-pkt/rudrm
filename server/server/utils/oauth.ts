/**
 * @module utils/oauth
 * Outside services acting for people (site/history/integration-oauth-design.md): the authorization
 * request, codes and tokens, the check on each API call, and ending a grant. Codes and tokens are
 * stored only as hashes. Everything is read from the database on every request, so an ending takes
 * effect on the next call.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, lt, notExists } from "drizzle-orm";
import { createError, type H3Event } from "h3";
import { db } from "../db/index.ts";
import {
  oauthCodes,
  oauthGrants,
  oauthTokens,
  services,
  users,
} from "../db/schema.ts";
import { SCOPE_NAMES, type Scope } from "../../shared/oauth.ts";
import { appendAudit } from "./audit.ts";
import { isUuid } from "./ids.ts";
import { hasUsableCert } from "./recipients.ts";
import { scopesFor } from "./service-scope.ts";

export const ACCESS_SECONDS = 600;
export const REFRESH_SECONDS = 30 * 86_400;
export const CODE_SECONDS = 60;

/** A database handle or a transaction. */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Service = typeof services.$inferSelect;
export type Grant = typeof oauthGrants.$inferSelect;
/** What a request made with a token carries beside the person (middleware/mtls.ts). */
export interface ViaService {
  serviceId: string;
  grantId: string;
  scopes: Scope[];
}

export const newSecret = () => randomBytes(32).toString("base64url");
export const hashSecret = (secret: string) =>
  createHash("sha256").update(secret).digest("hex");

/** This server's public address; OAuth is off without it (404). */
export function issuer(): string {
  const url = process.env.RUDRM_PUBLIC_URL?.replace(/\/+$/, "");
  if (!url) throw createError({ statusCode: 404, statusMessage: "not found" });
  return url;
}

/** The scopes in a space-separated parameter. */
export const scopeList = (value: unknown): string[] =>
  typeof value === "string"
    ? [...new Set(value.split(" ").filter(Boolean))]
    : [];

export async function findService(id: unknown): Promise<Service | undefined> {
  if (typeof id !== "string" || !isUuid(id)) return undefined;
  const [row] = await db
    .select()
    .from(services)
    .where(eq(services.id, id))
    .limit(1);
  return row;
}

/** `redirectUri` with the reply's parameters, `iss` always among them (RFC 9207). */
export function replyTo(
  redirectUri: string,
  params: Record<string, string | undefined>,
): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries({ ...params, iss: issuer() })) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  return url.toString();
}

export type AuthorizationRequest =
  /** A fault the service is told about. */
  | { redirect: string }
  | {
      redirect?: undefined;
      service: Service;
      redirectUri: string;
      scopes: Scope[];
      state?: string;
      codeChallenge: string;
    };

/**
 * Checks an authorization request's parameters. An unknown client or address is a 400 and is never
 * redirected to; any other fault is a redirect back to the service.
 */
export async function authorizationRequest(
  params: Record<string, unknown>,
): Promise<AuthorizationRequest> {
  const iss = issuer();
  const service = await findService(params.client_id);
  if (!service || service.status !== "active")
    throw createError({ statusCode: 400, statusMessage: "unknown client_id" });
  const redirectUri = params.redirect_uri;
  if (
    typeof redirectUri !== "string" ||
    !service.redirectUris.includes(redirectUri)
  ) {
    throw createError({
      statusCode: 400,
      statusMessage: "redirect_uri isn't one registered for this service",
    });
  }
  const state = typeof params.state === "string" ? params.state : undefined;
  const fail = (error: string) => ({
    redirect: replyTo(redirectUri, { error, state }),
  });

  if (params.response_type !== "code") return fail("unsupported_response_type");
  const codeChallenge = params.code_challenge;
  if (
    params.code_challenge_method !== "S256" ||
    typeof codeChallenge !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)
  ) {
    return fail("invalid_request");
  }
  const scopes = scopeList(params.scope);
  if (!scopes.length || scopes.some((s) => !service.allowedScopes.includes(s)))
    return fail("invalid_scope");
  // The only resource there is (RFC 8707).
  if (
    params.resource !== undefined &&
    String(params.resource).replace(/\/+$/, "") !== iss
  )
    return fail("invalid_target");
  return {
    service,
    redirectUri,
    scopes: SCOPE_NAMES.filter((s) => scopes.includes(s)),
    state,
    codeChallenge,
  };
}

/** A new access and refresh token for `grant`, bound to the certificate that asked (RFC 8705). */
export async function issueTokens(
  tx: Tx,
  grant: Grant,
  scopes: string[],
  certFingerprint: string,
) {
  const access = newSecret();
  const refresh = newSecret();
  const now = Date.now();
  const until = (seconds: number) =>
    new Date(Math.min(now + seconds * 1000, grant.expiresAt.getTime()));
  const accessUntil = until(ACCESS_SECONDS);
  await tx.insert(oauthTokens).values([
    {
      hash: hashSecret(access),
      grantId: grant.id,
      kind: "access",
      certFingerprint,
      scopes,
      expiresAt: accessUntil,
    },
    // A refresh token keeps the grant's scopes, whatever this access token was narrowed to (RFC 6749 §6).
    {
      hash: hashSecret(refresh),
      grantId: grant.id,
      kind: "refresh",
      certFingerprint,
      scopes: grant.scopes,
      expiresAt: until(REFRESH_SECONDS),
    },
  ]);
  await tx
    .update(oauthGrants)
    .set({ lastUsedAt: new Date(now) })
    .where(eq(oauthGrants.id, grant.id));
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: Math.max(0, Math.floor((accessUntil.getTime() - now) / 1000)),
    refresh_token: refresh,
    scope: scopes.join(" "),
  };
}

/** Whether a grant still stands. */
export const liveGrant = (grant: Grant) =>
  !grant.revokedAt && grant.expiresAt.getTime() > Date.now();

/**
 * Ends a grant and audits it, once. `by`: the person who did it, or null for the server and the
 * service itself.
 */
export async function endGrant(
  grant: Grant,
  by: string | null,
  reason: string,
  tx?: Tx,
): Promise<boolean> {
  const end = async (t: Tx) => {
    const done = await t
      .update(oauthGrants)
      .set({ revokedAt: new Date(), revokedBy: by })
      .where(and(eq(oauthGrants.id, grant.id), isNull(oauthGrants.revokedAt)))
      .returning({ id: oauthGrants.id });
    if (!done.length) return false;
    await appendAudit(
      "oauth.revoked",
      by,
      null,
      {
        serviceId: grant.serviceId,
        grantId: grant.id,
        userId: grant.userId,
        reason,
      },
      t,
    );
    return true;
  };
  return tx ? end(tx) : db.transaction(end);
}

/** Ends every standing grant matched by `where`. */
export async function endGrants(
  tx: Tx,
  where: { userId: string } | { serviceId: string },
  by: string,
  reason: string,
) {
  const match =
    "userId" in where
      ? eq(oauthGrants.userId, where.userId)
      : eq(oauthGrants.serviceId, where.serviceId);
  const rows = await tx
    .select()
    .from(oauthGrants)
    .where(and(match, isNull(oauthGrants.revokedAt)));
  for (const grant of rows) await endGrant(grant, by, reason, tx);
}

/** Why a token didn't open a route: the status and RFC 6750 error to answer with. */
export type Refusal = {
  ok: false;
  status: 401 | 403;
  error: "invalid_token" | "insufficient_scope";
  reason: string;
};

/**
 * The checks on each API call a service makes (design, "Each API call"): the token, its
 * certificate, its grant, the service, the person, and the route's scope.
 */
export async function tokenAccess(
  service: { serviceId: string; fingerprint: string },
  method: string,
  path: string,
  authorization: string | undefined,
): Promise<{ ok: true; userId: string; viaService: ViaService } | Refusal> {
  const invalid = (reason: string): Refusal => ({
    ok: false,
    status: 401,
    error: "invalid_token",
    reason,
  });
  const needed = scopesFor(method, path);
  if (!needed)
    return {
      ok: false,
      status: 403,
      error: "insufficient_scope",
      reason: "a service can't use this route",
    };
  const secret = /^Bearer +([A-Za-z0-9_-]+)$/i.exec(authorization ?? "")?.[1];
  if (!secret) return invalid("an access token is required");
  const [row] = await db
    .select({
      token: oauthTokens,
      grant: oauthGrants,
      service: services,
      user: users,
    })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .innerJoin(services, eq(services.id, oauthGrants.serviceId))
    .innerJoin(users, eq(users.id, oauthGrants.userId))
    .where(
      and(
        eq(oauthTokens.hash, hashSecret(secret)),
        eq(oauthTokens.kind, "access"),
      ),
    )
    .limit(1);
  if (!row || row.token.expiresAt.getTime() <= Date.now())
    return invalid("the access token is unknown or expired");
  const { token, grant, user } = row;
  if (
    token.certFingerprint !== service.fingerprint ||
    grant.serviceId !== service.serviceId
  ) {
    return invalid("the access token belongs to another certificate");
  }
  if (!liveGrant(grant) || row.service.status !== "active")
    return invalid("the permission has ended");
  if (
    user.status !== "active" ||
    !user.canCreate ||
    !(await hasUsableCert(user.id))
  ) {
    return invalid("that person can't be acted for now");
  }
  const scopes = token.scopes.filter((s): s is Scope =>
    row.service.allowedScopes.includes(s),
  );
  if (!needed.some((s) => scopes.includes(s))) {
    return {
      ok: false,
      status: 403,
      error: "insufficient_scope",
      reason: `this needs the ${needed.join(" or ")} scope`,
    };
  }
  // "Last use", to the minute.
  if (!grant.lastUsedAt || Date.now() - grant.lastUsedAt.getTime() > 60_000) {
    await db
      .update(oauthGrants)
      .set({ lastUsedAt: new Date() })
      .where(eq(oauthGrants.id, grant.id));
  }
  return {
    ok: true,
    userId: user.id,
    viaService: { serviceId: grant.serviceId, grantId: grant.id, scopes },
  };
}

/** What a change made through a token adds to its audit entry. */
export const viaDetail = (event: H3Event) => {
  const via = event.context.mtls?.viaService as ViaService | undefined;
  return via ? { serviceId: via.serviceId, grantId: via.grantId } : {};
};

/**
 * Deletes expired codes and tokens, and grants whose code was never exchanged. Used codes and
 * refresh tokens stay until then, so that a second use is seen.
 */
export async function purgeOauth(now = new Date()): Promise<void> {
  const dayAgo = new Date(now.getTime() - 86_400_000);
  await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, dayAgo));
  await db.delete(oauthTokens).where(lt(oauthTokens.expiresAt, now));
  await db
    .delete(oauthGrants)
    .where(
      and(
        isNull(oauthGrants.lastUsedAt),
        lt(oauthGrants.createdAt, dayAgo),
        notExists(
          db
            .select()
            .from(oauthCodes)
            .where(eq(oauthCodes.grantId, oauthGrants.id)),
        ),
      ),
    );
}
