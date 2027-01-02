/**
 * @module tests/api/p9-rate-limit.test
 * Threat model T-16: rate limits on the routes that issue rights or keys
 * (server/middleware/rate-limit.ts). A token bucket per client certificate
 * and route group, 60 at once by default. A throwaway person drains their own
 * "share" bucket; nobody else is affected.
 *
 * T-31/T-32 guards (content/segment/font groups, quota, SSE cap, no-store)
 * are asserted live only when the stack runs with small limits
 * (DRM_GUARDS=1: CONTENT_RATE_BURST=3, CONTENT_QUOTA_MAX_ITEMS=2,
 * CONTENT_QUOTA_MAX_BYTES=4000, SSE_MAX_PER_USER=2, from deploy/test-guards.env). The default
 * test stack raises those limits so the suite itself is not throttled; the
 * group/budget mapping is pinned unconditionally in
 * tests/unit/rate-content-sse.test.ts.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  fixture,
  http,
  openEvents,
  PKI_OUT,
  PKI_USER_DOMAIN,
} from "../lib/drm.mjs";
import { expectStatus, sleep, userPki } from "./util";

/** The person whose buckets the tests drain. */
const gina = `gina.${Date.now().toString(36)}@${PKI_USER_DOMAIN}`;
/** Her user id. */
let ginaId = "";
/** Whether the stack runs with the small limits. */
const GUARDS = process.env.DRM_GUARDS === "1";

describe("P9 rate limits", () => {
  beforeAll(async () => {
    userPki("add", gina);
    const u = await http("alice", "POST", "/api/admin/users", {
      email: gina,
      displayName: "Gina",
    });
    expectStatus(u, 200);
    ginaId = (u.data as any).id;
    const certificate = readFileSync(
      join(PKI_OUT, "web", "users", `${gina}.crt`),
      "utf8",
    );
    expectStatus(
      await http("alice", "POST", `/api/admin/users/${ginaId}/certs`, {
        certificate,
      }),
      200,
    );
  }, 60_000);

  afterAll(async () => {
    if (ginaId) await http("alice", "DELETE", `/api/admin/users/${ginaId}`);
    try {
      userPki("revoke", gina);
    } catch {
      /* already revoked */
    }
  }, 60_000);

  it("P9-41 a burst of share requests from one certificate gets 429 with Retry-After; other callers don't", async () => {
    const statuses: number[] = [];
    let limited: any;
    for (let i = 0; i < 80 && !limited; i++) {
      const r = await http(gina as any, "POST", "/api/share", {});
      statuses.push(r.status);
      if (r.status === 429) limited = r;
    }
    expect(limited, `no 429 after ${statuses.length} requests`).toBeDefined();
    expect(statuses.slice(0, 50).every((s) => s === 400)).toBe(true); // the burst is allowed through to the route
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    // Another certificate, same route, same source address: not limited.
    expectStatus(await http("bob", "POST", "/api/share", {}), 400);
    // Same certificate, another route group: not limited.
    expect((await http(gina as any, "POST", "/api/license", {})).status).toBe(
      400,
    );
  }, 60_000);

  // T-34: API responses must never be disk-cacheable (key material lives there).
  it("P9-104 every /api response carries Cache-Control: no-store (T-34)", async () => {
    for (const [who, method, path] of [
      ["alice", "GET", "/api/session"],
      ["alice", "GET", "/api/whoami"],
      ["none", "GET", "/api/session"],
    ] as const) {
      const r = await http(who as never, method, path);
      expect(r.headers["cache-control"], `${method} ${path}`).toContain(
        "no-store",
      );
    }
    // Non-API pages are unaffected (assets may be cached by the browser).
    const page = await http("alice", "GET", "/");
    expect(page.headers["cache-control"] ?? "").not.toContain("no-store");
  });

  it.skipIf(!GUARDS)(
    "P9-105 content creation is rate-limited per certificate (T-31)",
    async () => {
      // DRM_GUARDS stack: CONTENT_RATE_BURST=3. A fresh person creates until 429
      // (or the item quota, 413, if it binds first - either proves creation is
      // bounded; P9-106 pins the quota path precisely with its own person).
      let limited: any;
      for (let i = 0; i < 10 && !limited; i++) {
        const r = await http(
          gina as any,
          "POST",
          "/api/content",
          fixture("text-basic.json", { title: `guard ${i}` }),
        );
        if (r.status === 429) limited = r;
        else
          expect(
            [200, 413],
            `create ${i}: ${JSON.stringify(r.data)}`,
          ).toContain(r.status);
      }
      expect(limited, "no content 429 within burst+quota").toBeDefined();
      expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    },
    60_000,
  );

  it.skipIf(!GUARDS)(
    "P9-106 per-creator item quota refuses with 413 (T-31)",
    async () => {
      // Its own throwaway person, so P9-105's creates don't consume the quota.
      // DRM_GUARDS stack: CONTENT_QUOTA_MAX_ITEMS=2.
      const hank = `hank.${Date.now().toString(36)}@${PKI_USER_DOMAIN}`;
      userPki("add", hank);
      const u = await http("alice", "POST", "/api/admin/users", {
        email: hank,
        displayName: "Hank",
      });
      expectStatus(u, 200);
      const hankId = (u.data as any).id;
      const certificate = readFileSync(
        join(PKI_OUT, "web", "users", `${hank}.crt`),
        "utf8",
      );
      expectStatus(
        await http("alice", "POST", `/api/admin/users/${hankId}/certs`, {
          certificate,
        }),
        200,
      );
      try {
        let saw413 = false;
        for (let i = 0; i < 6 && !saw413; i++) {
          const r = await http(
            hank as any,
            "POST",
            "/api/content",
            fixture("text-basic.json", { title: `quota ${i}` }),
          );
          if (r.status === 413) {
            expect(String((r.data as any)?.statusMessage ?? "")).toMatch(
              /already have|delete one/,
            );
            saw413 = true;
          } else {
            expect(r.status, `create ${i}: ${JSON.stringify(r.data)}`).toBe(
              200,
            );
          }
        }
        expect(saw413, "quota 413 not reached (check DRM_GUARDS limits)").toBe(
          true,
        );
      } finally {
        await http("alice", "DELETE", `/api/admin/users/${hankId}`);
        try {
          userPki("revoke", hank);
        } catch {
          /* already revoked */
        }
      }
    },
    60_000,
  );

  it.skipIf(!GUARDS)(
    "P9-108 revoking an item frees no quota, deleting it does; storage is capped too (T-31)",
    async () => {
      // DRM_GUARDS stack: CONTENT_QUOTA_MAX_ITEMS=2, CONTENT_QUOTA_MAX_BYTES=4000.
      const ivy = `ivy.${Date.now().toString(36)}@${PKI_USER_DOMAIN}`;
      const u = await http("alice", "POST", "/api/admin/users", {
        email: ivy,
        displayName: "Ivy Throwaway",
      });
      expectStatus(u, 200);
      const ivyId = (u.data as any).id;
      userPki("add", ivy);
      const certificate = readFileSync(
        join(PKI_OUT, "web", "users", `${ivy}.crt`),
        "utf8",
      );
      expectStatus(
        await http("alice", "POST", `/api/admin/users/${ivyId}/certs`, {
          certificate,
        }),
        200,
      );
      // CONTENT_RATE_BURST=3 also applies here, and this makes five requests: wait out each 429.
      const create = async (extra: object = {}) => {
        for (;;) {
          const r = await http(ivy as any, "POST", "/api/content", {
            ...fixture("text-basic.json", { title: "stored" }),
            ...extra,
          });
          if (r.status !== 429) return r;
          await sleep(Number(r.headers["retry-after"]) * 1000);
        }
      };
      try {
        const big = await create({ text: "x".repeat(5000) });
        expectStatus(big, 413);
        expect(String((big.data as any)?.statusMessage ?? "")).toMatch(
          /storage quota/,
        );

        const first = await create();
        expectStatus(first, 200);
        expectStatus(await create(), 200);
        const id = (first.data as any).id;
        expectStatus(
          await http(ivy as any, "PATCH", `/api/content/${id}`, {
            status: "revoked",
          }),
          200,
        );
        expectStatus(await create(), 413);
        expectStatus(
          await http(ivy as any, "DELETE", `/api/content/${id}`),
          200,
        );
        expectStatus(await create(), 200);
      } finally {
        await http("alice", "DELETE", `/api/admin/users/${ivyId}`);
        try {
          userPki("revoke", ivy);
        } catch {
          /* already revoked */
        }
      }
    },
    150_000,
  );

  it.skipIf(!GUARDS)(
    "P9-107 SSE connections are capped per user (T-32)",
    async () => {
      // DRM_GUARDS stack: SSE_MAX_PER_USER=2.
      const a = openEvents("alice" as never);
      const b = openEvents("alice" as never);
      try {
        expect(await a.ready).toBe(200);
        expect(await b.ready).toBe(200);
        const c = openEvents("alice" as never);
        expect(await c.ready).toBe(429);
        c.close();
        // Another user is unaffected.
        const d = openEvents("bob" as never);
        expect(await d.ready).toBe(200);
        d.close();
      } finally {
        a.close();
        b.close();
      }
    },
    60_000,
  );
});
