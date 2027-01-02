/**
 * @module tests/api/p23-openapi.test
 * site/verify/test-plan.md phase 23: the OpenAPI description (server/shared/openapi.json) is what
 * the server answers. Response schemas are closed, so a field added to a route and not to the
 * description fails here.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import { emails, fixture, http, REPO } from "../lib/drm.mjs";
import { expectStatus } from "./util";

let spec: any;

/** Check `res` against what the description says `method` `path` answers with that status. */
function conforms(
  method: string,
  path: string,
  res: { status: number; data: unknown },
) {
  let response = spec.paths[path][method].responses[res.status];
  expect(response, `${method} ${path} documents no ${res.status}`).toBeTruthy();
  if (response.$ref)
    response = spec.components.responses[response.$ref.split("/").pop()];
  const ajv = new (Ajv2020 as any)({ strict: false, allErrors: true });
  (addFormats as any)(ajv);
  const schema = {
    ...response.content["application/json"].schema,
    components: spec.components,
  };
  expect(
    ajv.validate(schema, res.data),
    `${method} ${path}: ${ajv.errorsText()}`,
  ).toBe(true);
}

/** Call a route as `who` and check the answer. */
async function call(
  who: string,
  method: string,
  path: string,
  url = path,
  body?: unknown,
  status = 200,
) {
  const res = await http(who, method.toUpperCase(), url, body);
  expectStatus(res, status);
  conforms(method, path, res);
  return res.data as any;
}

describe("P23 OpenAPI", () => {
  it("P23-12 is served to certificate holders, and every path in it is a route", async () => {
    expectStatus(await http("none", "GET", "/api/openapi.json"), 401);
    const res = await http("alice", "GET", "/api/openapi.json");
    expectStatus(res, 200);
    spec = res.data;
    expect(spec.openapi).toBe("3.1.0");
    for (const [path, item] of Object.entries<any>(spec.paths)) {
      const file = path.slice(1).replace("{id}", "[id]");
      for (const method of Object.keys(item).filter(
        (m) => m !== "parameters",
      )) {
        const found = [
          `${file}.${method}.ts`,
          `${file}/index.${method}.ts`,
        ].some((f) =>
          existsSync(
            join(
              REPO,
              "server",
              "server",
              f.startsWith("api/") ? "" : "routes",
              f,
            ),
          ),
        );
        expect(found, `no route file for ${method} ${path}`).toBe(true);
      }
    }
  });

  it("P23-13 the answers match it, through an item's whole life", async () => {
    await call("alice", "get", "/api/session");
    await call("none", "get", "/api/session");
    await call("alice", "get", "/api/users/directory");
    await call("alice", "post", "/api/recipients/check", undefined, {
      emails: [emails.bob(), "no@rudrm.test"],
    });
    await call("alice", "post", "/api/recipients/check", undefined, {}, 400);
    const externalRef = `p23-13-${Date.now()}`;
    const body = fixture("text-basic.json", { externalRef, hold: true });
    const made = await call("alice", "post", "/api/content", undefined, body);
    await call("alice", "post", "/api/content", undefined, body);
    await call(
      "alice",
      "get",
      "/api/content",
      `/api/content?externalRef=${externalRef}`,
    );
    const one = `/api/content/${made.id}`;
    await call("alice", "patch", "/api/content/{id}", one, {
      status: "active",
    });
    await call("alice", "get", "/api/content/{id}", one);
    await call("bob", "get", "/api/content/{id}", one);
    await call("bob", "post", "/api/content", undefined, { title: "x" }, 400);
    await call("alice", "get", "/api/content/{id}/access", `${one}/access`);
    await call("alice", "get", "/api/content/{id}/readers", `${one}/readers`);
    await call(
      "bob",
      "get",
      "/api/content/{id}/readers",
      `${one}/readers`,
      undefined,
      403,
    );
    await call("alice", "delete", "/api/content/{id}", one);
  });

  it("P23-64 so do the invitation routes", async () => {
    const sent = await call("alice", "post", "/api/invitations", undefined, {
      email: `p23-64-${Date.now()}@invite.rudrm.test`,
    });
    await call("alice", "get", "/api/invitations");
    await call(
      "alice",
      "post",
      "/api/invitations",
      undefined,
      { email: "x@elsewhere.test" },
      400,
    );
    await call(
      "alice",
      "delete",
      "/api/invitations/{id}",
      `/api/invitations/${sent.id}`,
    );
  });

  it("P23-57 so does a new version", async () => {
    const made = await call(
      "alice",
      "post",
      "/api/content",
      undefined,
      fixture("text-basic.json"),
    );
    const one = `/api/content/${made.id}`;
    const body = { contentType: "text", text: "Another paragraph." };
    await call("alice", "put", "/api/content/{id}/body", `${one}/body`, body);
    await call("alice", "put", "/api/content/{id}/body", `${one}/body`, body);
    await call(
      "bob",
      "put",
      "/api/content/{id}/body",
      `${one}/body`,
      body,
      403,
    );
    await call("alice", "get", "/api/content/{id}", one);
    await call("alice", "get", "/api/content/{id}/readers", `${one}/readers`);
    await call("alice", "delete", "/api/content/{id}", one);
  });

  it("P23-45 so do the group routes", async () => {
    const group = await call("alice", "post", "/api/groups", undefined, {
      name: `p23-45-${Date.now()}`,
      members: [emails.bob()],
    });
    const one = `/api/groups/${group.id}`;
    await call("alice", "get", "/api/groups");
    await call("alice", "patch", "/api/groups/{id}", one, { members: [] });
    const made = await call(
      "alice",
      "post",
      "/api/content",
      undefined,
      fixture("text-basic.json", {
        recipients: [{ groupId: group.id, allowedTiers: ["D"] }],
      }),
    );
    await call(
      "alice",
      "patch",
      "/api/content/{id}",
      `/api/content/${made.id}`,
      { recipients: [{ groupId: group.id, allowedTiers: ["D"] }] },
    );
    await call(
      "alice",
      "delete",
      "/api/content/{id}",
      `/api/content/${made.id}`,
    );
    await call("alice", "delete", "/api/groups/{id}", one);
  });
});
