/**
 * @module tests/api/p23-integration.test
 * site/verify/test-plan.md phase 23: what an external editor or script needs.
 * The recipient check, retry-safe and held creation, and "who has read it".
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { emails, fixture, http, lease, openEvents } from "../lib/drm.mjs";
import { createContent, expectStatus, getJson, license, sleep } from "./util";

const stamp = Date.now();

/** The person `email`'s row in alice's report on `id`. */
const readerRow = async (id: string, email: string) =>
  (await getJson("alice", `/api/content/${id}/readers`)).readers.find(
    (r: any) => r.email === email,
  );

describe("P23 recipient check", () => {
  it("P23-01 says who can receive, naming only those, by email or user number", async () => {
    const bob = (await getJson("alice", "/api/users/directory")).find(
      (u: any) => u.email === emails.bob(),
    );
    const res = await http("alice", "POST", "/api/recipients/check", {
      emails: [
        ` ${emails.bob().toUpperCase()} `,
        "nobody@rudrm.test",
        emails.mallory(),
      ],
      userNumbers: [bob.userNumber],
    });
    expectStatus(res, 200);
    const [known, unknown, revoked, byNumber] = (res.data as any).results;
    expect(known).toMatchObject({
      status: "ok",
      email: emails.bob(),
      userNumber: bob.userNumber,
    });
    expect(unknown).toEqual({ query: "nobody@rudrm.test", status: "unknown" });
    expect(revoked).toEqual({
      query: emails.mallory(),
      status: "cannot_receive",
    });
    expect(byNumber).toMatchObject({ status: "ok", email: emails.bob() });
  });

  it("P23-02 needs a certificate and 1 to 100 strings", async () => {
    expectStatus(
      await http("none", "POST", "/api/recipients/check", {
        emails: ["a@b.test"],
      }),
      401,
    );
    for (const body of [
      {},
      { emails: "a@b.test" },
      { emails: [1] },
      { emails: Array(101).fill("a@b.test") },
    ]) {
      expectStatus(
        await http("alice", "POST", "/api/recipients/check", body),
        400,
      );
    }
  });
});

describe("P23 safe submission", () => {
  it("P23-03 a repeated externalRef returns the first item, per creator", async () => {
    const externalRef = `p23-03-${stamp}`;
    const first = await createContent("alice", "text-basic.json", {
      externalRef,
    });
    const again = await createContent("alice", "text-basic.json", {
      externalRef,
      title: "a retry",
    });
    expect(again.id).toBe(first.id);
    expect((again as any).existing).toBe(true);
    expect(again.segments).toEqual(first.segments);
    const found = await getJson(
      "alice",
      `/api/content?externalRef=${externalRef}`,
    );
    expect(found.total).toBe(1);
    expect(found.rows[0].id).toBe(first.id);
    const bobs = await createContent("bob", "text-basic.json", {
      externalRef,
      recipients: [],
    });
    expect(bobs.id).not.toBe(first.id);
  });

  it("P23-04 requests sent together with one externalRef make one item", async () => {
    const externalRef = `p23-04-${stamp}`;
    const body = fixture("text-basic.json", { externalRef });
    const both = await Promise.all([
      http("alice", "POST", "/api/content", body),
      http("alice", "POST", "/api/content", body),
    ]);
    for (const r of both) expectStatus(r, 200);
    expect((both[0]!.data as any).id).toBe((both[1]!.data as any).id);
    expect(
      (await getJson("alice", `/api/content?externalRef=${externalRef}`)).total,
    ).toBe(1);
  });

  it("P23-05 addresses are matched in any case, and nobody twice", async () => {
    const made = await createContent("alice", "text-basic.json", {
      recipients: [
        { email: ` ${emails.bob().toUpperCase()}`, allowedTiers: ["D"] },
      ],
    });
    expect(
      (await getJson("alice", `/api/content/${made.id}`)).recipients[0].email,
    ).toBe(emails.bob());
    expectStatus(
      await http(
        "alice",
        "POST",
        "/api/content",
        fixture("text-basic.json", {
          recipients: [
            { email: emails.bob(), allowedTiers: ["D"] },
            { email: emails.bob().toUpperCase(), allowedTiers: ["D"] },
          ],
        }),
      ),
      400,
      "given twice",
    );
  });

  it("P23-06 a held item is the creator's alone until released, then announced", async () => {
    const events = openEvents("bob");
    await events.ready;
    const made = await createContent("alice", "text-basic.json", {
      hold: true,
      title: `P23-06 ${stamp}`,
    });
    expect(made.status).toBe("draft");
    const listed = async () =>
      (await getJson("bob", "/api/content/received?limit=100")).rows.some(
        (r: any) => r.contentId === made.id,
      );
    expect(await listed()).toBe(false);
    expectStatus(await http("bob", "GET", `/api/content/${made.id}`), 404);
    expectStatus(await license("bob", made.id), 403, "not active");

    expectStatus(
      await http("alice", "PATCH", `/api/content/${made.id}`, {
        status: "active",
      }),
      200,
    );
    await sleep(500);
    expect(
      events.events.some(
        (e: any) => e.type === "new-content" && e.json.contentId === made.id,
      ),
    ).toBe(true);
    events.close();
    expect(await listed()).toBe(true);
    expectStatus(await license("bob", made.id), 200);
  });
});

describe("P23 who has read it", () => {
  let item: Awaited<ReturnType<typeof createContent>>;
  let leaseId: string;

  beforeAll(async () => {
    item = await createContent("alice", "text-basic.json", {
      title: `P23 readers ${stamp}`,
    });
  });

  it("P23-07 lists someone who never opened it, and only for the creator", async () => {
    expect(await readerRow(item.id, emails.bob())).toMatchObject({
      via: ["addressed"],
      firstOpened: null,
      openCount: 0,
      channels: [],
      printed: 0,
      secondsViewed: 0,
      partsSeen: 0,
      partsTotal: 4,
    });
    expectStatus(
      await http("bob", "GET", `/api/content/${item.id}/readers`),
      403,
    );
    expectStatus(
      await http("carol", "GET", `/api/content/${item.id}/readers`),
      403,
    );
  });

  it("P23-08 records opening, and tells the creator the first time only", async () => {
    const events = openEvents("alice");
    await events.ready;
    const opened = () =>
      events.events.filter(
        (e: any) => e.type === "first-opened" && e.json.contentId === item.id,
      ).length;
    const lic = await license("bob", item.id);
    expectStatus(lic, 200);
    const l: any = await lease(
      "bob",
      (lic.data as any).licenseId,
      item.segments.map((s) => s.id),
    );
    leaseId = l.leaseId;
    await sleep(500);
    expect(opened()).toBe(1);
    expectStatus(await license("bob", item.id), 200);
    await sleep(500);
    expect(opened()).toBe(1);
    events.close();
    const row = await readerRow(item.id, emails.bob());
    expect(row).toMatchObject({ openCount: 2, channels: ["viewer"] });
    expect(row.firstOpened).toBeTruthy();
  });

  it("P23-09 counts no more seconds than have passed, and only leased parts", async () => {
    await sleep(2100);
    const report = () =>
      http("bob", "POST", `/api/content/${item.id}/reading`, {
        leaseId,
        seen: [
          { segmentIndex: 0, seconds: 3600 },
          { segmentIndex: 1, seconds: 1 },
          { segmentIndex: 99, seconds: 3600 },
        ],
      });
    const first = await report();
    expectStatus(first, 200);
    const added = (first.data as any).added;
    expect(added).toBeGreaterThanOrEqual(2);
    expect(added).toBeLessThan(20);
    expect(((await report()).data as any).added).toBeLessThanOrEqual(1); // no time has passed
    const row = await readerRow(item.id, emails.bob());
    expect(row.partsSeen).toBe(2);
    expect(row.secondsViewed).toBeGreaterThanOrEqual(added);
    expect(row.secondsViewed).toBeLessThan(added + 3);
  });

  it("P23-10 refuses a report without your own live lease for that item", async () => {
    const seen = [{ segmentIndex: 0, seconds: 5 }];
    expectStatus(
      await http("carol", "POST", `/api/content/${item.id}/reading`, {
        leaseId,
        seen,
      }),
      403,
    );
    const other = await createContent("alice", "text-basic.json");
    expectStatus(
      await http("bob", "POST", `/api/content/${other.id}/reading`, {
        leaseId,
        seen,
      }),
      403,
    );
    expectStatus(
      await http("bob", "POST", `/api/content/${item.id}/reading`, {
        leaseId,
        seen: [{ segmentIndex: "0" }],
      }),
      400,
    );
  });

  it("P23-11 a shared-to person is listed too; deleting the item removes the report", async () => {
    expectStatus(
      await http("bob", "POST", "/api/share", {
        contentId: item.id,
        sharedToEmail: emails.carol(),
        tier: "D",
        range: { kind: "range", startIndex: 0, endIndex: 0 },
      }),
      200,
    );
    expect(await readerRow(item.id, emails.carol())).toMatchObject({
      via: ["shared"],
      openCount: 0,
    });
    expectStatus(await http("alice", "DELETE", `/api/content/${item.id}`), 200);
    expectStatus(
      await http("alice", "GET", `/api/content/${item.id}/readers`),
      404,
    );
  });
});
