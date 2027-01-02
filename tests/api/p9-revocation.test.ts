/**
 * @module tests/api/p9-revocation.test
 * Threat model T-08: a certificate revoked at the CA stops working within
 * seconds, without a server restart. The server rereads the CRL whenever the
 * file changes (server/utils/crl.ts, checked at most every 2 s). The person
 * stays active in the database throughout, so only the CRL can refuse them.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { http, PKI_OUT, PKI_USER_DOMAIN } from "../lib/drm.mjs";
import { expectStatus, sleep, userPki } from "./util";

/** The person whose certificate is revoked. */
const frank = `frank.${Date.now().toString(36)}@${PKI_USER_DOMAIN}`;
/**
 * One of testkit's files for him.
 * Called by: beforeAll.
 */
const file = (ext: string) =>
  readFileSync(join(PKI_OUT, "web", "users", `${frank}.${ext}`));
/** His user id. */
let frankId = "";
/** His certificate and key in memory, so that they outlive the revocation. */
let id: { cert: Buffer; key: Buffer };

describe("P9 certificate revocation reaches the server without a restart", () => {
  beforeAll(async () => {
    userPki("add", frank);
    id = { cert: file("crt"), key: file("key") }; // revoking deletes the key file
    const u = await http("alice", "POST", "/api/admin/users", {
      email: frank,
      displayName: "Frank",
    });
    expectStatus(u, 200);
    frankId = (u.data as any).id;
    expectStatus(
      await http("alice", "POST", `/api/admin/users/${frankId}/certs`, {
        certificate: id.cert.toString(),
      }),
      200,
    );
  }, 60_000);

  afterAll(async () => {
    if (frankId) await http("alice", "DELETE", `/api/admin/users/${frankId}`);
    try {
      userPki("revoke", frank);
    } catch {
      /* already revoked */
    }
  }, 60_000);

  it("P9-40 revoking at the CA (new CRL, database untouched) refuses the certificate within seconds", async () => {
    expectStatus(await http(id as any, "GET", "/api/whoami"), 200);
    userPki("revoke", frank); // revokes, and publishes a new CRL
    let res: any;
    const deadline = Date.now() + 8000;
    do {
      await sleep(500);
      res = await http(id as any, "GET", "/api/whoami");
    } while (res.status === 200 && Date.now() < deadline);
    expectStatus(res, 401, "revoked");
    // Everyone else is unaffected, and the admin list now shows the cert as revoked.
    expectStatus(await http("bob", "GET", "/api/whoami"), 200);
    const people = (await http("alice", "GET", "/api/admin/users"))
      .data as any[];
    const f = people.find((p) => p.email === frank);
    expect(f.certs.length).toBeGreaterThan(0);
    expect(f.certs.every((c: any) => c.state === "revoked")).toBe(true);
  }, 60_000);
});
