/**
 * @module tests/api/p24-oauth.test
 * site/verify/test-plan.md phase 25: outside services acting for people with OAuth 2
 * (site/history/integration-oauth-design.md). The service's certificate is a users-CA one for a
 * name that is nobody's, made by testkit.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { emails, fixture, http, PKI_OUT, REPO } from "../lib/drm.mjs";
import { createContent, expectStatus, getJson, psql, userPki } from "./util";

const stamp = Date.now().toString(36);
const svc = `editor-${stamp}@svc.rudrm.test` as any;
const svc2 = `editor2-${stamp}@svc.rudrm.test` as any;
const other = `other-${stamp}@svc.rudrm.test` as any;
const dana = `dana-${stamp}@rudrm.test` as any;
const REDIRECT = "https://editor.example/callback";
const ALL = [
  "recipients:check",
  "content:submit",
  "content:change",
  "content:revoke",
  "readers:read",
];
const ISSUER = "https://rudrm.test";

const crt = (name: string) =>
  readFileSync(join(PKI_OUT, "web", "users", `${name}.crt`), "utf8");
let serviceId = "";
let otherId = "";
let danaId = "";

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
};
const authParams = (challenge: string, over: Record<string, string> = {}) => ({
  response_type: "code",
  client_id: serviceId,
  redirect_uri: REDIRECT,
  scope: ALL.join(" "),
  state: "s1",
  code_challenge: challenge,
  code_challenge_method: "S256",
  ...over,
});
/** POST a form to an /oauth path, as the service does. */
const form = (
  who: any,
  path: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) =>
  http(who, "POST", path, new URLSearchParams(fields).toString(), {
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
  });

/** `user` consents to the service; returns the code and the verifier. */
async function consent(
  user: any = "alice",
  scopes = ALL,
  over: Record<string, string> = {},
) {
  const { verifier, challenge } = pkce();
  const params = authParams(challenge, over);
  const res = await http(user, "POST", "/api/oauth/consent", {
    params,
    allow: true,
    scopes,
    days: 30,
  });
  expectStatus(res, 200);
  const back = new URL((res.data as any).redirect);
  return { verifier, code: back.searchParams.get("code")!, back };
}
const exchange = (
  code: string,
  verifier: string,
  who = svc,
  over: Record<string, string> = {},
) =>
  form(who, "/oauth/token", {
    grant_type: "authorization_code",
    client_id: serviceId,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    ...over,
  });
const refresh = (token: string, who = svc, over: Record<string, string> = {}) =>
  form(who, "/oauth/token", {
    grant_type: "refresh_token",
    client_id: serviceId,
    refresh_token: token,
    ...over,
  });
/** A fresh grant's tokens. */
async function tokens(user: any = "alice", scopes = ALL) {
  const { code, verifier } = await consent(user, scopes);
  const res = await exchange(code, verifier);
  expectStatus(res, 200);
  return res.data as {
    access_token: string;
    refresh_token: string;
    scope: string;
    expires_in: number;
  };
}
/** An API call as the service. */
const call = (
  token: string,
  method: string,
  path: string,
  body?: unknown,
  who = svc,
) =>
  http(who, method, path, body, {
    headers: { authorization: `Bearer ${token}` },
  });

describe("P25 outside services (OAuth 2)", () => {
  beforeAll(async () => {
    for (const name of [svc, svc2, other, dana]) userPki("add", name);
    const added = await http("alice", "POST", "/api/admin/users", {
      email: dana,
      displayName: "Dana",
    });
    expectStatus(added, 200);
    danaId = (added.data as any).id;
    expectStatus(
      await http("alice", "POST", `/api/admin/users/${danaId}/certs`, {
        certificate: crt(dana),
      }),
      200,
    );
  }, 120_000);

  it("P25-01 only an admin registers a service, with https redirects and known scopes", async () => {
    const body = {
      name: `Editor ${stamp}`,
      description: "Writes things",
      redirectUris: [REDIRECT],
      allowedScopes: ALL,
    };
    expectStatus(await http("bob", "POST", "/api/admin/services", body), 403);
    for (const redirectUris of [
      [],
      ["http://editor.example/cb"],
      ["https://*.example/cb"],
      ["https://editor.example/cb#x"],
    ]) {
      expectStatus(
        await http("alice", "POST", "/api/admin/services", {
          ...body,
          redirectUris,
        }),
        400,
        "redirect",
      );
    }
    expectStatus(
      await http("alice", "POST", "/api/admin/services", {
        ...body,
        allowedScopes: ["content:read"],
      }),
      400,
      "scope",
    );
    const made = await http("alice", "POST", "/api/admin/services", body);
    expectStatus(made, 200);
    serviceId = (made.data as any).id;
    const second = await http("alice", "POST", "/api/admin/services", {
      ...body,
      name: `Other ${stamp}`,
    });
    otherId = (second.data as any).id;
  });

  it("P25-02 a service certificate must be a users-CA one that is nobody's", async () => {
    const post = (id: string, certificate: string) =>
      http("alice", "POST", `/api/admin/services/${id}/certs`, { certificate });
    expectStatus(await post(serviceId, crt("alice")), 409);
    expectStatus(await post(serviceId, crt(dana)), 409);
    expectStatus(
      await post(
        serviceId,
        readFileSync(join(PKI_OUT, "pq", "devices", "device-01.crt"), "utf8"),
      ),
      400,
      "not issued by",
    );
    expectStatus(
      await post(
        serviceId,
        crt(svc) +
          readFileSync(join(PKI_OUT, "web", "users", `${svc}.key`), "utf8"),
      ),
      400,
      "private key",
    );
    expectStatus(await post(serviceId, crt(svc)), 200);
    expectStatus(await post(serviceId, crt(svc2)), 200);
    expectStatus(await post(otherId, crt(svc)), 409, "already enrolled");
    expectStatus(await post(otherId, crt(other)), 200);
  });

  it("P25-03 a service certificate alone reaches no route", async () => {
    const root = join(REPO, "server", "server", "api");
    const files = readdirSync(root, {
      recursive: true,
      encoding: "utf8",
    }).filter((f) => f.endsWith(".ts"));
    const reached: string[] = [];
    for (const file of files) {
      const parts = file.replaceAll("\\", "/").replace(/\.ts$/, "").split(".");
      const method = parts.length > 1 ? parts.pop()!.toUpperCase() : "GET";
      const path =
        "/api/" +
        parts
          .join(".")
          .replace(/\/index$/, "")
          .replace(/\[[^\]]+\]/g, "00000000-0000-0000-0000-000000000000");
      const res = await http(
        svc,
        method,
        path,
        method === "GET" || method === "DELETE" ? undefined : {},
      );
      if (path === "/api/session") {
        expect((res.data as any).signedIn).toBe(false);
      } else if (![401, 403].includes(res.status)) {
        // The device-signed routes answer anybody, and refuse an unsigned request.
        if (!(/^\/api\/(attest|enroll)/.test(path) && res.status === 400))
          reached.push(`${method} ${path} ${res.status}`);
      }
    }
    expect(reached).toEqual([]);
    for (const page of ["/content", "/oauth/authorize"])
      expectStatus(await http(svc, "GET", page), 403);
  }, 60_000);

  it("P25-04 the metadata is public and names only what is supported", async () => {
    const res = await http(
      "none",
      "GET",
      "/.well-known/oauth-authorization-server",
    );
    expectStatus(res, 200);
    expect(res.data).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: `${ISSUER}/oauth/token`,
      revocation_endpoint: `${ISSUER}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["tls_client_auth"],
    });
  });

  it("P25-05 a bad client or address is never redirected to; other faults are, with state and iss", async () => {
    const { challenge } = pkce();
    const ask = (over: Record<string, string>) =>
      http(
        "alice",
        "GET",
        `/api/oauth/request?${new URLSearchParams(authParams(challenge, over))}`,
      );
    expectStatus(
      await ask({ client_id: "00000000-0000-0000-0000-000000000000" }),
      400,
      "client_id",
    );
    expectStatus(
      await ask({ redirect_uri: `${REDIRECT}/x` }),
      400,
      "redirect_uri",
    );
    const good = await ask({});
    expectStatus(good, 200);
    expect(good.data).toMatchObject({
      service: { name: `Editor ${stamp}` },
      redirectHost: "editor.example",
      scopes: ALL,
    });
    for (const [over, error] of [
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ scope: "content:read" }, "invalid_scope"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: "" }, "invalid_request"],
      [{ resource: "https://elsewhere.test" }, "invalid_target"],
    ] as const) {
      const res = await ask(over);
      expectStatus(res, 200);
      const back = new URL((res.data as any).redirect);
      expect(back.origin + back.pathname).toBe(REDIRECT);
      expect(Object.fromEntries(back.searchParams)).toMatchObject({
        error,
        state: "s1",
        iss: ISSUER,
      });
    }
  });

  it("P25-06 consent is same-origin only, can be refused, and can't widen the request", async () => {
    const { challenge } = pkce();
    const params = authParams(challenge, { scope: "readers:read" });
    const body = { params, allow: true, scopes: ["readers:read"], days: 30 };
    expectStatus(
      await http("alice", "POST", "/api/oauth/consent", body, {
        headers: { origin: "https://evil.example" },
      }),
      403,
    );
    expectStatus(
      await http("alice", "POST", "/api/oauth/consent", {
        ...body,
        scopes: ["content:submit"],
      }),
      400,
      "scope",
    );
    expectStatus(
      await http("alice", "POST", "/api/oauth/consent", {
        ...body,
        scopes: [],
      }),
      400,
      "scope",
    );
    expectStatus(
      await http("alice", "POST", "/api/oauth/consent", { ...body, days: 366 }),
      400,
      "days",
    );
    const no = await http("alice", "POST", "/api/oauth/consent", {
      ...body,
      allow: false,
    });
    expectStatus(no, 200);
    expect(new URL((no.data as any).redirect).searchParams.get("error")).toBe(
      "access_denied",
    );
    const { back } = await consent("alice");
    expect(back.searchParams.get("state")).toBe("s1");
    expect(back.searchParams.get("iss")).toBe(ISSUER);
  });

  it("P25-07 a code needs the right service, verifier and address, and works once", async () => {
    const { code, verifier } = await consent();
    expect((await exchange(code, pkce().verifier)).data).toMatchObject({
      error: "invalid_grant",
    });
    expect(
      (await exchange(code, verifier, svc, { redirect_uri: `${REDIRECT}/x` }))
        .data,
    ).toMatchObject({ error: "invalid_grant" });
    expect((await exchange(code, verifier, other)).data).toMatchObject({
      error: "invalid_client",
    });
    expect(
      (await exchange(code, verifier, other, { client_id: otherId })).data,
    ).toMatchObject({ error: "invalid_grant" });
    expect((await exchange(code, verifier, "bob")).data).toMatchObject({
      error: "invalid_client",
    });
    expectStatus(
      await form(
        svc,
        "/oauth/token",
        { grant_type: "authorization_code" },
        { origin: ISSUER },
      ),
      403,
    );
    const ok = await exchange(code, verifier);
    expectStatus(ok, 200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(ok.data).toMatchObject({
      token_type: "Bearer",
      expires_in: 600,
      scope: ALL.join(" "),
    });
    const t = ok.data as any;
    expectStatus(await call(t.access_token, "GET", "/api/content"), 200);
    // Presented again: the grant ends, tokens and all.
    expect((await exchange(code, verifier)).data).toMatchObject({
      error: "invalid_grant",
    });
    expectStatus(await call(t.access_token, "GET", "/api/content"), 401);
  });

  it("P25-08 refresh tokens rotate, narrow, move to the service's other certificate, and end the grant if reused", async () => {
    const first = await tokens();
    expect(
      (await refresh(first.refresh_token, other, { client_id: otherId })).data,
    ).toMatchObject({ error: "invalid_grant" });
    const narrow = await refresh(first.refresh_token, svc2, {
      scope: "readers:read",
    });
    expectStatus(narrow, 200);
    const second = narrow.data as any;
    expect(second.scope).toBe("readers:read");
    expectStatus(
      await call(second.access_token, "GET", "/api/content", undefined, svc2),
      200,
    );
    // Bound to the certificate that asked.
    expectStatus(await call(second.access_token, "GET", "/api/content"), 401);
    expect(
      (await refresh(second.refresh_token, svc, { scope: "admin" })).data,
    ).toMatchObject({ error: "invalid_scope" });
    expect((await refresh(first.refresh_token)).data).toMatchObject({
      error: "invalid_grant",
    });
    expectStatus(
      await call(second.access_token, "GET", "/api/content", undefined, svc2),
      401,
    );
  });

  it("P25-09 what it submits is held, marked, and its alone to reference", async () => {
    const t = await tokens();
    const externalRef = `p25-09-${stamp}`;
    const mine = await createContent("alice", "text-basic.json", {
      externalRef,
      recipients: [],
    });
    const body = fixture("text-basic.json", {
      externalRef,
      hold: false,
      recipients: [{ email: emails.bob(), allowedTiers: ["D"] }],
    });
    const made = await call(t.access_token, "POST", "/api/content", body);
    expectStatus(made, 200);
    const item = made.data as any;
    expect(item.id).not.toBe(mine.id);
    expect(item.status).toBe("draft");
    expect(
      (await call(t.access_token, "POST", "/api/content", body)).data,
    ).toMatchObject({ id: item.id, existing: true });
    const listed = (
      await call(
        t.access_token,
        "GET",
        `/api/content?externalRef=${externalRef}`,
      )
    ).data as any;
    expect(listed.rows.map((r: any) => r.id)).toEqual([item.id]);
    expect((await getJson("alice", `/api/content/${item.id}`)).sentBy).toBe(
      `Editor ${stamp}`,
    );
    expectStatus(
      await call(t.access_token, "POST", "/api/content", {
        ...body,
        externalRef: `${externalRef}-g`,
        recipients: [
          {
            groupId: "00000000-0000-0000-0000-000000000000",
            allowedTiers: ["D"],
          },
        ],
      }),
      400,
      "group",
    );
    expectStatus(
      await call(t.access_token, "POST", "/api/content", {
        ...body,
        externalRef: `${externalRef}-d`,
        draftId: "00000000-0000-0000-0000-000000000000",
      }),
      400,
      "draft",
    );
    expect(
      psql(
        `select detail->>'serviceId' from audit_log where event_type = 'content.created' and content_id = '${item.id}'`,
      ),
    ).toBe(serviceId);
  });

  it("P25-15 releasing a service's item needs the state the person looked at", async () => {
    const t = await tokens("alice");
    const held = await createContent("alice", "text-basic.json", {
      hold: true,
      recipients: [],
    });
    const release = (reviewed?: string) =>
      http("alice", "PATCH", `/api/content/${held.id}`, {
        status: "active",
        reviewed,
      });
    expectStatus(
      await call(t.access_token, "PATCH", `/api/content/${held.id}`, {
        title: "Read me",
      }),
      200,
    );
    const seen = await getJson("alice", `/api/content/${held.id}`);

    // The service changes it between the look and the click.
    expectStatus(
      await call(t.access_token, "PATCH", `/api/content/${held.id}`, {
        title: "Swapped",
      }),
      200,
    );
    expectStatus(await release(), 409, "changed since");
    expectStatus(await release(seen.revision), 409, "changed since");
    expectStatus(
      await release(
        (await getJson("alice", `/api/content/${held.id}`)).revision,
      ),
      200,
    );
  });

  it("P25-10 it changes the person's held items only, never releases, and may revoke", async () => {
    const t = await tokens();
    const held = await createContent("alice", "text-basic.json", {
      hold: true,
      recipients: [],
    });
    const out = await createContent("alice", "text-basic.json", {
      recipients: [],
    });
    const patch = (id: string, body: unknown) =>
      call(t.access_token, "PATCH", `/api/content/${id}`, body);
    const text = { contentType: "text", text: "Rewritten." };
    expectStatus(await patch(held.id, { title: "Changed" }), 200);
    expectStatus(
      await call(t.access_token, "PUT", `/api/content/${held.id}/body`, text),
      200,
    );
    const seen = await getJson("alice", `/api/content/${held.id}`);
    expect(seen.changedBy).toBe(`Editor ${stamp}`);
    expect(seen.sentBy).toBeNull();
    expectStatus(await patch(held.id, { status: "active" }), 403);
    expectStatus(await patch(held.id, { status: "revoked", title: "x" }), 403);
    expectStatus(await patch(out.id, { title: "Changed" }), 409, "released");
    expectStatus(
      await call(t.access_token, "PUT", `/api/content/${out.id}/body`, text),
      409,
      "released",
    );
    expectStatus(await patch(out.id, { status: "revoked" }), 200);
    expectStatus(
      await call(t.access_token, "DELETE", `/api/content/${held.id}`),
      403,
    );
  });

  it("P25-11 it sees the person's own items only, and nothing that opens one", async () => {
    const t = await tokens();
    const bobs = await createContent("bob", "text-basic.json", {
      recipients: [{ email: emails.alice(), allowedTiers: ["D"] }],
    });
    const mine = await createContent("alice", "text-basic.json", {
      recipients: [],
    });
    expectStatus(
      await call(t.access_token, "GET", `/api/content/${mine.id}`),
      200,
    );
    expectStatus(
      await call(t.access_token, "GET", `/api/content/${mine.id}/readers`),
      200,
    );
    expectStatus(
      await call(t.access_token, "GET", `/api/content/${bobs.id}`),
      404,
    );
    expectStatus(
      await call(t.access_token, "GET", `/api/content/${bobs.id}/readers`),
      403,
    );
    expectStatus(
      await call(t.access_token, "PATCH", `/api/content/${bobs.id}`, {
        status: "revoked",
      }),
      403,
    );
    expectStatus(
      await call(t.access_token, "POST", "/api/recipients/check", {
        emails: [emails.bob()],
      }),
      200,
    );
    for (const [method, path] of [
      ["POST", "/api/license"],
      ["POST", "/api/share"],
      ["GET", "/api/me/certs"],
      ["GET", "/api/admin/users"],
      ["GET", "/api/events"],
      ["GET", `/api/content/${mine.id}/access`],
      ["GET", "/api/content/received"],
    ] as const) {
      expectStatus(
        await call(
          t.access_token,
          method,
          path,
          method === "POST" ? { contentId: mine.id } : undefined,
        ),
        403,
      );
    }
  });

  it("P25-12 each scope allows only what it lists, and none without a token", async () => {
    const t = await tokens("alice", ["readers:read"]);
    const held = await createContent("alice", "text-basic.json", {
      hold: true,
      recipients: [],
    });
    expectStatus(await call(t.access_token, "GET", "/api/content"), 200);
    for (const [method, path, body] of [
      ["POST", "/api/content", fixture("text-basic.json")],
      ["POST", "/api/recipients/check", { emails: [emails.bob()] }],
      ["PATCH", `/api/content/${held.id}`, { title: "x" }],
      ["PATCH", `/api/content/${held.id}`, { status: "revoked" }],
      [
        "PUT",
        `/api/content/${held.id}/body`,
        { contentType: "text", text: "x" },
      ],
    ] as const) {
      const res = await call(t.access_token, method, path, body);
      expectStatus(res, 403);
      expect(res.headers["www-authenticate"]).toContain("insufficient_scope");
    }
    const none = await call("nonsense", "GET", "/api/content");
    expectStatus(none, 401);
    expect(none.headers["www-authenticate"]).toContain("invalid_token");
    expectStatus(await http(svc, "GET", "/api/content"), 401);
  });

  it("P25-13 the person can withdraw, and the service can give up, at once", async () => {
    const a = await tokens("bob");
    const list = await getJson("bob", "/api/oauth/grants");
    expect(list[0]).toMatchObject({ service: `Editor ${stamp}`, scopes: ALL });
    expectStatus(
      await http("carol", "DELETE", `/api/oauth/grants/${list[0].id}`),
      404,
    );
    for (const g of list)
      expectStatus(
        await http("bob", "DELETE", `/api/oauth/grants/${g.id}`),
        200,
      );
    expectStatus(await call(a.access_token, "GET", "/api/content"), 401);
    expect((await refresh(a.refresh_token)).data).toMatchObject({
      error: "invalid_grant",
    });
    const b = await tokens("bob");
    expectStatus(
      await form(svc, "/oauth/revoke", {
        client_id: serviceId,
        token: b.refresh_token,
      }),
      200,
    );
    expectStatus(await call(b.access_token, "GET", "/api/content"), 401);
    expectStatus(
      await form(svc, "/oauth/revoke", {
        client_id: serviceId,
        token: "unknown",
      }),
      200,
    );
  });

  it("P25-14 removing the person, or disabling the service, stops it", async () => {
    const theirs = await tokens(dana);
    expectStatus(await call(theirs.access_token, "GET", "/api/content"), 200);
    expectStatus(
      await http("alice", "DELETE", `/api/admin/users/${danaId}`),
      200,
    );
    expectStatus(await call(theirs.access_token, "GET", "/api/content"), 401);
    const mine = await tokens();
    expectStatus(
      await http("bob", "PATCH", `/api/admin/services/${serviceId}`, {
        status: "disabled",
      }),
      403,
    );
    expectStatus(
      await http("alice", "PATCH", `/api/admin/services/${serviceId}`, {
        status: "disabled",
      }),
      200,
    );
    expectStatus(await call(mine.access_token, "GET", "/api/content"), 401);
    expect((await refresh(mine.refresh_token)).data).toMatchObject({
      error: "invalid_client",
    });
    expectStatus(
      await http("alice", "PATCH", `/api/admin/services/${serviceId}`, {
        status: "active",
      }),
      200,
    );
    // Enabling it again brings no grant back.
    expectStatus(await call(mine.access_token, "GET", "/api/content"), 401);
  });
});
