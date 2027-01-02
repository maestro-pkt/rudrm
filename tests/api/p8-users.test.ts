/**
 * @module tests/api/p8-users.test
 * site/verify/test-plan.md phase 8, P8-50 to P8-58 - user numbers, adding a person,
 * enrolling a certificate issued outside the server by the PKI, and
 * removing a person. Certificates are issued for real by the PKI's testkit, in
 * its container, from the test PKI's users CA (site/configure/people.md).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { http, PKI_OUT, emails, PKI_USER_DOMAIN } from "../lib/drm.mjs";
import {
  createContent,
  expectStatus,
  getJson,
  license,
  psql,
  userPki,
} from "./util";

/** Makes this run's addresses unique. */
const stamp = Date.now().toString(36);
const dave = `dave.${stamp}@${PKI_USER_DOMAIN}`; // added, enrolled, then removed
const erin = `erin.${stamp}@${PKI_USER_DOMAIN}`; // revoked at the CA before enrollment
/**
 * An email as an identity: http() then loads users/<email>.crt. The cast gets it past the Who type.
 * Called by: P8-53, P8-56 and P8-57.
 */
const as = (email: string) => email as any;
/**
 * A person's certificate as PEM.
 * Called by: P8-54, P8-55, P8-56 and P8-57.
 */
const crt = (name: string) =>
  readFileSync(join(PKI_OUT, "web", "users", `${name}.crt`), "utf8");

/** dave's user id, once P8-51 has added him. */
let daveId = "";
/** erin's. */
let erinId = "";

describe("P8 user numbers", () => {
  it("P8-50 every person has a unique 7-digit user number, shown to admins", async () => {
    const rows = psql("select user_number from users")
      .split("\n")
      .filter(Boolean);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const n of rows) expect(n).toMatch(/^[1-9][0-9]{6}$/);
    expect(new Set(rows).size).toBe(rows.length);
    const list = await getJson("alice", "/api/admin/users");
    for (const u of list) expect(u.userNumber).toMatch(/^[1-9][0-9]{6}$/);
    // Each person sees their own number (the viewer's text watermark uses it).
    const bob = await getJson("bob", "/api/session");
    expect(bob.userNumber).toBe(
      list.find((u: any) => u.email === emails.bob()).userNumber,
    );
    // The database refuses anything else.
    expect(() =>
      psql(
        `update users set user_number = '0123456' where email = '${emails.carol()}'`,
      ),
    ).toThrow();
  });
});

describe("P8 adding and removing people", () => {
  beforeAll(() => {
    userPki("add", dave);
    userPki("add", erin);
    userPki("revoke", erin);
  }, 60_000);

  afterAll(async () => {
    if (erinId) await http("alice", "DELETE", `/api/admin/users/${erinId}`);
    try {
      userPki("revoke", dave);
    } catch {
      /* already removed */
    }
  }, 60_000);

  it("P8-51 an admin adds a person, who gets a fresh user number; others can't", async () => {
    expectStatus(
      await http("bob", "POST", "/api/admin/users", {
        email: dave,
        displayName: "Dave",
      }),
      403,
    );
    const res = await http("alice", "POST", "/api/admin/users", {
      email: dave.toUpperCase(),
      displayName: " Dave Test ",
    });
    expectStatus(res, 200);
    const u = res.data as any;
    daveId = u.id;
    expect(u.email).toBe(dave);
    expect(u.displayName).toBe("Dave Test");
    expect(u.userNumber).toMatch(/^[1-9][0-9]{6}$/);
    expect(u.portalUrl).toBeNull();
    const others = psql(
      `select count(*) from users where user_number = '${u.userNumber}'`,
    );
    expect(others).toBe("1");
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'user.created' and detail->>'userId' = '${daveId}'`,
      ),
    ).toBe("1");
    const e = await http("alice", "POST", "/api/admin/users", {
      email: erin,
      displayName: "Erin",
      canReceive: true,
    });
    expectStatus(e, 200);
    erinId = (e.data as any).id;
  });

  it("P8-52 bad or duplicate people are refused", async () => {
    expectStatus(
      await http("alice", "POST", "/api/admin/users", {
        email: `x/y@${PKI_USER_DOMAIN}`,
        displayName: "X",
      }),
      400,
      "email",
    );
    expectStatus(
      await http("alice", "POST", "/api/admin/users", {
        email: "no-at-sign",
        displayName: "X",
      }),
      400,
      "email",
    );
    expectStatus(
      await http("alice", "POST", "/api/admin/users", {
        email: `z.${stamp}@${PKI_USER_DOMAIN}`,
        displayName: "",
      }),
      400,
      "displayName",
    );
    expectStatus(
      await http("alice", "POST", "/api/admin/users", {
        email: `z.${stamp}@${PKI_USER_DOMAIN}`,
        displayName: "Z",
        userNumber: "1234567",
      }),
      400,
      "unknown",
    );
    expectStatus(
      await http("alice", "POST", "/api/admin/users", {
        email: dave,
        displayName: "Again",
      }),
      409,
      "already exists",
    );
  });

  it("P8-53 a person with no certificate can't sign in and isn't a recipient yet", async () => {
    expectStatus(
      await http(as(dave), "GET", "/api/whoami"),
      401,
      "not enrolled",
    );
    const dir = await getJson("bob", "/api/users/directory");
    expect(dir.some((d: any) => d.email === dave)).toBe(false);
  });

  it("P8-54 enrollment refuses keys, other people's and foreign certificates", async () => {
    /** Enrolls something as dave's certificate. */
    const post = (certificate: unknown, who = "alice") =>
      http(who as any, "POST", `/api/admin/users/${daveId}/certs`, {
        certificate,
      });
    expectStatus(await post(crt(dave), "bob"), 403);
    const key = readFileSync(
      join(PKI_OUT, "web", "users", `${dave}.key`),
      "utf8",
    );
    expectStatus(await post(crt(dave) + key), 400, "private key");
    expectStatus(await post(crt("alice")), 400, `for ${emails.alice()}`);
    expectStatus(
      await post(
        readFileSync(join(PKI_OUT, "pq", "devices", "device-01.crt"), "utf8"),
      ),
      400,
      "not issued by",
    );
    expectStatus(
      await post(
        readFileSync(
          join(PKI_OUT, "web", "issuers", "users-g1-p384.crt"),
          "utf8",
        ),
      ),
      400,
    );
    expectStatus(await post("hello"), 400);
    expect(
      psql(`select count(*) from certs where owner_id = '${daveId}'`),
    ).toBe("0");
  });

  it("P8-55 a certificate revoked at the CA can't be enrolled", async () => {
    expectStatus(
      await http("alice", "POST", `/api/admin/users/${erinId}/certs`, {
        certificate: crt(erin),
      }),
      400,
      "revocation list",
    );
  });

  it("P8-56 the right certificate enrolls once; the person signs in and can be addressed", async () => {
    const res = await http(
      "alice",
      "POST",
      `/api/admin/users/${daveId}/certs`,
      { certificate: crt(dave) },
    );
    expectStatus(res, 200);
    expect((res.data as any).subject).toContain(`CN=${dave}`);
    expectStatus(
      await http("alice", "POST", `/api/admin/users/${daveId}/certs`, {
        certificate: crt(dave),
      }),
      409,
      "already enrolled",
    );

    const who = await getJson(as(dave), "/api/whoami");
    expect(who.userId).toBe(daveId);
    const dir = await getJson("bob", "/api/users/directory");
    const entry = dir.find((d: any) => d.email === dave);
    expect(entry?.userNumber).toMatch(/^[1-9][0-9]{6}$/);
    const item = await createContent("alice", "text-basic.json", {
      title: "P8-56 addressed to a new person",
      recipients: [{ email: dave, allowedTiers: ["D"] }],
    });
    expectStatus(await license(as(dave), item.id, "D"), 200);
  });

  it("P8-57 removing a person ends their access at once and says what to run at the CA", async () => {
    const item = await createContent("alice", "text-basic.json", {
      title: "P8-57 removal",
      recipients: [{ email: dave, allowedTiers: ["D"] }],
    });
    const lic = await license(as(dave), item.id, "D");
    expectStatus(lic, 200);
    const licenseId = (lic.data as any).licenseId;

    expectStatus(
      await http("bob", "DELETE", `/api/admin/users/${daveId}`),
      403,
    );
    const me = psql(`select id from users where email = '${emails.alice()}'`);
    expectStatus(
      await http("alice", "DELETE", `/api/admin/users/${me}`),
      400,
      "yourself",
    );

    const res = await http("alice", "DELETE", `/api/admin/users/${daveId}`);
    expectStatus(res, 200);
    const r = res.data as any;
    expect(r.revokedCerts).toBe(1);
    expect(r.revokedLicenses).toContain(licenseId);
    expect(r.portalUrl).toBeNull();

    expectStatus(await http(as(dave), "GET", "/api/whoami"), 401);
    const dir = await getJson("bob", "/api/users/directory");
    expect(dir.some((d: any) => d.email === dave)).toBe(false);
    expect(
      psql(
        `select status || ',' || can_create || ',' || can_receive || ',' || is_admin from users where id = '${daveId}'`,
      ),
    ).toBe("disabled,false,false,false");
    expect(
      psql(
        `select count(*) from revocations where target_type = 'cert' and reason = 'user removed by admin' and target_id in (select id from certs where owner_id = '${daveId}')`,
      ),
    ).toBe("1");
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'user.removed' and detail->>'userId' = '${daveId}'`,
      ),
    ).toBe("1");
    expectStatus(
      await http("alice", "POST", `/api/admin/users/${daveId}/certs`, {
        certificate: crt(dave),
      }),
      409,
      "disabled",
    );
  });

  it("P10-03 removing a person leaves devices alone", async () => {
    const res = await http("alice", "POST", "/api/admin/users", {
      email: `fay.${stamp}@${PKI_USER_DOMAIN}`,
      displayName: "Fay",
    });
    expectStatus(res, 200);
    const fayId = (res.data as any).id;
    const before = psql("select count(*) from devices where status = 'active'");
    const del = await http("alice", "DELETE", `/api/admin/users/${fayId}`);
    expectStatus(del, 200);
    expect(del.data).not.toHaveProperty("revokedDevices");
    expect(psql("select count(*) from devices where status = 'active'")).toBe(
      before,
    );
  });
});

describe("P9 a disabled person's shares", () => {
  const patchBob = (status: string) =>
    http("alice", "PATCH", `/api/admin/users/${bobId}`, { status });
  let bobId = "";
  afterAll(async () => {
    if (bobId) await patchBob("active");
  });

  it("P9-135 disabling someone ends the shares they made, for good (T-64)", async () => {
    bobId = psql(`select id from users where email = '${emails.bob()}'`);
    const item = await createContent("alice", "text-basic.json");
    const shared = await http("bob", "POST", "/api/share", {
      contentId: item.id,
      sharedToEmail: emails.carol(),
      tier: "D",
      range: { kind: "range", startIndex: 0, endIndex: 1 },
    });
    expectStatus(shared, 200);
    expectStatus(await license("carol", item.id), 200);
    expectStatus(await patchBob("disabled"), 200);
    expectStatus(await license("carol", item.id), 403);
    expectStatus(await patchBob("active"), 200);
    expectStatus(await license("carol", item.id), 403);
    expect(
      psql(
        `select count(*) from shares where id = '${shared.data.shareId}' and revoked_at is not null`,
      ),
    ).toBe("1");
  });
});
