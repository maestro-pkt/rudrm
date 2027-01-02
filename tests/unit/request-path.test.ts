/**
 * @module tests/unit/request-path.test
 * The middleware that match on the request path must see the path the router matches: h3 decodes
 * percent-escapes before routing, so `/%61pi/share` reaches the /api/share handler (P9-134). Runs the
 * real middleware in a real h3 app.
 */
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createApp,
  defineEventHandler,
  toNodeListener,
} from "../../server/node_modules/h3/dist/index.mjs";

const crossSite = (await import("../../server/server/middleware/cross-site.ts"))
  .default;
const bodyLimit = (await import("../../server/server/middleware/body-limit.ts"))
  .default;
const rateLimit = (await import("../../server/server/middleware/rate-limit.ts"))
  .default;
const { requestPath } =
  await import("../../server/server/utils/request-path.ts");

const app = createApp();
app.use(bodyLimit);
app.use(crossSite);
app.use(
  defineEventHandler((event) => {
    event.context.mtls = {
      ownerType: "user",
      userId: "u",
      fingerprint: "F".repeat(64),
    };
  }),
);
app.use(rateLimit);
app.use(defineEventHandler((event) => ({ path: requestPath(event) })));
const server = createServer(toNodeListener(app));
beforeAll(
  () => new Promise<void>((done) => server.listen(0, "127.0.0.1", done)),
);
afterAll(() => void server.close());

/** A POST that only declares its length: the checks under test read headers alone. */
function post(
  path: string,
  headers: Record<string, string>,
  length = 0,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        method: "POST",
        path,
        headers: { ...headers, "content-length": String(length) },
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          req.destroy();
          resolve({ status: res.statusCode!, body });
        });
      },
    );
    req.on("error", reject);
    req.flushHeaders();
    if (!length) req.end();
  });
}

describe("requestPath", () => {
  const evil = { origin: "https://evil.example" };

  it.each(["/api/share", "/%61pi/share", "/%61pi/share?x=1", "/api/%73hare"])(
    "refuses a cross-site POST to %s",
    async (path) => {
      expect((await post(path, evil)).status).toBe(403);
    },
  );

  it("limits the body of an encoded route", async () => {
    expect((await post("/%61pi/content", {}, 49 * 1024 * 1024)).status).toBe(
      413,
    );
  });

  it("rate limits an encoded route in the same bucket as the plain one", async () => {
    const statuses = [];
    for (let i = 0; i < 100; i++)
      statuses.push((await post("/%61pi/license", {})).status);
    expect(statuses).toContain(429);
  });

  it("is the decoded path without the query, with an encoded slash kept", async () => {
    expect(JSON.parse((await post("/%61pi/a%2Fb?x=%61", {})).body).path).toBe(
      "/api/a%2Fb",
    );
  });
});
