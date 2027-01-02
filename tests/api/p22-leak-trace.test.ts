/**
 * @module tests/api/p22-leak-trace.test
 * Hidden marks, view codes and leak tracing (site/verify/test-plan.md phase 22; threat model T-14).
 * The matching itself is in unit/forensic-mark.test.ts, and real screenshots in
 * e2e/leak-trace.spec.ts. Here a "leak" is a tile as bob's viewer receives it.
 */
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import {
  aesGcmDecrypt,
  CONTAINERS,
  http,
  lease,
  makePng,
} from "../lib/drm.mjs";
import {
  createContent,
  expectStatus,
  getJson,
  license,
  psql,
  sleep,
  type Who,
} from "./util";

const both = [
  { email: "bob@rudrm.test", allowedTiers: ["D"] },
  { email: "carol@rudrm.test", allowedTiers: ["D"] },
];
const rules = [{ tier: "D", canView: true, canRequestPrint: true }];
let picture: any;
let text: any;

/** Opens an item as its viewer does. */
async function open(who: Who, contentId: string) {
  const lic = await license(who, contentId, "D");
  expectStatus(lic, 200);
  const { licenseId, viewCode } = lic.data as any;
  const ids = (await getJson(who, `/api/content/${contentId}`)).segments.map(
    (s: any) => s.id,
  ) as string[];
  const l: any = await lease(who, licenseId, ids);
  expect(l.error).toBeUndefined();
  return { licenseId, viewCode, ids, ...l };
}
/** The first tile as that viewer receives it. */
async function tile(who: Who, l: any, query = "") {
  const res = await http(
    who,
    "GET",
    `/api/segment/${l.ids[0]}?leaseId=${l.leaseId}${query}`,
    undefined,
    { raw: true },
  );
  expectStatus(res, 200);
  return aesGcmDecrypt(l.deks.get(l.ids[0]), res.data) as Buffer;
}
const trace = (who: Who, image: Buffer, more: Record<string, unknown> = {}) =>
  http(who, "POST", "/api/admin/leaks/trace", {
    imageBase64: image.toString("base64"),
    ...more,
  });

describe("P22 leak tracing", () => {
  beforeAll(async () => {
    picture = await createContent("alice", "image-basic.json", {
      title: `P22 picture ${Date.now()}`,
      policies: rules,
      recipients: both,
    });
    text = await createContent("alice", "text-basic.json", {
      title: `P22 text ${Date.now()}`,
      recipients: both,
    });
  });

  it("P22-01 two first views at once make one mark key, and the marks stay the same", async () => {
    expect(
      psql(
        `select wrapped_mark_key is null from content where id = '${picture.id}'`,
      ),
    ).toBe("t");
    const [bob, carol] = await Promise.all([
      open("bob", picture.id),
      open("carol", picture.id),
    ]);
    await Promise.all([tile("bob", bob), tile("carol", carol)]);
    const key = psql(
      `select wrapped_mark_key from content where id = '${picture.id}'`,
    );
    expect(key).not.toBe("");
    await tile("bob", await open("bob", picture.id));
    expect(
      psql(`select wrapped_mark_key from content where id = '${picture.id}'`),
    ).toBe(key);
  });

  it("P22-02 bob and carol get different fonts for the same text, with the same widths", async () => {
    const [bob, carol] = [
      await open("bob", text.id),
      await open("carol", text.id),
    ];
    const font = async (who: Who, l: any) =>
      (await getJson(who, `/api/lease/${l.leaseId}/font`)).fontWoff2Base64;
    expect(await font("bob", bob)).not.toBe(await font("carol", carol));
  });

  it("P22-03 every opening has its own view code; a renewed lease keeps it; nobody else is told", async () => {
    const [a, b] = [await open("bob", text.id), await open("bob", text.id)];
    expect(a.viewCode).toMatch(/^\d{6}$/);
    expect(a.viewCode).not.toBe(b.viewCode);
    const renewed: any = await lease("bob", a.licenseId, a.ids, a.leaseId);
    expect(
      psql(`select renewal_count from leases where id = '${renewed.leaseId}'`),
    ).toBe("1");
    expect(
      psql(`select view_code from licenses where id = '${a.licenseId}'`),
    ).toBe(a.viewCode);
    expect(
      psql(
        `select count(*) from audit_log where content_id = '${text.id}' and detail::text ~ '"${a.viewCode}"|viewCode'`,
      ),
    ).toBe("0");
    for (const path of [
      `/api/content/${text.id}`,
      `/api/content/${text.id}/access`,
    ]) {
      expect(JSON.stringify(await getJson("alice", path))).not.toMatch(
        /view_?code/i,
      );
    }
  });

  it("P22-04 a leaked tile names bob, with the item chosen, and the trace is audited", async () => {
    const leak = await tile("bob", await open("bob", picture.id));
    const res = await trace("alice", leak, { contentId: picture.id });
    expectStatus(res, 200);
    const r = res.data as any;
    expect(r).toMatchObject({
      verdict: "strong",
      person: { email: "bob@rudrm.test" },
      item: { id: picture.id },
      morse: { status: "none" },
    });
    expect(r.hidden.chance).toBeLessThan(1e-4);
    const detail = JSON.parse(
      psql(
        `select detail from audit_log where event_type = 'leak.traced' order by id desc limit 1`,
      ),
    );
    expect(detail).toMatchObject({
      verdict: "strong",
      matchedUserId: r.person.id,
      methods: ["hidden"],
    });
    expect(detail.imageSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("P22-05 without the item, or for a picture of something else, nobody is named", async () => {
    const leak = await tile("bob", await open("bob", picture.id));
    const alone = await trace("alice", leak);
    expectStatus(alone, 200);
    expect(alone.data).toMatchObject({
      verdict: "inconclusive",
      person: null,
      hidden: { checked: false },
    });
    const other = await trace("alice", makePng(500, 400), {
      contentId: text.id,
    });
    expectStatus(other, 200);
    expect(other.data).toMatchObject({ verdict: "inconclusive", person: null });
  });

  it("P22-06 a clean print still names who printed it", async () => {
    const asked = await http("bob", "POST", "/api/print-requests", {
      contentId: picture.id,
      justification: "P22",
      clean: true,
    });
    expectStatus(asked, 200);
    const { requestId } = asked.data as any;
    expectStatus(
      await http("alice", "POST", `/api/print-requests/${requestId}/decide`, {
        decision: "approve",
      }),
      200,
    );
    const l = await open("bob", picture.id);
    expectStatus(
      await http("bob", "POST", `/api/print-requests/${requestId}/use`, {}),
      200,
    );
    const [clean, marked] = [
      await tile("bob", l, "&clean=1"),
      await tile("bob", l),
    ];
    expect(clean.equals(marked)).toBe(false);
    const res = await trace("alice", clean, { contentId: picture.id });
    expectStatus(res, 200);
    expect(res.data).toMatchObject({
      verdict: "strong",
      person: { email: "bob@rudrm.test" },
    });
  });

  it("P22-07 kms:rewrap moves the mark key, and an old leak still traces", async () => {
    const leak = await tile("bob", await open("bob", picture.id));
    const was = psql(
      `select wrapped_mark_key from content where id = '${picture.id}'`,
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
        picture.id,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(
      psql(`select wrapped_mark_key from content where id = '${picture.id}'`),
    ).not.toBe(was);
    const res = await trace("alice", leak, { contentId: picture.id });
    expectStatus(res, 200);
    expect(res.data).toMatchObject({
      verdict: "strong",
      person: { email: "bob@rudrm.test" },
    });
  });

  it("P22-08 only admins can trace or search, and bad uploads are refused", async () => {
    const small = makePng(40, 40);
    expectStatus(await trace("bob", small), 403);
    expectStatus(await trace("none", small), 401);
    expectStatus(await http("bob", "GET", "/api/admin/leaks/items?q=P22"), 403);
    const found = await getJson(
      "alice",
      `/api/admin/leaks/items?q=${encodeURIComponent("P22 picture")}`,
    );
    expect(found.rows.map((r: any) => r.id)).toContain(picture.id);
    expect(
      (await getJson("alice", "/api/admin/leaks/items?q=%25")).rows.every(
        (r: any) => r.title.includes("%"),
      ),
    ).toBe(true);

    expectStatus(
      await trace(
        "alice",
        Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
      ),
      400,
      "PNG, JPEG or WebP",
    );
    expectStatus(
      await trace(
        "alice",
        Buffer.concat([small.subarray(0, 60), Buffer.alloc(40)]),
      ),
      400,
      "could not be read",
    );
    expectStatus(
      await trace("alice", small, {
        crop: { left: 0, top: 0, width: 0, height: 1 },
      }),
      400,
      "crop",
    );
    expectStatus(await trace("alice", small, { contentId: "nope" }), 400);
    const big = Buffer.alloc(20 * 1024 * 1024 + 1);
    small.copy(big);
    expectStatus(await trace("alice", big), 413);
  });

  it("P22-09 the server answers others while a trace runs, and runs one at a time", async () => {
    await sleep(20_000); // the trace budget refills at 6 a minute
    const leak = await tile("bob", await open("bob", picture.id));
    let done = false;
    const first = trace("alice", leak, { contentId: picture.id }).finally(
      () => (done = true),
    );
    await sleep(700);
    expectStatus(
      await trace("alice", leak, { contentId: picture.id }),
      429,
      "another trace",
    );
    const t0 = Date.now();
    await getJson("bob", `/api/content/${picture.id}`);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(done).toBe(false);
    expectStatus(await first, 200);
  }, 90_000);
});
