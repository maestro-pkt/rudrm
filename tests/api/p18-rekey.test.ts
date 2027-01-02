/**
 * @module tests/api/p18-rekey.test
 * While a user CA is being replaced: who is told, and who is left (site/maintain/change-ca.md).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { http, PKI_USER_DOMAIN } from "../lib/drm.mjs";
import { addIssuers } from "./issuers.ts";
import { expectStatus, getJson } from "./util.ts";

/** Her address, this run's own. */
const email = `heidi.${randomBytes(4).toString("hex")}@${PKI_USER_DOMAIN}`;
/** The extra CAs; see addIssuers(). */
let extra: Awaited<ReturnType<typeof addIssuers>>;
/** heidi's user id. */
let id: string;
/** heidi's certificate from the CA that is being replaced. */
let old: { cert: string; key: string };
/** The one from the new CA. */
let next: typeof old;

/**
 * /api/session, where `outdated` says the certificate's CA is on its way out.
 * Called by: P18-01, P18-02 and P18-03.
 */
const session = (who: typeof old) => getJson(who, "/api/session");
/**
 * The administrator's count of who has left Users CA A.
 * Called by: P18-02 and P18-03.
 */
const moving = async () =>
  (await getJson("alice", "/api/admin/rekey")).find(
    (m: any) => m.issuer === "users-a",
  );

beforeAll(async () => {
  extra = await addIssuers();
  const res = await http("alice", "POST", "/api/admin/users", {
    email,
    displayName: "heidi",
    canReceive: true,
  });
  expectStatus(res, 200);
  id = (res.data as { id: string }).id;
  old = extra.pki.leaf("heidi-old", email, "users-a", 700);
  next = extra.pki.leaf("heidi-new", email, "users-b", 701);
  expectStatus(
    await http("alice", "POST", `/api/admin/users/${id}/certs`, {
      certificate: old.cert,
    }),
    200,
  );
});

afterAll(async () => {
  extra.restore();
  if (id) await http("alice", "DELETE", `/api/admin/users/${id}`);
});

describe("P18 changing the user CA", () => {
  it("P18-01 says nothing while no CA is retiring", async () => {
    expect((await session(old)).outdated).toBe(false);
    expect(await getJson("alice", "/api/admin/rekey")).toEqual([]);
  });

  it("P18-02 tells a person on the retiring CA, and lists them for admins only", async () => {
    extra.list("users-a:retiring", "users-b", "services");
    // The server rereads the list within a few seconds.
    await new Promise((r) => setTimeout(r, 3000));
    expect((await session(old)).outdated).toBe(true);
    expect((await moving()).waiting).toContain(email);
    expectStatus(await http(old, "GET", "/api/admin/rekey"), 403);
  });

  it("P18-03 counts them as moved once the new certificate is added", async () => {
    const before = await moving();
    expectStatus(
      await http(old, "POST", "/api/me/certs", { certificate: next.cert }),
      200,
    );
    const after = await moving();
    expect(after.moved).toBe(before.moved + 1);
    expect(after.waiting).not.toContain(email);
    expect((await session(next)).outdated).toBe(false);
    expect((await session(old)).outdated).toBe(true);
  });
});
