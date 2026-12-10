// Threat model T-16: rate limits on the routes that issue rights or keys
// (server/middleware/rate-limit.ts). A token bucket per client certificate
// and route group, 60 at once by default. A throwaway person drains their own
// "share" bucket; nobody else is affected.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { http, PKI_OUT } from "../lib/drm.mjs";
import { expectStatus, userPki } from "./util";

const gina = `gina.${Date.now().toString(36)}@pq-drm.test`;
let ginaId = "";

describe("P9 rate limits", () => {
  beforeAll(async () => {
    userPki("add", gina);
    const u = await http("alice", "POST", "/api/admin/users", { email: gina, displayName: "Gina" });
    expectStatus(u, 200);
    ginaId = (u.data as any).id;
    const certificate = readFileSync(join(PKI_OUT, "classical", "users", `${gina}.crt`), "utf8");
    expectStatus(await http("alice", "POST", `/api/admin/users/${ginaId}/certs`, { certificate }), 200);
  }, 60_000);

  afterAll(async () => {
    if (ginaId) await http("alice", "DELETE", `/api/admin/users/${ginaId}`);
    try { userPki("remove", gina); } catch { /* already revoked */ }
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
    expect((await http(gina as any, "POST", "/api/license", {})).status).toBe(400);
  }, 60_000);
});
