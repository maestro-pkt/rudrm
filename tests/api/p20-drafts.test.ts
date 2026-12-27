/**
 * @module tests/api/p20-drafts
 * site/verify/test-plan.md phase 20: drafts that invited people co-write before Protect
 * (server/api/drafts). A draft's state is a Yjs update; the server merges and relays it.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { http, emails } from "../lib/drm.mjs";
import { createContent, expectStatus, psql } from "./util";

// yjs is the server's own dependency
const Y = createRequire(new URL("../../server/package.json", import.meta.url))("yjs");

/** An update that sets `key` to `value` in the draft's shared map, as a client would send it. */
const change = (key: string, value: string) => {
  const doc = new Y.Doc();
  doc.getMap("meta").set(key, value);
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
};
/** The draft's shared map as the server holds it. */
const mapOf = (state: string) => {
  const doc = new Y.Doc();
  if (state) Y.applyUpdate(doc, Buffer.from(state, "base64"));
  return doc.getMap("meta").toJSON();
};
const send = (who: "alice" | "bob" | "carol", id: string, body: object) => http(who, "POST", `/api/drafts/${id}/updates`, { client: 1, ...body });

describe("P20 co-written drafts", () => {
  let id: string;
  beforeAll(async () => {
    const made = await http("alice", "POST", "/api/drafts", { title: `P20 draft ${Date.now()}` });
    expectStatus(made, 200);
    id = (made.data as any).id;
  });

  it("P20-01 only members see or change a draft", async () => {
    expectStatus(await http("bob", "GET", `/api/drafts/${id}`), 404);
    expectStatus(await send("bob", id, { update: change("a", "x") }), 404);
    expect((await http("bob", "GET", "/api/drafts")).data).not.toContainEqual(expect.objectContaining({ id }));
  });

  it("P20-02 the owner invites; both people's changes merge, encrypted at rest", async () => {
    expectStatus(await http("alice", "POST", `/api/drafts/${id}/members`, { email: emails.bob() }), 200);
    expectStatus(await send("alice", id, { update: change("fromAlice", "plaintext-alice") }), 200);
    expectStatus(await send("bob", id, { update: change("fromBob", "plaintext-bob") }), 200);
    const got = await http("bob", "GET", `/api/drafts/${id}`);
    expectStatus(got, 200);
    expect(mapOf((got.data as any).state)).toEqual({ fromAlice: "plaintext-alice", fromBob: "plaintext-bob" });
    expect((got.data as any).isOwner).toBe(false);
    const stored = psql(`select encode(decode(state, 'base64'), 'escape') from drafts where id = '${id}'`);
    expect(stored).not.toContain("plaintext-");
  });

  it("P20-03 only the owner invites, removes and deletes; a removed member is out at once", async () => {
    expectStatus(await http("bob", "POST", `/api/drafts/${id}/members`, { email: emails.carol() }), 403);
    expectStatus(await http("bob", "DELETE", `/api/drafts/${id}`), 403);
    const bobId = ((await http("alice", "GET", `/api/drafts/${id}`)).data as any).members[0].userId;
    expectStatus(await http("alice", "DELETE", `/api/drafts/${id}/members/${bobId}`), 200);
    expectStatus(await send("bob", id, { update: change("late", "y") }), 404);
  });

  it("P20-04 an update that is not one is refused and changes nothing", async () => {
    expectStatus(await send("alice", id, { update: Buffer.from("not an update").toString("base64") }), 400);
    expect(Object.keys(mapOf(((await http("alice", "GET", `/api/drafts/${id}`)).data as any).state))).toHaveLength(2);
  });

  it("P20-06 only someone who may receive content can be invited or stay in", async () => {
    const bobId = psql(`select id from users where email = '${emails.bob()}'`).trim();
    const receive = (yes: boolean) => psql(`update users set can_receive = ${yes} where id = '${bobId}'`);
    const invite = () => http("alice", "POST", `/api/drafts/${id}/members`, { email: emails.bob() });
    expectStatus(await invite(), 200);
    receive(false);
    try {
      expectStatus(await http("bob", "GET", `/api/drafts/${id}`), 404);
      expectStatus(await send("bob", id, { update: change("c", "z") }), 404);
      expectStatus(await http("alice", "DELETE", `/api/drafts/${id}/members/${bobId}`), 200);
      expectStatus(await invite(), 400);
    } finally {
      receive(true);
    }
  });

  it("P20-05 Protect takes the draft away, and only for its owner", async () => {
    expectStatus(await http("alice", "POST", `/api/drafts/${id}/members`, { email: emails.bob() }), 200);
    await expect(createContent("bob", "text-basic.json", { draftId: id })).rejects.toThrow();
    await createContent("alice", "text-basic.json", { draftId: id });
    expectStatus(await http("alice", "GET", `/api/drafts/${id}`), 404);
    expect(psql(`select count(*) from drafts where id = '${id}'`).trim()).toBe("0");
  });
});
