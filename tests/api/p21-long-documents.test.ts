/** Long documents and the reader's place (site/verify/test-plan.md phase 21). */
import { expect, test } from "vitest";
import { fixture, http } from "../lib/drm.mjs";

const make = async (over: object) => {
  const made = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      contentType: "document",
      text: undefined,
      ...over,
    }),
  );
  return made;
};

test("P21-14 a document far over the old limits is accepted", async () => {
  const picture = `<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==">`;
  const made = await make({
    recipients: [],
    html: `${"<p>line</p>".repeat(2100)}${picture.repeat(40)}`,
  });
  expect(made.status).toBe(200);
}, 120_000);

test("P21-15 each reader's place is their own, and only for those with access", async () => {
  const made = await make({
    html: "<p>one</p><p>two</p><p>three</p>",
    recipients: [{ email: "bob@rudrm.test", allowedTiers: ["D"] }],
  });
  const id = (made.data as any).id;
  const place = async (who: string) =>
    ((await http(who, "GET", `/api/content/${id}`)).data as any).position;
  expect(await place("bob")).toBeNull();
  expect(
    (
      await http("bob", "PUT", `/api/content/${id}/position`, {
        segmentIndex: 2,
      })
    ).status,
  ).toBe(200);
  expect(await place("bob")).toBe(2);
  expect(
    (
      await http("bob", "PUT", `/api/content/${id}/position`, {
        segmentIndex: 1,
      })
    ).status,
  ).toBe(200);
  expect(await place("bob")).toBe(1);
  expect(await place("alice")).toBeNull();
  expect(
    (
      await http("carol", "PUT", `/api/content/${id}/position`, {
        segmentIndex: 1,
      })
    ).status,
  ).toBe(403);
  for (const bad of [-1, 3, 1.5, "1"]) {
    expect(
      (
        await http("bob", "PUT", `/api/content/${id}/position`, {
          segmentIndex: bad,
        })
      ).status,
    ).toBe(400);
  }
  expect((await http("alice", "DELETE", `/api/content/${id}`)).status).toBe(
    200,
  );
  expect(
    (
      await http("bob", "PUT", `/api/content/${id}/position`, {
        segmentIndex: 1,
      })
    ).status,
  ).toBe(404);
});

test("P21-21 a snippet reader's place is limited to the shared part", async () => {
  const made = await make({
    html: "<p>one</p><p>two</p><p>three</p>",
    recipients: [{ email: "bob@rudrm.test", allowedTiers: ["D"] }],
  });
  const id = (made.data as any).id;
  const share = await http("bob", "POST", "/api/share", {
    contentId: id,
    sharedToEmail: "carol@rudrm.test",
    range: { kind: "range", startIndex: 1, endIndex: 1 },
    tier: "D",
  });
  expect(share.status).toBe(200);
  const put = async (segmentIndex: number) =>
    (
      await http("carol", "PUT", `/api/content/${id}/position`, {
        segmentIndex,
      })
    ).status;
  expect(await put(1)).toBe(200);
  for (const outside of [0, 2, 9]) expect(await put(outside)).toBe(400);
});
