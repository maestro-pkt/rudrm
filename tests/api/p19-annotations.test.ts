/**
 * @module tests/api/p19-annotations.test
 * site/verify/test-plan.md phase 19: a viewer's private annotations on an item
 * (server/utils/annotations.ts). Dates are moved in Postgres, so nothing waits
 * for real time to pass.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { aesGcmDecrypt, CONTAINERS, emails, http, lease } from "../lib/drm.mjs";
import { restartApp } from "../lib/test-stack.mjs";
import {
  createContent,
  expectStatus,
  getJson,
  license,
  psql,
  sleep,
  type Who,
} from "./util";

/** What createContent() returns. */
type Item = Awaited<ReturnType<typeof createContent>>;
/** The note's text, which must not turn up in the database or the audit log. */
const SECRET = "Enter stage left, wait for the lamp";
/** Both tiers, with sharing on D. canAnnotate is left out: it is on by default. */
const rules = [
  { tier: "D", canView: true, canShare: true, canShareWhole: true },
  { tier: "E", canView: true },
];

/**
 * A new item from alice, addressed to bob.
 * Called by: beforeAll, P19-04, P19-05, P19-06, P19-07 and other tests here.
 */
const make = (overrides = {}) =>
  createContent("alice", "text-basic.json", {
    title: `P19 ${Date.now()}`,
    policies: rules,
    ...overrides,
  });
/**
 * The id of the item's segment `i`.
 * Called by: P19-01, P19-03, P19-04, P19-05, P19-06 and other tests here.
 */
const seg = (item: Item, i: number) =>
  item.segments.find((s) => s.segmentIndex === i)!.id;
/**
 * A margin note at the start of segment `s`.
 * Called by: P19-01, P19-03, P19-04, P19-05, P19-06 and other tests here.
 */
const note = (s: string, text = SECRET) => ({
  k: "note",
  side: "l",
  color: "blue",
  text,
  at: { s, o: 0 },
  dy: 0,
});

/**
 * A license and lease on everything the person can see, like the viewer.
 * Called by: P19-01, P19-03, P19-04, P19-05, P19-06 and other tests here.
 */
async function open(who: Who, id: string) {
  const lic = await license(who, id);
  expectStatus(lic, 200);
  const ids = (await getJson(who, `/api/content/${id}`)).segments.map(
    (s: any) => s.id,
  );
  const l: any = await lease(who, (lic.data as any).licenseId, ids);
  expect(l.status, l.error).toBe(200);
  return { ...l, licenseId: (lic.data as any).licenseId as string };
}
/**
 * Saves changes under a lease.
 * Called by: bad(), P19-01, P19-03, P19-04, P19-05 and other tests here.
 *
 * @param put - annotations to add or replace: `{ id, data }`.
 * @param remove - those to delete: `{ id, rev }`.
 */
const save = (
  who: Who,
  leaseId: string,
  put: unknown[] = [],
  remove: unknown[] = [],
) => http(who, "POST", "/api/annotations", { leaseId, put, remove });
/**
 * What the viewer would show: the blob, opened with the key from the lease.
 * Called by: P19-01, P19-03, P19-05, P19-07, P19-08 and other tests here.
 *
 * @param l - open()'s result.
 */
async function read(
  who: Who,
  l: any,
): Promise<{ id: string; rev: number; data: any }[]> {
  const res = await getJson(who, `/api/annotations?leaseId=${l.leaseId}`);
  if (!res.layerId) return [];
  expect(l.annotations?.layerId).toBe(res.layerId);
  return JSON.parse(
    aesGcmDecrypt(l.annotations.dek, Buffer.from(res.blob, "base64")).toString(
      "utf8",
    ),
  );
}
/**
 * How many people's layers the item has.
 * Called by: P19-01, P19-09 and P19-11.
 */
const layers = (id: string) =>
  Number(
    psql(`select count(*) from annotation_layers where content_id = '${id}'`),
  );

describe("P19 annotations", () => {
  let item: Item;
  const id = randomUUID();
  beforeAll(async () => {
    item = await make();
  });

  it("P19-01 a saved annotation comes back under a new lease, for its author only", async () => {
    const first = await open("bob", item.id);
    expect(first.annotations).toBeUndefined();
    const saved = await save("bob", first.leaseId, [
      { id, data: note(seg(item, 0)) },
    ]);
    expectStatus(saved, 200);
    expect((saved.data as any).revs[id]).toBe(1);
    const days =
      (new Date((saved.data as any).keptUntil).getTime() - Date.now()) / 864e5;
    expect(days).toBeGreaterThan(89.9);
    expect(days).toBeLessThan(90.1);

    const again = await open("bob", item.id);
    expect(await read("bob", again)).toEqual([
      { id, rev: 1, data: note(seg(item, 0)) },
    ]);

    // alice made the item and is an administrator: she gets her own (empty) layer, never bob's.
    const owner = await open("alice", item.id);
    expect(owner.annotations).toBeUndefined();
    expect(
      (await getJson("alice", `/api/annotations?leaseId=${owner.leaseId}`))
        .layerId,
    ).toBeNull();
    for (const who of ["alice", "carol"] as const) {
      expectStatus(
        await http(who, "GET", `/api/annotations?leaseId=${again.leaseId}`),
        403,
        "does not belong to you",
      );
      expectStatus(
        await save(who, again.leaseId, [{ id, data: note(seg(item, 0)) }]),
        403,
        "does not belong to you",
      );
    }
    expectStatus(
      await http("none", "GET", `/api/annotations?leaseId=${again.leaseId}`),
      401,
    );
    // Erasing is by item, and only ever one's own.
    expect(
      (await http("alice", "DELETE", `/api/annotations/${item.id}`)).data,
    ).toEqual({ deleted: false });
    expect(layers(item.id)).toBe(1);
  });

  it("P19-02 nothing readable is stored or logged", () => {
    const all = psql(
      `select coalesce(string_agg(a.ciphertext, ' '), '') from annotations a join annotation_layers l on l.id = a.layer_id where l.content_id = '${item.id}'`,
    );
    expect(all.length).toBeGreaterThan(20);
    expect(Buffer.from(all, "base64").toString("latin1")).not.toContain("lamp");
    const log = psql(
      `select string_agg(event_type || detail::text, ' ') from audit_log where content_id = '${item.id}'`,
    );
    expect(log).toContain("annotations.created");
    expect(log).not.toContain("lamp");
    expect(log).not.toContain(id);
  });

  it("P19-03 the last change wins, and an edit beats a deletion of what it replaced", async () => {
    const l = await open("bob", item.id);
    expect(
      (
        (
          await save("bob", l.leaseId, [
            { id, data: note(seg(item, 0), "Second") },
          ])
        ).data as any
      ).revs[id],
    ).toBe(2);
    expectStatus(await save("bob", l.leaseId, [], [{ id, rev: 1 }]), 200); // another tab, still showing the first
    expect((await read("bob", l)).map((a) => a.data.text)).toEqual(["Second"]);
    const extra = randomUUID();
    await save("bob", l.leaseId, [
      { id: extra, data: note(seg(item, 1), "Extra") },
    ]);
    expectStatus(
      await save("bob", l.leaseId, [], [{ id: extra, rev: 1 }]),
      200,
    );
    expect((await read("bob", l)).map((a) => a.id)).toEqual([id]);
  });

  it("P19-04 malformed annotations are refused", async () => {
    const l = await open("bob", item.id);
    const other = await make();
    const s = seg(item, 0);
    /** Expects this annotation to be refused with 400 and `message`. */
    const bad = async (data: unknown, message: string) =>
      expectStatus(
        await save("bob", l.leaseId, [{ id: randomUUID(), data }]),
        400,
        message,
      );
    await bad({ k: "script" }, "unknown kind");
    await bad({ ...note(s), color: "red;}" }, "bad color");
    await bad({ ...note(s), html: "<b>" }, "unexpected field");
    await bad(note(s, "x".repeat(5001)), "bad text");
    await bad(note(seg(other, 0)), "outside this lease");
    await bad(
      {
        k: "ink",
        shape: "pen",
        color: "red",
        w: 50,
        at: { s, o: 0 },
        pts: [0, 0, 1, 1],
      },
      "bad w",
    );
    await bad({ k: "margins", l: 1e6, r: 0 }, "bad l");
    expectStatus(
      await save("bob", l.leaseId, [{ id: "nope", data: note(s) }]),
      400,
      "UUID",
    );
    expectStatus(
      await save("bob", l.leaseId, [
        { id, data: note(s) },
        { id, data: note(s) },
      ]),
      400,
      "twice",
    );
    expectStatus(await save("bob", "nope"), 400, "UUID");
    expectStatus(
      await save(
        "bob",
        l.leaseId,
        Array.from({ length: 501 }, () => ({
          id: randomUUID(),
          data: note(s),
        })),
      ),
      400,
      "at most 500",
    );
  });

  it("P19-05 the layer survives the window closing, can't be read then, and is back after an extension", async () => {
    const it5 = await make();
    const before = await open("bob", it5.id);
    await save("bob", before.leaseId, [{ id, data: note(seg(it5, 0)) }]);
    psql(
      `update content set not_before = now() - interval '2 hours', not_after = now() - interval '1 hour' where id = '${it5.id}'`,
    );
    psql(
      `update leases set expires_at = now() - interval '1 hour' where id = '${before.leaseId}'`,
    );
    expectStatus(
      await license("bob", it5.id),
      403,
      "outside its access window",
    );
    expectStatus(
      await http("bob", "GET", `/api/annotations?leaseId=${before.leaseId}`),
      401,
      "lease expired",
    );

    const row = (await getJson("bob", "/api/content/received")).rows.find(
      (r: any) => r.contentId === it5.id,
    );
    expect(row.status).toBe("closed");
    expect(new Date(row.annotationsKeptUntil).getTime()).toBeGreaterThan(
      Date.now() + 89 * 864e5,
    );

    const asked = await http("bob", "POST", "/api/extension-requests", {
      contentId: it5.id,
    });
    expectStatus(asked, 200);
    const until = new Date(Date.now() + 3600e3).toISOString();
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/extension-requests/${(asked.data as any).requestId}/decide`,
        { decision: "approve", until },
      ),
      200,
    );
    expect((await read("bob", await open("bob", it5.id)))[0]!.data.text).toBe(
      SECRET,
    );
  });

  it("P19-06 a note can still be saved for two minutes after the view ends, and no longer", async () => {
    const it6 = await make();
    const l = await open("bob", it6.id);
    const put = [{ id, data: note(seg(it6, 0)) }];
    psql(
      `update leases set expires_at = now() - interval '1 minute' where id = '${l.leaseId}'`,
    );
    expectStatus(
      await http("bob", "GET", `/api/annotations?leaseId=${l.leaseId}`),
      401,
      "lease expired",
    );
    expectStatus(await save("bob", l.leaseId, put), 200);
    psql(
      `update leases set expires_at = now() - interval '3 minutes' where id = '${l.leaseId}'`,
    );
    expectStatus(await save("bob", l.leaseId, put), 401, "lease expired");
    psql(
      `update leases set expires_at = now() + interval '3 minutes' where id = '${l.leaseId}'`,
    );
    psql(
      `update licenses set revoked_at = now() - interval '1 minute' where id = '${l.licenseId}'`,
    );
    expectStatus(await save("bob", l.leaseId, put), 200);
    psql(
      `update licenses set revoked_at = now() - interval '3 minutes' where id = '${l.licenseId}'`,
    );
    expectStatus(await save("bob", l.leaseId, put), 401, "license revoked");
  });

  it("P19-07 the creator can turn annotating off: existing annotations stay readable", async () => {
    const it7 = await make();
    const meta = await getJson("bob", `/api/content/${it7.id}`);
    expect(
      meta.policies.map((p: any) => p.canAnnotate),
      "on unless the creator says otherwise",
    ).toEqual([true, true]);
    await save("bob", (await open("bob", it7.id)).leaseId, [
      { id, data: note(seg(it7, 0)) },
    ]);
    expectStatus(
      await http("alice", "PATCH", `/api/content/${it7.id}`, {
        policies: rules.map((r) => ({ ...r, canAnnotate: false })),
      }),
      200,
    );
    const l = await open("bob", it7.id);
    expect((await read("bob", l))[0]!.data.text).toBe(SECRET);
    expectStatus(
      await save("bob", l.leaseId, [{ id, data: note(seg(it7, 0), "New") }]),
      403,
      "annotating isn't allowed",
    );
    expectStatus(await save("bob", l.leaseId, [], [{ id, rev: 1 }]), 403);
    expect(
      (await http("bob", "DELETE", `/api/annotations/${it7.id}`)).data,
    ).toEqual({ deleted: true });
  });

  it("P19-08 someone who holds only a part doesn't get their annotations on the rest", async () => {
    const it8 = await make();
    /** alice shares `range` of the item with carol. */
    const shareWith = (range: object) =>
      http("alice", "POST", "/api/share", {
        contentId: it8.id,
        sharedToEmail: emails.carol(),
        tier: "D",
        range,
      });
    const whole = await shareWith({ kind: "whole" });
    expectStatus(whole, 200);
    const [a, b, both] = [randomUUID(), randomUUID(), randomUUID()];
    await save("carol", (await open("carol", it8.id)).leaseId, [
      { id: a, data: note(seg(it8, 0)) },
      { id: b, data: note(seg(it8, 2)) },
      {
        id: both,
        data: {
          k: "mark",
          style: "highlight",
          color: "amber",
          from: { s: seg(it8, 0), o: 0 },
          to: { s: seg(it8, 2), o: 4 },
        },
      },
    ]);
    expectStatus(
      await http(
        "alice",
        "POST",
        `/api/share/${(whole.data as any).shareId}/revoke`,
        {},
      ),
      200,
    );
    expectStatus(
      await shareWith({ kind: "range", startIndex: 0, endIndex: 1 }),
      200,
    );
    const l = await open("carol", it8.id);
    expect((await read("carol", l)).map((x) => x.id)).toEqual([a]);
    expectStatus(
      await save("carol", l.leaseId, [{ id: b, data: note(seg(it8, 2)) }]),
      400,
      "outside this lease",
    );
  });

  it("P19-09 deleting the item deletes everyone's annotations", async () => {
    const it9 = await make();
    const l = await open("bob", it9.id);
    await save("bob", l.leaseId, [{ id, data: note(seg(it9, 0)) }]);
    expectStatus(await http("alice", "DELETE", `/api/content/${it9.id}`), 200);
    expect(layers(it9.id)).toBe(0);
    expectStatus(
      await save("bob", l.leaseId, [{ id, data: note(seg(it9, 0)) }]),
      404,
    );
    expect(layers(it9.id)).toBe(0);
    expect(
      psql(
        `select detail->>'annotationLayers' from audit_log where event_type = 'content.deleted' and content_id = '${it9.id}'`,
      ),
    ).toBe("1");
  });

  it("P19-10 kms:rewrap moves the layer's key, and it still opens", async () => {
    const was = psql(
      `select wrapped_dek from annotation_layers where content_id = '${item.id}'`,
    );
    execFileSync(
      "docker",
      [
        "exec",
        CONTAINERS.nuxtMtls,
        "npm",
        "run",
        "-s",
        "kms:rewrap",
        "--",
        "--all",
        "--content",
        item.id,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(
      psql(
        `select wrapped_dek from annotation_layers where content_id = '${item.id}'`,
      ),
    ).not.toBe(was);
    expect((await read("bob", await open("bob", item.id)))[0]!.data.text).toBe(
      "Second",
    );
  });

  it("P19-11 opening the item restarts the 90 days; a layer past them is gone, then purged", async () => {
    /** Makes the layer last opened `days` days ago. */
    const at = (days: number) =>
      psql(
        `update annotation_layers set last_accessed_at = now() - interval '${days} days' where content_id = '${item.id}'`,
      );
    at(89);
    expect((await open("bob", item.id)).annotations).toBeDefined();
    expect(
      psql(
        `select last_accessed_at > now() - interval '1 minute' from annotation_layers where content_id = '${item.id}'`,
      ),
    ).toBe("t");
    at(91);
    const l = await open("bob", item.id);
    expect(l.annotations).toBeUndefined();
    expect(await read("bob", l)).toEqual([]);
    expect(layers(item.id), "not purged yet").toBe(1);
    // The purge runs shortly after the server starts, and every hour.
    restartApp();
    const end = Date.now() + 60_000;
    while (layers(item.id) && Date.now() < end) await sleep(1000);
    expect(layers(item.id)).toBe(0);
    expect(
      psql(
        `select count(*) > 0 from audit_log where event_type = 'annotations.purged'`,
      ),
    ).toBe("t");
  }, 240_000);
});
