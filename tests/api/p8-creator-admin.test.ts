/**
 * @module tests/api/p8-creator-admin.test
 * site/verify/test-plan.md phase 8 - the creator and admin APIs behind the
 * milestone 8 pages: My content, the policy editor (PATCH), per-item access,
 * share revocation, and the admin role. The pages themselves are checked in
 * a browser by tests/manual/creator-browser.mjs.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  http,
  lease,
  openEvents,
  emails,
  CONTAINERS,
  PKI_USER_DOMAIN,
} from "../lib/drm.mjs";
import {
  createContent,
  expectStatus,
  getJson,
  license,
  psql,
  s3RootEnv,
  sleep,
  withDevice,
} from "./util";

/**
 * Edits an item.
 * Called by: P8-03, P8-04, P8-05, P8-06, P8-07 and other tests here.
 */
const patch = (who: "alice" | "bob" | "carol", id: string, body: unknown) =>
  http(who, "PATCH", `/api/content/${id}`, body);

/**
 * Wait for an SSE revoke for this license (events.next returns the first of a type).
 * Called by: P8-06, P8-07, P8-09 and P8-62.
 *
 * @returns false when none came within `ms`.
 */
async function revokeEvent(
  events: ReturnType<typeof openEvents>,
  licenseId: string,
  ms = 3000,
) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (
      events.events.some(
        (e: any) => e.type === "revoke" && e.json?.licenseId === licenseId,
      )
    )
      return true;
    await sleep(50);
  }
  return false;
}

/**
 * The item's segment ids in reading order, as this person sees them.
 * Called by: beforeAll, P8-05 and P8-16.
 */
async function segIds(
  who: "alice" | "bob" | "carol",
  id: string,
): Promise<string[]> {
  const meta = await getJson(who, `/api/content/${id}`);
  return [...meta.segments]
    .sort((a: any, b: any) => a.segmentIndex - b.segmentIndex)
    .map((s: any) => s.id);
}

describe("P8 my content + item detail", () => {
  let item: Awaited<ReturnType<typeof createContent>>;
  beforeAll(async () => {
    item = await createContent("alice", "text-basic.json", {
      title: "P8 list check",
    });
  });

  it("P8-01 GET /api/content lists the caller's own items with counts, and only theirs", async () => {
    const mine = (await getJson("alice", "/api/content")).rows;
    const row = mine.find((c: any) => c.id === item.id);
    expect(row).toMatchObject({
      title: "P8 list check",
      status: "active",
      segmentCount: 4,
      recipientCount: 1,
    });
    expect(mine[0].createdAt >= mine[mine.length - 1].createdAt).toBe(true); // newest first
    expect(
      (await getJson("bob", "/api/content")).rows.some(
        (c: any) => c.id === item.id,
      ),
    ).toBe(false);
    expectStatus(await http("none", "GET", "/api/content"), 401);
  });

  it("P8-60 list routes page with ?limit and ?offset and report the total", async () => {
    for (const path of [
      "/api/content",
      "/api/content/received",
      "/api/shares/inbox",
    ]) {
      const all = (await getJson("alice", `${path}?limit=100`)) as {
        rows: any[];
        total: number;
      };
      expect(all.total).toBeGreaterThanOrEqual(all.rows.length);
      const one = (await getJson("alice", `${path}?limit=1&offset=0`)) as {
        rows: any[];
        total: number;
      };
      expect(one.rows.length).toBe(Math.min(1, all.total));
      expect(one.total).toBe(all.total);
      if (all.rows.length > 1) {
        const next = (await getJson("alice", `${path}?limit=1&offset=1`)) as {
          rows: any[];
        };
        expect(JSON.stringify(next.rows[0])).toBe(JSON.stringify(all.rows[1]));
      }
      for (const bad of ["limit=0", "limit=101", "limit=x", "offset=-1"]) {
        expectStatus(await http("alice", "GET", `${path}?${bad}`), 400);
      }
    }
  });

  it("P8-02 the creator sees recipients with email and TTL; a recipient doesn't see them", async () => {
    const a = await getJson("alice", `/api/content/${item.id}`);
    expect(a.recipients).toEqual([
      expect.objectContaining({
        email: emails.bob(),
        allowedTiers: ["D"],
        leaseTtlOverrideSeconds: 600,
      }),
    ]);
    expect(a.maxOfflineGraceSeconds).toBe(0);
    expect(
      (await getJson("bob", `/api/content/${item.id}`)).recipients,
    ).toBeUndefined();
  });
});

describe("P8 policy editor (PATCH /api/content/:id)", () => {
  let item: Awaited<ReturnType<typeof createContent>>;
  beforeAll(async () => {
    item = await createContent("alice", "text-basic.json", {
      title: "P8 policy edits",
    });
  });

  it("P8-03 only the creator can edit; bad requests are 400", async () => {
    expectStatus(
      await patch("bob", item.id, { title: "x" }),
      403,
      "only the content creator",
    );
    expectStatus(await patch("alice", item.id, {}), 400, "nothing to change");
    expectStatus(
      await patch("alice", item.id, { color: "red" }),
      400,
      "unknown field",
    );
    expectStatus(
      await http(
        "alice",
        "PATCH",
        "/api/content/00000000-0000-4000-8000-000000000000",
        { title: "x" },
      ),
      404,
    );
  });

  it("P8-04 the merged state is validated like creation", async () => {
    const now = Date.now();
    expectStatus(
      await patch("alice", item.id, {
        notAfter: new Date(now - 7200e3).toISOString(),
      }),
      400,
      "notAfter must be after notBefore",
    );
    expectStatus(
      await patch("alice", item.id, { leaseTtlDefaultSeconds: 30 }),
      400,
      "between 60 and 3600",
    );
    // bob is addressed for D; dropping D without changing bob's row is refused, with a hint
    expectStatus(
      await patch("alice", item.id, { allowedTiers: ["E"] }),
      400,
      "change that recipient's tiers in the same request",
    );
    expectStatus(
      await patch("alice", item.id, { policies: [{ tier: "X" }] }),
      400,
      "not in allowedTiers",
    );
    expectStatus(
      await patch("alice", item.id, {
        recipients: [{ email: emails.alice(), allowedTiers: ["D"] }],
      }),
      400,
      "yourself",
    );
    expectStatus(
      await patch("alice", item.id, {
        recipients: [
          { email: `nobody@${PKI_USER_DOMAIN}`, allowedTiers: ["D"] },
        ],
      }),
      400,
      "no such recipient",
    );
    expectStatus(
      await patch("alice", item.id, {
        recipients: [
          { email: emails.carol(), allowedTiers: ["D"] },
          { email: emails.carol(), allowedTiers: ["D"] },
        ],
      }),
      400,
      "given twice",
    );
  });

  it("P8-05 window, TTL and rights edits are saved and the next lease uses the new TTL", async () => {
    const r = await patch("alice", item.id, {
      title: "P8 policy edits (renamed)",
      leaseTtlDefaultSeconds: 120,
      policies: [
        { tier: "D", canView: true, canShare: false },
        { tier: "E", canView: true },
      ],
      recipients: [{ email: emails.bob(), allowedTiers: ["D"] }], // no override: item default
    });
    expectStatus(r, 200);
    expect(r.data.changed).toEqual([
      "title",
      "leaseTtlDefaultSeconds",
      "policies",
      "recipients",
    ]);
    const meta = await getJson("alice", `/api/content/${item.id}`);
    expect(meta).toMatchObject({
      title: "P8 policy edits (renamed)",
      leaseTtlDefaultSeconds: 120,
    });
    expect(meta.policies.find((p: any) => p.tier === "D").canShare).toBe(false);
    expect(meta.recipients[0].leaseTtlOverrideSeconds).toBeNull();

    const lic = await license("bob", item.id);
    expectStatus(lic, 200);
    const l = await lease(
      "bob",
      lic.data.licenseId,
      (await segIds("bob", item.id)).slice(0, 1),
    );
    const ttl = (new Date(l.expiresAt).getTime() - Date.now()) / 1000;
    expect(ttl).toBeGreaterThan(100);
    expect(ttl).toBeLessThanOrEqual(121);
    // canShare is off for D now
    expectStatus(
      await http("bob", "POST", "/api/share", {
        contentId: item.id,
        tier: "D",
        sharedToEmail: emails.carol(),
        range: { kind: "range", startIndex: 0, endIndex: 0 },
      }),
      403,
    );
  });
});

describe("P8 removing access revokes at once", () => {
  let item: Awaited<ReturnType<typeof createContent>>;
  let ids: string[];
  let carolEvents: ReturnType<typeof openEvents>;
  let bobEvents: ReturnType<typeof openEvents>;

  beforeAll(async () => {
    item = await createContent("alice", "text-basic.json", {
      title: "P8 revocation",
      recipients: [
        { email: emails.bob(), allowedTiers: ["D"] },
        { email: emails.carol(), allowedTiers: ["E", "D"] },
      ],
    });
    ids = await segIds("alice", item.id);
    carolEvents = openEvents("carol");
    bobEvents = openEvents("bob");
    expect(await carolEvents.ready).toBe(200);
    expect(await bobEvents.ready).toBe(200);
    await carolEvents.next("ready");
    await bobEvents.next("ready");
  });
  afterAll(() => {
    carolEvents?.close();
    bobEvents?.close();
  });

  it("P8-06 narrowing a recipient's tiers revokes their license for the dropped tier only", async () => {
    const e = (
      await withDevice("carol", (att) => license("carol", item.id, "E", att))
    ).data.licenseId;
    const d = (await license("carol", item.id, "D")).data.licenseId;
    const r = await patch("alice", item.id, {
      recipients: [
        { email: emails.bob(), allowedTiers: ["D"] },
        { email: emails.carol(), allowedTiers: ["D"] },
      ],
    });
    expectStatus(r, 200);
    expect(r.data.revokedLicenses).toEqual([e]);
    expect(await revokeEvent(carolEvents, e)).toBe(true);
    expect((await lease("carol", e, ids.slice(0, 1))).error).toContain(
      "license revoked",
    );
    expect((await lease("carol", d, ids.slice(0, 1))).error).toBeUndefined();
  });

  it("P8-07 removing a recipient revokes their licenses and the shares they made, and those holders' licenses", async () => {
    // carol must not be addressed herself, or her access wouldn't depend on bob's share.
    expectStatus(
      await patch("alice", item.id, {
        recipients: [{ email: emails.bob(), allowedTiers: ["D"] }],
      }),
      200,
    );
    const bobLic = (await license("bob", item.id)).data.licenseId;
    const sh = await http("bob", "POST", "/api/share", {
      contentId: item.id,
      tier: "D",
      sharedToEmail: emails.carol(),
      range: { kind: "range", startIndex: 0, endIndex: 1 },
    });
    expectStatus(sh, 200);
    const carolLic = (await license("carol", item.id)).data.licenseId;
    expect(
      (await lease("carol", carolLic, ids.slice(0, 1))).error,
    ).toBeUndefined();

    const r = await patch("alice", item.id, { recipients: [] });
    expectStatus(r, 200);
    expect(r.data.revokedShares).toHaveLength(1);
    expect(r.data.revokedLicenses).toEqual(
      expect.arrayContaining([bobLic, carolLic]),
    );
    expect(await revokeEvent(bobEvents, bobLic)).toBe(true);
    expect(await revokeEvent(carolEvents, carolLic)).toBe(true);
    expectStatus(await license("carol", item.id), 403);
    const inbox = (await getJson("carol", "/api/shares/inbox")).rows.filter(
      (s: any) => s.contentId === item.id,
    );
    expect(inbox.map((s: any) => s.status)).toEqual(["revoked"]);
  });

  it("P8-08 dropping a tier from the item removes its rights row and its licenses", async () => {
    expectStatus(
      await patch("alice", item.id, {
        recipients: [{ email: emails.bob(), allowedTiers: ["D", "E"] }],
      }),
      200,
    );
    const bobE = (
      await withDevice("bob", (att) => license("bob", item.id, "E", att))
    ).data.licenseId;
    const r = await patch("alice", item.id, {
      allowedTiers: ["D"],
      recipients: [{ email: emails.bob(), allowedTiers: ["D"] }],
    });
    expectStatus(r, 200);
    expect(r.data.revokedLicenses).toContain(bobE);
    const meta = await getJson("alice", `/api/content/${item.id}`);
    expect(meta.allowedTiers).toEqual(["D"]);
    expect(meta.policies.map((p: any) => p.tier)).toEqual(["D"]);
  });

  it("P8-09 revoking the item revokes everything, blocks new licenses, and is final", async () => {
    const bobLic = (await license("bob", item.id)).data.licenseId;
    const r = await patch("alice", item.id, { status: "revoked" });
    expectStatus(r, 200);
    expect(r.data.revokedLicenses).toContain(bobLic);
    expect(await revokeEvent(bobEvents, bobLic)).toBe(true);
    expect([401, 403]).toContain((await license("bob", item.id)).status);
    expectStatus(
      await patch("alice", item.id, { status: "active" }),
      409,
      "content is revoked",
    );
    expect(
      (await getJson("alice", "/api/content")).rows.find(
        (c: any) => c.id === item.id,
      ).status,
    ).toBe("revoked");
  });
});

describe("P8 per-item access, share and license revocation", () => {
  let item: Awaited<ReturnType<typeof createContent>>;
  /** Made by bob, so that alice acts on it as an administrator. */
  let bobsItem: Awaited<ReturnType<typeof createContent>>;
  /** bob's share with carol: made in P8-10, revoked in P8-11. */
  let shareId: string;

  beforeAll(async () => {
    item = await createContent("alice", "text-basic.json", {
      title: "P8 access",
    });
    // bob's own item, so alice can act as admin rather than creator
    bobsItem = await createContent("bob", "text-basic.json", {
      title: "P8 bob's item",
      recipients: [{ email: emails.carol(), allowedTiers: ["D"] }],
    });
  });

  it("P8-10 the access list shows licenses (viewer kind) and shares with their state", async () => {
    const lic = (await license("bob", item.id)).data.licenseId;
    const sh = await http("bob", "POST", "/api/share", {
      contentId: item.id,
      tier: "D",
      sharedToEmail: emails.carol(),
      contextNote: "P8-10",
      range: { kind: "range", startIndex: 0, endIndex: 1 },
    });
    expectStatus(sh, 200);
    shareId = sh.data.shareId;
    const acc = await getJson("alice", `/api/content/${item.id}/access`);
    expect(acc.licenses.find((l: any) => l.id === lic)).toMatchObject({
      email: emails.bob(),
      kind: "viewer",
      state: "live",
      tier: "D",
    });
    expect(acc.shares[0]).toMatchObject({
      sharedBy: emails.bob(),
      sharedTo: emails.carol(),
      contextNote: "P8-10",
      state: "live",
    });
    expectStatus(
      await http("bob", "GET", `/api/content/${item.id}/access`),
      403,
    );
    // an admin who isn't the creator may look
    expectStatus(
      await http("alice", "GET", `/api/content/${bobsItem.id}/access`),
      200,
    );
    expectStatus(
      await http("carol", "GET", `/api/content/${bobsItem.id}/access`),
      403,
    );
  });

  it("P8-11 a share can be revoked by its sharer, not by its recipient; its holder's license goes too", async () => {
    expect(shareId).toBeTruthy();
    const carolLic = (await license("carol", item.id)).data.licenseId;
    expectStatus(
      await http("carol", "POST", `/api/share/${shareId}/revoke`),
      403,
    );
    const r = await http("bob", "POST", `/api/share/${shareId}/revoke`);
    expectStatus(r, 200);
    expect(r.data.revokedLicenses).toContain(carolLic);
    const acc = await getJson("alice", `/api/content/${item.id}/access`);
    expect(acc.shares[0].state).toBe("revoked");
  });

  it("P8-12 a revoked share doesn't hide a newer live one to the same person", async () => {
    // P8-11 revoked bob -> carol; bob shares again (fixed in utils/access.ts, 2026-12-08)
    expectStatus(
      await http("bob", "POST", "/api/share", {
        contentId: item.id,
        tier: "D",
        sharedToEmail: emails.carol(),
        range: { kind: "range", startIndex: 2, endIndex: 2 },
      }),
      200,
    );
    const meta = await getJson("carol", `/api/content/${item.id}`);
    expect(meta.accessVia).toBe("share");
    expect(meta.yourShareRange).toEqual({
      kind: "range",
      startIndex: 2,
      endIndex: 2,
    });
    expectStatus(await license("carol", item.id), 200);
  });

  it("P8-13 an admin can revoke a license on someone else's item; other users can't", async () => {
    const lic = (await license("carol", bobsItem.id)).data.licenseId;
    expectStatus(
      await http("carol", "POST", `/api/license/${lic}/revoke`),
      403,
    );
    expectStatus(
      await http("alice", "POST", `/api/license/${lic}/revoke`),
      200,
    );
    const revs = await getJson("alice", "/api/admin/revocations");
    expect(revs.find((r: any) => r.targetId === lic)).toMatchObject({
      targetType: "license",
      reason: "revoked by admin",
      revokedBy: emails.alice(),
    });
  });
});

describe("P8 admin", () => {
  /**
   * carol's user id.
   * Called by: P8-16 and P8-17.
   */
  const carolId = async () =>
    (await getJson("alice", "/api/admin/users")).find(
      (u: any) => u.email === emails.carol(),
    ).id;
  /**
   * alice's user id.
   * Called by: P8-17.
   */
  const aliceId = async () =>
    (await getJson("alice", "/api/admin/users")).find(
      (u: any) => u.email === emails.alice(),
    ).id;

  it("P8-14 admin routes need the admin role", async () => {
    for (const path of [
      "/api/admin/users",
      "/api/admin/revocations",
      "/api/admin/audit",
      "/api/admin/audit/verify",
    ]) {
      expectStatus(await http("bob", "GET", path), 403, "admin role required");
      expectStatus(await http("alice", "GET", path), 200);
    }
    expect((await getJson("alice", "/api/session")).isAdmin).toBe(true);
    expect((await getJson("bob", "/api/session")).isAdmin).toBe(false);
  });

  it("P8-15 the user list carries certs", async () => {
    const users = await getJson("alice", "/api/admin/users");
    const alice = users.find((u: any) => u.email === emails.alice());
    expect(alice).toMatchObject({ isAdmin: true, status: "active" });
    expect(alice.certs[0]).toMatchObject({
      hierarchy: "classical",
      state: "valid",
    });
    expect(alice).not.toHaveProperty("devices");
  });

  it("P8-16 disabling a user locks their cert out and revokes their licenses; re-enabling restores access", async () => {
    const id = await carolId();
    const item = await createContent("alice", "text-basic.json", {
      title: "P8 disable",
      recipients: [{ email: emails.carol(), allowedTiers: ["D"] }],
    });
    const lic = (await license("carol", item.id)).data.licenseId;
    try {
      const r = await http("alice", "PATCH", `/api/admin/users/${id}`, {
        status: "disabled",
      });
      expectStatus(r, 200);
      expect(r.data.revokedLicenses).toContain(lic);
      expectStatus(
        await http("carol", "GET", "/api/whoami"),
        401,
        "user not active",
      );
      expect(
        (await getJson("alice", "/api/users/directory")).some(
          (u: any) => u.email === emails.carol(),
        ),
      ).toBe(false);
    } finally {
      expectStatus(
        await http("alice", "PATCH", `/api/admin/users/${id}`, {
          status: "active",
        }),
        200,
      );
    }
    expectStatus(await http("carol", "GET", "/api/whoami"), 200);
    expect(
      (await lease("carol", lic, (await segIds("carol", item.id)).slice(0, 1)))
        .error,
    ).toContain("license revoked");
  });

  it("P8-17 an admin can't disable or demote themselves; bad bodies are 400", async () => {
    const id = await aliceId();
    expectStatus(
      await http("alice", "PATCH", `/api/admin/users/${id}`, {
        isAdmin: false,
      }),
      400,
      "yourself",
    );
    expectStatus(
      await http("alice", "PATCH", `/api/admin/users/${id}`, {
        status: "disabled",
      }),
      400,
      "yourself",
    );
    expectStatus(
      await http("alice", "PATCH", `/api/admin/users/${await carolId()}`, {
        status: "gone",
      }),
      400,
    );
    expectStatus(
      await http("alice", "PATCH", `/api/admin/users/${await carolId()}`, {
        role: "x",
      }),
      400,
      "unknown field",
    );
    expectStatus(
      await http("bob", "PATCH", `/api/admin/users/${await carolId()}`, {
        canReceive: false,
      }),
      403,
    );
  });

  it("P8-19 concurrent audit appends don't fork the chain", async () => {
    // Found 2026-12-08: two appends at once both chained onto the same row.
    const item = await createContent("alice", "text-basic.json", {
      title: "P8 audit race",
    });
    const from = Number(psql("select max(id) from audit_log"));
    const results = await Promise.all(
      Array.from({ length: 25 }, () => license("bob", item.id)),
    );
    for (const r of results) expectStatus(r, 200);
    const rows = psql(
      `select id || '|' || prev_hash || '|' || hash from audit_log where id >= ${from} order by id`,
    )
      .split("\n")
      .map((l) => l.split("|"));
    expect(rows.length).toBeGreaterThanOrEqual(26);
    for (let i = 1; i < rows.length; i++)
      expect(rows[i][1], `row ${rows[i][0]}`).toBe(rows[i - 1][2]);
  });

  it("P8-18 the audit log pages newest-first, and the chain is still intact after all of the above", async () => {
    const p1 = await getJson("alice", "/api/admin/audit?limit=3");
    expect(p1.rows).toHaveLength(3);
    expect(p1.rows[0].id).toBeGreaterThan(p1.rows[2].id);
    const p2 = await getJson(
      "alice",
      `/api/admin/audit?limit=3&before=${p1.nextBefore}`,
    );
    expect(p2.rows[0].id).toBeLessThan(p1.rows[2].id);
    expectStatus(await http("alice", "GET", "/api/admin/audit?limit=999"), 400);
    const types = new Set(
      (await getJson("alice", "/api/admin/audit?limit=200")).rows.map(
        (r: any) => r.eventType,
      ),
    );
    for (const t of [
      "content.updated",
      "share.revoked",
      "user.updated",
      "license.revoked",
    ])
      expect(types).toContain(t);
    expect(await getJson("alice", "/api/admin/audit/verify")).toMatchObject({
      ok: true,
    });
  });
});

describe("P8 delete content (DELETE /api/content/:id)", () => {
  let item: Awaited<ReturnType<typeof createContent>>;
  let bobLicense: string;
  /** A segment that bob has leased before the item is deleted. */
  let bobSegment: string;
  let bobEvents: ReturnType<typeof openEvents>;

  beforeAll(async () => {
    item = await createContent("alice", "text-basic.json", {
      title: "P8 delete check",
    });
    const lic = await license("bob", item.id);
    expectStatus(lic, 200);
    bobLicense = lic.data.licenseId;
    bobSegment = (await segIds("bob", item.id))[0];
    const l = await lease("bob", bobLicense, [bobSegment]);
    expect(l.error).toBeUndefined();
    bobEvents = openEvents("bob");
    expect(await bobEvents.ready).toBe(200);
    await bobEvents.next("ready");
  });
  afterAll(() => bobEvents?.close());

  it("P8-61 only the creator can delete; a device or no cert can't, and an unknown item is 404", async () => {
    expectStatus(
      await http("bob", "DELETE", `/api/content/${item.id}`),
      403,
      "only the content creator can delete it",
    );
    expectStatus(
      await http("carol", "DELETE", `/api/content/${item.id}`),
      403,
      "only the content creator can delete it",
    );
    expectStatus(
      await http("device-01", "DELETE", `/api/content/${item.id}`),
      401,
    );
    expectStatus(await http("none", "DELETE", `/api/content/${item.id}`), 401);
    expectStatus(
      await http(
        "alice",
        "DELETE",
        "/api/content/00000000-0000-0000-0000-000000000001",
      ),
      404,
      "not found",
    );
    expectStatus(await http("alice", "DELETE", "/api/content/not-a-uuid"), 400);
  });

  it("P8-62 delete removes the item everywhere, revokes live access at once, and deletes its blobs", async () => {
    const r = await http("alice", "DELETE", `/api/content/${item.id}`);
    expectStatus(r, 200);
    expect(r.data).toMatchObject({ deleted: true, blobsRemoved: 4 });
    expect(r.data.revokedLicenses).toContain(bobLicense);

    // The open viewer is told now, and the next lease is refused.
    expect(await revokeEvent(bobEvents, bobLicense)).toBe(true);
    const again = await lease("bob", bobLicense, [bobSegment]);
    expect(again.error).toContain("license revoked");
    expectStatus(await license("bob", item.id), 403);

    // Gone from the creator's list, the recipient's inbox and both detail routes.
    expect(
      (await getJson("alice", "/api/content?limit=100")).rows.some(
        (c: any) => c.id === item.id,
      ),
    ).toBe(false);
    expect(
      (await getJson("bob", "/api/content/received?limit=100")).rows.some(
        (c: any) => c.contentId === item.id,
      ),
    ).toBe(false);
    expectStatus(
      await http("alice", "GET", `/api/content/${item.id}`),
      404,
      "not found",
    );
    expectStatus(
      await http("bob", "GET", `/api/content/${item.id}`),
      404,
      "not found",
    );

    // The row is a tombstone (revoked, deleted_at set) so the audit log
    // still points at it, with its content.deleted entry.
    expect(
      psql(
        `select status || '|' || (deleted_at is not null) from content where id = '${item.id}'`,
      ),
    ).toBe("revoked|true");
    expect(
      psql(
        `select count(*) from audit_log where content_id = '${item.id}' and event_type = 'content.deleted'`,
      ),
    ).toBe("1");

    // The encrypted blob itself is gone from RustFS.
    expect(() =>
      execFileSync(
        "docker",
        [
          "run",
          "--rm",
          "--network",
          CONTAINERS.network("store"),
          ...s3RootEnv(),
          "amazon/aws-cli",
          "--endpoint-url",
          "https://rustfs:9000",
          "s3api",
          "head-object",
          "--bucket",
          "drm-content",
          "--key",
          `content/${item.id}/segments/0`,
        ],
        { encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
      ),
    ).toThrow();
  });

  it("P8-63 delete works on an already-revoked item and repeating it is harmless", async () => {
    const other = await createContent("alice", "text-basic.json", {
      title: "P8 delete revoked",
    });
    expectStatus(await patch("alice", other.id, { status: "revoked" }), 200);
    const first = await http("alice", "DELETE", `/api/content/${other.id}`);
    expectStatus(first, 200);
    expect(first.data.blobsRemoved).toBe(4);
    const again = await http("alice", "DELETE", `/api/content/${other.id}`);
    expectStatus(again, 200);
    expect(again.data.blobsRemoved).toBe(4);
    expect(
      psql(
        `select count(*) from audit_log where content_id = '${other.id}' and event_type = 'content.deleted'`,
      ),
    ).toBe("1");
    expect(
      (await getJson("alice", "/api/content?limit=100")).rows.some(
        (c: any) => c.id === other.id,
      ),
    ).toBe(false);
  });

  it("P8-64 the audit chain is still intact after the deletes", async () => {
    expect(await getJson("alice", "/api/admin/audit/verify")).toMatchObject({
      ok: true,
    });
  });
});
