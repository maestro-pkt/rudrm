/**
 * Outside services acting for people (utils/oauth.ts, service-scope.ts, service-input.ts and the
 * shared /oauth endpoint wrapper), against a real schema (unit/pg.ts).
 */
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createApp,
  defineEventHandler,
  toNodeListener,
  readBody,
} from "../../server/node_modules/h3/dist/index.mjs";
import { eq } from "../../server/node_modules/drizzle-orm/index.js";
import { db, inHours, makeUser, schema } from "./pg.ts";
import { issuerPki } from "./issuer-pki.ts";

vi.mock("../../server/server/db/index.ts", async () => ({
  db: (await import("./pg.ts")).db,
}));

const dir = mkdtempSync(join(tmpdir(), "rudrm-oauth-"));
process.env.CLASSICAL_PKI_DIR = dir;
process.env.CRL_RECHECK_MS = "0";

const oauth = await import("../../server/server/utils/oauth.ts");
const { serviceInput } =
  await import("../../server/server/utils/service-input.ts");
const { scopesFor } =
  await import("../../server/server/utils/service-scope.ts");
const { OauthError, oauthEndpoint } =
  await import("../../server/server/utils/oauth-endpoint.ts");

let pki: ReturnType<typeof issuerPki>;
beforeAll(() => {
  pki = issuerPki(dir);
  const entry = (id: string, role: string) => ({
    id,
    role,
    state: "issuing",
    certificate: `${id}.crt`,
    crl: `${id}.crl`,
  });
  writeFileSync(
    pki.at("generations.json"),
    JSON.stringify({
      root: "root.crt",
      generations: [entry("users-a", "users"), entry("services", "services")],
    }),
  );
});
afterAll(() => {
  delete process.env.RUDRM_PUBLIC_URL;
  delete process.env.CLASSICAL_PKI_DIR;
  delete process.env.CRL_RECHECK_MS;
  rmSync(dir, { recursive: true, force: true });
});

const ISSUER = "https://rudrm.test";
const REDIRECT = "https://editor.example/callback";
const ALL = [
  "recipients:check",
  "content:submit",
  "content:change",
  "content:revoke",
  "readers:read",
] as const;

/** An active user with an enrolled, valid certificate from users-a. */
async function person(fields: Parameters<typeof makeUser>[0] = {}) {
  const user = await makeUser(fields);
  await db.insert(schema.certs).values({
    ownerType: "user",
    ownerId: user.id,
    hierarchy: "classical",
    issuer: "users-a",
    serialNumber: `9${user.userNumber}`,
    subject: "s",
    fingerprintSha256: `F${user.userNumber}`.padEnd(64, "0"),
    notBefore: inHours(-1),
    notAfter: inHours(1),
  });
  return user;
}

async function service(
  fields: Partial<typeof schema.services.$inferInsert> = {},
) {
  const admin = await person();
  const [row] = await db
    .insert(schema.services)
    .values({
      name: "Editor",
      redirectUris: [REDIRECT],
      allowedScopes: [...ALL],
      createdBy: admin.id,
      ...fields,
    })
    .returning();
  return row!;
}

const fp = "A".repeat(64);
const refused = (statusCode: number, statusMessage: RegExp) =>
  expect.objectContaining({
    statusCode,
    statusMessage: expect.stringMatching(statusMessage),
  });

describe("settings and small helpers", () => {
  it("reads the issuer from RUDRM_PUBLIC_URL, and is off without it", () => {
    delete process.env.RUDRM_PUBLIC_URL;
    expect(() => oauth.issuer()).toThrow(refused(404, /not found/));
    process.env.RUDRM_PUBLIC_URL = "https://rudrm.test///";
    expect(oauth.issuer()).toBe(ISSUER);
    delete process.env.RUDRM_PUBLIC_URL;
  });

  it("makes opaque secrets and stores only their hash", () => {
    const s = oauth.newSecret();
    expect(s).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(oauth.hashSecret(s)).toMatch(/^[0-9a-f]{64}$/);
    expect(oauth.hashSecret(s)).toBe(oauth.hashSecret(s));
    expect(s).not.toBe(oauth.newSecret());
  });

  it("parses a space-separated scope parameter", () => {
    expect(oauth.scopeList("a b a")).toEqual(["a", "b"]);
    expect(oauth.scopeList("  ")).toEqual([]);
    expect(oauth.scopeList(undefined)).toEqual([]);
    expect(oauth.scopeList(["a"])).toEqual([]);
  });

  it("names the routes a service token reaches and the scope each needs", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(scopesFor("POST", "/api/recipients/check")).toEqual([
      "recipients:check",
    ]);
    expect(scopesFor("POST", "/api/content")).toEqual(["content:submit"]);
    expect(scopesFor("GET", "/api/content")).toEqual([
      "content:submit",
      "content:change",
      "content:revoke",
      "readers:read",
    ]);
    expect(scopesFor("GET", `/api/content/${id}`)).toEqual([
      "content:submit",
      "content:change",
      "content:revoke",
      "readers:read",
    ]);
    expect(scopesFor("GET", `/api/content/${id.toUpperCase()}`)).toBeDefined();
    expect(scopesFor("PATCH", `/api/content/${id}`)).toEqual([
      "content:change",
      "content:revoke",
    ]);
    expect(scopesFor("PUT", `/api/content/${id}/body`)).toEqual([
      "content:change",
    ]);
    expect(scopesFor("GET", `/api/content/${id}/readers`)).toEqual([
      "readers:read",
    ]);
    for (const [method, path] of [
      ["DELETE", `/api/content/${id}`],
      ["POST", "/api/content/not-a-uuid"],
      ["GET", "/api/session"],
      ["POST", `/api/content/${id}/readers`],
      ["GET", "/api/content?x=1"],
    ] as const)
      expect(scopesFor(method, path), `${method} ${path}`).toBeUndefined();
  });
});

describe("checking what an administrator types about a service", () => {
  const good = {
    name: " Editor ",
    description: "Writes",
    contact: "ops@x.test",
    redirectUris: ["https://editor.example/cb"],
    allowedScopes: ["content:submit", "readers:read"],
  };

  it("reads every field of a new service, trimmed and in scope order", () => {
    expect(serviceInput(good, true)).toEqual({
      name: "Editor",
      description: "Writes",
      contact: "ops@x.test",
      redirectUris: ["https://editor.example/cb"],
      allowedScopes: ["content:submit", "readers:read"],
    });
    expect(
      serviceInput(
        {
          name: "A",
          redirectUris: ["https://a.test/cb"],
          allowedScopes: ["content:revoke"],
        },
        true,
      ),
    ).toEqual({
      name: "A",
      description: "",
      contact: "",
      redirectUris: ["https://a.test/cb"],
      allowedScopes: ["content:revoke"],
    });
  });

  it("checks only the fields given on a change", () => {
    expect(serviceInput({}, false)).toEqual({});
    expect(serviceInput({ description: "x" }, false)).toEqual({
      description: "x",
    });
    expect(() => serviceInput({ name: "" }, false)).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    );
  });

  it("refuses bad names, addresses and scopes", () => {
    for (const override of [
      { name: "" },
      { name: "x".repeat(101) },
      { name: 5 },
      { description: "x".repeat(501) },
      { contact: "x".repeat(201) },
      { redirectUris: [] },
      { redirectUris: Array.from({ length: 21 }, () => "https://a.test/cb") },
      { redirectUris: ["http://editor.example/cb"] },
      { redirectUris: ["https://*.example/cb"] },
      { redirectUris: ["https://editor.example/cb#x"] },
      { redirectUris: ["not a url"] },
      { redirectUris: 5 },
      { allowedScopes: [] },
      { allowedScopes: ["content:read"] },
      { allowedScopes: ["a", ...Array(20).fill("b")] },
      { allowedScopes: "content:submit" },
    ]) {
      expect(
        () => serviceInput({ ...good, ...override }, true),
        JSON.stringify(override),
      ).toThrow(expect.objectContaining({ statusCode: 400 }));
    }
  });
});

describe("authorization requests and replies", () => {
  const challenge = "A".repeat(43);
  const params = (id: string, over: Record<string, unknown> = {}) => ({
    response_type: "code",
    client_id: id,
    redirect_uri: REDIRECT,
    scope: "readers:read content:submit",
    state: "s1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...over,
  });

  it("replies with the parameters and always names the issuer", () => {
    process.env.RUDRM_PUBLIC_URL = ISSUER;
    const back = new URL(
      oauth.replyTo(REDIRECT, { code: "c", state: undefined }),
    );
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(Object.fromEntries(back.searchParams)).toEqual({
      code: "c",
      iss: ISSUER,
    });
  });

  it("finds a service only by a real id", async () => {
    const s = await service();
    expect(await oauth.findService(s.id)).toMatchObject({ id: s.id });
    expect(await oauth.findService("not-a-uuid")).toBeUndefined();
    expect(
      await oauth.findService("11111111-1111-4111-8111-111111111111"),
    ).toBeUndefined();
    expect(await oauth.findService(5)).toBeUndefined();
  });

  it("stops unknown or inactive clients and unregistered addresses without redirecting", async () => {
    process.env.RUDRM_PUBLIC_URL = ISSUER;
    const active = await service();
    const disabled = await service({ status: "disabled" });
    await expect(
      oauth.authorizationRequest(
        params("11111111-1111-4111-8111-111111111111"),
      ),
    ).rejects.toEqual(refused(400, /client_id/));
    await expect(
      oauth.authorizationRequest(params(disabled.id)),
    ).rejects.toEqual(refused(400, /client_id/));
    await expect(
      oauth.authorizationRequest(
        params(active.id, { redirect_uri: undefined }),
      ),
    ).rejects.toEqual(refused(400, /redirect_uri/));
    await expect(
      oauth.authorizationRequest(
        params(active.id, { redirect_uri: `${REDIRECT}/x` }),
      ),
    ).rejects.toEqual(refused(400, /redirect_uri/));
  });

  it("redirects faults to the service with state and iss, and returns what is asked on success", async () => {
    process.env.RUDRM_PUBLIC_URL = ISSUER;
    const s = await service();
    const ask = (over: Record<string, unknown>) =>
      oauth.authorizationRequest(params(s.id, over));
    for (const [over, error] of [
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: "short" }, "invalid_request"],
      [{ scope: "" }, "invalid_scope"],
      [{ scope: "content:read" }, "invalid_scope"],
      [{ resource: "https://elsewhere.test" }, "invalid_target"],
    ] as const) {
      const out = await ask(over);
      const back = new URL(out.redirect!);
      expect(back.origin + back.pathname, JSON.stringify(over)).toBe(REDIRECT);
      expect(Object.fromEntries(back.searchParams)).toMatchObject({
        error,
        state: "s1",
        iss: ISSUER,
      });
    }
    const good = await ask({ resource: `${ISSUER}/` });
    expect(good.redirect).toBeUndefined();
    expect(good).toMatchObject({
      service: { id: s.id },
      redirectUri: REDIRECT,
      scopes: ["content:submit", "readers:read"],
      state: "s1",
      codeChallenge: challenge,
    });
    expect((await ask({ state: undefined })).state).toBeUndefined();
  });
});

describe("grants and tokens", () => {
  async function grantOf(
    s: Awaited<ReturnType<typeof service>>,
    user: Awaited<ReturnType<typeof person>>,
    fields: object = {},
  ) {
    const [grant] = await db
      .insert(schema.oauthGrants)
      .values({
        serviceId: s.id,
        userId: user.id,
        scopes: [...ALL],
        expiresAt: inHours(24),
        ...fields,
      })
      .returning();
    return grant!;
  }

  it("issues an access and refresh token, stores their hashes, and caps them at the grant", async () => {
    process.env.RUDRM_PUBLIC_URL = ISSUER;
    const s = await service();
    const user = await person();
    const grant = await grantOf(s, user, {
      expiresAt: new Date(Date.now() + 30_000),
    });
    const out = await db.transaction((tx) =>
      oauth.issueTokens(tx, grant, ["content:submit"], fp),
    );
    expect(out).toMatchObject({
      token_type: "Bearer",
      scope: "content:submit",
    });
    expect(out.expires_in).toBeLessThanOrEqual(30);
    const rows = await db
      .select()
      .from(schema.oauthTokens)
      .where(eq(schema.oauthTokens.grantId, grant.id));
    expect(rows.map((r) => [r.kind, r.certFingerprint, r.scopes])).toEqual(
      expect.arrayContaining([
        ["access", fp, ["content:submit"]],
        ["refresh", fp, [...ALL]],
      ]),
    );
    expect(rows.map((r) => r.hash)).toEqual(
      expect.arrayContaining([
        oauth.hashSecret(out.access_token),
        oauth.hashSecret(out.refresh_token),
      ]),
    );
    const [after] = await db
      .select()
      .from(schema.oauthGrants)
      .where(eq(schema.oauthGrants.id, grant.id));
    expect(after!.lastUsedAt).not.toBeNull();
  });

  it("knows a live grant from a revoked or expired one", () => {
    const now = Date.now();
    expect(
      oauth.liveGrant({
        revokedAt: null,
        expiresAt: new Date(now + 1000),
      } as never),
    ).toBe(true);
    expect(
      oauth.liveGrant({
        revokedAt: new Date(),
        expiresAt: new Date(now + 1000),
      } as never),
    ).toBe(false);
    expect(
      oauth.liveGrant({
        revokedAt: null,
        expiresAt: new Date(now - 1000),
      } as never),
    ).toBe(false);
  });

  it("ends a grant once, with an audit row, and can end all grants of a person or service", async () => {
    const s = await service();
    const user = await person();
    const grant = await grantOf(s, user);
    expect(await oauth.endGrant(grant, user.id, "because")).toBe(true);
    expect(await oauth.endGrant(grant, user.id, "again")).toBe(false);
    const [after] = await db
      .select()
      .from(schema.oauthGrants)
      .where(eq(schema.oauthGrants.id, grant.id));
    expect(after).toMatchObject({ revokedBy: user.id });
    expect(after!.revokedAt).not.toBeNull();
    const audit = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.eventType, "oauth.revoked"));
    expect(audit.some((a) => (a.detail as any).grantId === grant.id)).toBe(
      true,
    );

    const live = await grantOf(s, user);
    await db.transaction((tx) =>
      oauth.endGrants(tx, { serviceId: s.id }, user.id, "service disabled"),
    );
    expect(
      (
        await db
          .select()
          .from(schema.oauthGrants)
          .where(eq(schema.oauthGrants.id, live.id))
      )[0]!.revokedAt,
    ).not.toBeNull();
  });

  it("purges old codes before their grant, expired tokens, and unused grants with no code", async () => {
    const s = await service();
    const user = await person();
    const now = new Date();
    const old = new Date(now.getTime() - 3 * 86_400_000);
    const freshGrant = await grantOf(s, user, { lastUsedAt: now });
    const idle = await grantOf(s, user, { lastUsedAt: null, createdAt: old });
    const coded = await grantOf(s, user, { lastUsedAt: null, createdAt: old });
    await db.insert(schema.oauthCodes).values([
      {
        hash: "old-code",
        grantId: coded.id,
        redirectUri: REDIRECT,
        codeChallenge: "x",
        expiresAt: old,
      },
      {
        hash: "coded-code",
        grantId: coded.id,
        redirectUri: REDIRECT,
        codeChallenge: "x",
        expiresAt: now,
      },
      {
        hash: "fresh-code",
        grantId: freshGrant.id,
        redirectUri: REDIRECT,
        codeChallenge: "x",
        expiresAt: now,
      },
    ]);
    await db.insert(schema.oauthTokens).values([
      {
        hash: "expired-token",
        grantId: freshGrant.id,
        kind: "access",
        certFingerprint: fp,
        scopes: ["content:submit"],
        expiresAt: old,
      },
      {
        hash: "live-token",
        grantId: freshGrant.id,
        kind: "access",
        certFingerprint: fp,
        scopes: ["content:submit"],
        expiresAt: inHours(1),
      },
    ]);
    await oauth.purgeOauth(now);
    const codes = (await db.select().from(schema.oauthCodes)).map(
      (c) => c.hash,
    );
    expect(codes).toContain("fresh-code");
    expect(codes).toContain("coded-code");
    expect(codes).not.toContain("old-code");
    const tokens = (await db.select().from(schema.oauthTokens)).map(
      (t) => t.hash,
    );
    expect(tokens).toContain("live-token");
    expect(tokens).not.toContain("expired-token");
    const grants = (await db.select().from(schema.oauthGrants)).map(
      (g) => g.id,
    );
    expect(grants).toContain(freshGrant.id);
    expect(grants).toContain(coded.id);
    expect(grants).not.toContain(idle.id);
  });
});

describe("tokenAccess: what a service may do with a token", () => {
  const path = "/api/content";
  const bearer = (t: string) => `Bearer ${t}`;

  async function setup(
    serviceFields: object = {},
    grantFields: object = {},
    tokenFields: object = {},
    userFields: object = {},
  ) {
    process.env.RUDRM_PUBLIC_URL = ISSUER;
    const s = await service(serviceFields);
    const user = await person(userFields);
    const [grant] = await db
      .insert(schema.oauthGrants)
      .values({
        serviceId: s.id,
        userId: user.id,
        scopes: ["content:submit"],
        expiresAt: inHours(24),
        ...grantFields,
      })
      .returning();
    const token = oauth.newSecret();
    await db.insert(schema.oauthTokens).values({
      hash: oauth.hashSecret(token),
      grantId: grant!.id,
      kind: "access",
      certFingerprint: fp,
      scopes: ["content:submit"],
      expiresAt: inHours(1),
      ...tokenFields,
    });
    return { service: s, user, grant: grant!, token };
  }
  const check = (
    s: { service: { id: string; status?: string } },
    auth: string | undefined,
    method = "POST",
    p = path,
  ) =>
    oauth.tokenAccess(
      { serviceId: s.service.id, fingerprint: fp },
      method,
      p,
      auth,
    );

  it("refuses routes a service cannot use, a missing token, and an unknown or expired one", async () => {
    const s = await setup();
    expect(await check(s, undefined, "GET", "/api/session")).toEqual({
      ok: false,
      status: 403,
      error: "insufficient_scope",
      reason: "a service can't use this route",
    });
    for (const [auth, reason] of [
      [undefined, "an access token is required"],
      ["Basic x", "an access token is required"],
      [bearer("unknown"), "unknown or expired"],
    ] as const) {
      expect(await check(s, auth)).toMatchObject({
        ok: false,
        status: 401,
        error: "invalid_token",
        reason: expect.stringMatching(reason),
      });
    }
    const expired = await setup({}, {}, { expiresAt: inHours(-1) });
    expect(await check(expired, bearer(expired.token))).toMatchObject({
      status: 401,
      reason: expect.stringMatching(/expired/),
    });
  });

  it("binds a token to its service certificate and to an active service, live grant and active person", async () => {
    const wrongCert = await setup();
    expect(
      await oauth.tokenAccess(
        { serviceId: wrongCert.service.id, fingerprint: "B".repeat(64) },
        "POST",
        path,
        bearer(wrongCert.token),
      ),
    ).toMatchObject({
      status: 401,
      reason: expect.stringMatching(/another certificate/),
    });
    const otherService = await setup();
    expect(
      await oauth.tokenAccess(
        { serviceId: "11111111-1111-4111-8111-111111111111", fingerprint: fp },
        "POST",
        path,
        bearer(otherService.token),
      ),
    ).toMatchObject({
      status: 401,
      reason: expect.stringMatching(/another certificate/),
    });
    const revokedGrant = await setup({}, { revokedAt: new Date() });
    expect(await check(revokedGrant, bearer(revokedGrant.token))).toMatchObject(
      { status: 401, reason: expect.stringMatching(/permission has ended/) },
    );
    const inactive = await setup({ status: "disabled" });
    expect(await check(inactive, bearer(inactive.token))).toMatchObject({
      status: 401,
      reason: expect.stringMatching(/permission has ended/),
    });
    const disabledUser = await setup({}, {}, {}, { status: "disabled" });
    expect(await check(disabledUser, bearer(disabledUser.token))).toMatchObject(
      { status: 401, reason: expect.stringMatching(/can't be acted for/) },
    );
    const cannotCreate = await setup({}, {}, {}, { canCreate: false });
    expect(await check(cannotCreate, bearer(cannotCreate.token))).toMatchObject(
      { status: 401, reason: expect.stringMatching(/can't be acted for/) },
    );
  });

  it("needs the route's scope, filtered by what the service may still ask for", async () => {
    const noScope = await setup({}, {}, { scopes: ["readers:read"] });
    expect(await check(noScope, bearer(noScope.token))).toEqual({
      ok: false,
      status: 403,
      error: "insufficient_scope",
      reason: "this needs the content:submit scope",
    });
    const narrowedService = await setup({ allowedScopes: ["readers:read"] });
    expect(
      await check(narrowedService, bearer(narrowedService.token)),
    ).toMatchObject({
      status: 403,
      reason: expect.stringMatching(/content:submit/),
    });
  });

  it("answers the person and service, and records last use to the minute", async () => {
    const s = await setup({}, { lastUsedAt: null });
    const out = await check(s, bearer(s.token));
    expect(out).toEqual({
      ok: true,
      userId: s.user.id,
      viaService: {
        serviceId: s.service.id,
        grantId: s.grant.id,
        scopes: ["content:submit"],
      },
    });
    const [after] = await db
      .select()
      .from(schema.oauthGrants)
      .where(eq(schema.oauthGrants.id, s.grant.id));
    expect(after!.lastUsedAt).not.toBeNull();
    const old = new Date(Date.now() - 120_000);
    await db
      .update(schema.oauthGrants)
      .set({ lastUsedAt: old })
      .where(eq(schema.oauthGrants.id, s.grant.id));
    await check(s, bearer(s.token));
    expect(
      (
        await db
          .select()
          .from(schema.oauthGrants)
          .where(eq(schema.oauthGrants.id, s.grant.id))
      )[0]!.lastUsedAt!.getTime(),
    ).toBeGreaterThan(old.getTime());
  });

  it("adds the service and grant to an audit entry made through a token, and nothing without one", () => {
    expect(oauth.viaDetail({ context: {} } as never)).toEqual({});
    expect(
      oauth.viaDetail({
        context: {
          mtls: { viaService: { serviceId: "s", grantId: "g", scopes: [] } },
        },
      } as never),
    ).toEqual({ serviceId: "s", grantId: "g" });
  });
});

describe("the /oauth endpoint wrapper", () => {
  const build = (handle: (r: any) => Promise<unknown>) => {
    const app = createApp();
    app.use(
      defineEventHandler(async (event) => {
        const header = event.node.req.headers["x-test-mtls"];
        if (typeof header === "string") event.context.mtls = JSON.parse(header);
        await readBody(event).catch(() => undefined);
      }),
    );
    app.use(oauthEndpoint(handle));
    const server = createServer(toNodeListener(app));
    return {
      server,
      listen: () =>
        new Promise<void>((done) => server.listen(0, "127.0.0.1", done)),
    };
  };
  let testService: Awaited<ReturnType<typeof service>>;
  const server = build(async ({ service: s, fingerprint, form }) => ({
    ok: true,
    serviceId: s.id,
    fingerprint,
    form,
  }));
  const oauthError = build(async ({ form }) => {
    if (form.error === "invalid_client")
      throw new OauthError("invalid_client", "nope");
    if (form.error === "bad")
      throw new OauthError("invalid_grant", "bad thing");
    if (form.error === "boom") throw new Error("boom");
    return {};
  });

  beforeAll(async () => {
    process.env.RUDRM_PUBLIC_URL = ISSUER;
    testService = await service();
    await server.listen();
    await oauthError.listen();
  });
  afterAll(() => {
    server.server.close();
    oauthError.server.close();
    delete process.env.RUDRM_PUBLIC_URL;
  });

  function post(
    target: { server: typeof server.server },
    headers: Record<string, string>,
    body = "{}",
  ) {
    return new Promise<{ status: number; headers: any; body: string }>(
      (resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port: (target.server.address() as AddressInfo).port,
            method: "POST",
            path: "/oauth/token",
            headers: {
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              ...headers,
            },
          },
          (res) => {
            let text = "";
            res.on("data", (c) => (text += c));
            res.on("end", () => {
              req.destroy();
              resolve({
                status: res.statusCode!,
                headers: res.headers,
                body: text,
              });
            });
          },
        );
        req.on("error", reject);
        req.end(body);
      },
    );
  }

  it("is 404 when OAuth is off, and 403 for anything a browser sent", async () => {
    delete process.env.RUDRM_PUBLIC_URL;
    expect((await post(server, {})).status).toBe(404);
    process.env.RUDRM_PUBLIC_URL = ISSUER;
    expect((await post(server, { origin: "https://evil.test" })).status).toBe(
      403,
    );
    expect(
      (await post(server, { "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);
  });

  it("needs an active service certificate matching client_id, and maps OAuth errors", async () => {
    const mtls = (ownerType: string, serviceId?: string) =>
      JSON.stringify({
        ownerType,
        serviceId,
        fingerprint: fp,
      });
    expect(
      (await post(server, {}, JSON.stringify({ client_id: testService.id })))
        .status,
    ).toBe(401);
    expect(
      (
        await post(
          server,
          { "x-test-mtls": mtls("user") },
          JSON.stringify({ client_id: testService.id }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await post(
          server,
          { "x-test-mtls": mtls("service", testService.id) },
          JSON.stringify({ client_id: "other" }),
        )
      ).status,
    ).toBe(401);
    const call = await post(
      server,
      { "x-test-mtls": mtls("service", testService.id) },
      JSON.stringify({ client_id: testService.id, x: "1" }),
    );
    expect(call.status).toBe(200);
    expect(call.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(call.body)).toEqual({
      ok: true,
      serviceId: testService.id,
      fingerprint: fp,
      form: { client_id: testService.id, x: "1" },
    });

    expect(
      (
        await post(
          oauthError,
          { "x-test-mtls": mtls("service", testService.id) },
          JSON.stringify({ client_id: testService.id, error: "bad" }),
        )
      ).body,
    ).toContain("invalid_grant");
    expect(
      (
        await post(
          server,
          { "x-test-mtls": mtls("service", testService.id) },
          "[]",
        )
      ).status,
    ).toBe(401);

    const disabled = await service({ status: "disabled" });
    expect(
      (
        await post(
          server,
          { "x-test-mtls": mtls("service", disabled.id) },
          JSON.stringify({ client_id: disabled.id }),
        )
      ).status,
    ).toBe(401);
  });
});
