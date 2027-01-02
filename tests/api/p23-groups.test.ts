/**
 * @module tests/api/p23-groups.test
 * site/verify/test-plan.md phase 23: groups of recipients. A group is the owner's own list, copied
 * into an item's recipients when named.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { afterAll, describe, expect, it } from "vitest";
import { emails, fixture, http } from "../lib/drm.mjs";
import { createContent, expectStatus, getJson, license } from "./util";

const stamp = Date.now();
const made: string[] = [];

/** A new group of `who`'s. */
async function group(who: "alice" | "bob", name: string, members: string[]) {
  const res = await http(who, "POST", "/api/groups", {
    name: `${name} ${stamp}`,
    members,
  });
  expectStatus(res, 200);
  const g = res.data as {
    id: string;
    name: string;
    members: { email: string; canReceive: boolean }[];
  };
  if (who === "alice") made.push(g.id);
  return g;
}

/** An item's recipients, by address. */
const recipientsOf = async (id: string) =>
  Object.fromEntries(
    (await getJson("alice", `/api/content/${id}`)).recipients.map((r: any) => [
      r.email,
      r.allowedTiers,
    ]),
  );

afterAll(async () => {
  for (const id of made) await http("alice", "DELETE", `/api/groups/${id}`);
});

describe("P23 groups", () => {
  it("P23-40 is the owner's alone", async () => {
    const g = await group("alice", "mine", [emails.bob(), emails.carol()]);
    expect(g.members.map((m) => m.email).sort()).toEqual(
      [emails.bob(), emails.carol()].sort(),
    );
    expect(
      (await getJson("bob", "/api/groups")).some((x: any) => x.id === g.id),
    ).toBe(false);
    expectStatus(
      await http("bob", "PATCH", `/api/groups/${g.id}`, { name: "theirs" }),
      404,
    );
    expectStatus(await http("bob", "DELETE", `/api/groups/${g.id}`), 404);
    expectStatus(
      await http(
        "bob",
        "POST",
        "/api/content",
        fixture("text-basic.json", {
          recipients: [{ groupId: g.id, allowedTiers: ["D"] }],
        }),
      ),
      400,
      "no such group",
    );
    expectStatus(await http("none", "GET", "/api/groups"), 401);
  });

  it("P23-41 refuses who can't be addressed, the owner, and a name twice", async () => {
    const post = (body: unknown) => http("alice", "POST", "/api/groups", body);
    expectStatus(
      await post({ name: "x", members: [emails.mallory()] }),
      400,
      "can't receive",
    );
    expectStatus(
      await post({ name: "x", members: ["nobody@rudrm.test"] }),
      400,
      "no such person",
    );
    expectStatus(
      await post({ name: "x", members: [emails.alice()] }),
      400,
      "your own group",
    );
    expectStatus(await post({ name: " ", members: [] }), 400);
    const g = await group("alice", "Twice", []);
    expectStatus(await post({ name: g.name.toUpperCase(), members: [] }), 409);
  });

  it("P23-42 copies members into an item; later changes to the group don't reach it", async () => {
    const g = await group("alice", "copied", [emails.bob(), emails.carol()]);
    const item = await createContent("alice", "text-basic.json", {
      // Named directly, bob keeps what is said about them.
      recipients: [
        { groupId: g.id, allowedTiers: ["D"] },
        { email: emails.bob(), allowedTiers: ["E", "D"] },
      ],
      allowedTiers: ["E", "D"],
    });
    expect((item as any).skipped).toEqual([]);
    expect(await recipientsOf(item.id)).toEqual({
      [emails.bob()]: ["E", "D"],
      [emails.carol()]: ["D"],
    });
    expectStatus(await license("carol", item.id), 200);

    expectStatus(
      await http("alice", "PATCH", `/api/groups/${g.id}`, { members: [] }),
      200,
    );
    expect(Object.keys(await recipientsOf(item.id))).toHaveLength(2);
    expectStatus(await http("alice", "DELETE", `/api/groups/${g.id}`), 200);
    expect(Object.keys(await recipientsOf(item.id))).toHaveLength(2);
  });

  it("P23-43 a member who can no longer receive is left out and named", async () => {
    const g = await group("alice", "lapsed", [emails.bob(), emails.carol()]);
    const carol = (await getJson("alice", "/api/admin/users")).find(
      (u: any) => u.email === emails.carol(),
    );
    expectStatus(
      await http("alice", "PATCH", `/api/admin/users/${carol.id}`, {
        canReceive: false,
      }),
      200,
    );
    try {
      expect(
        (await getJson("alice", "/api/groups"))
          .find((x: any) => x.id === g.id)
          .members.find((m: any) => m.email === emails.carol()).canReceive,
      ).toBe(false);
      const item = await createContent("alice", "text-basic.json", {
        recipients: [{ groupId: g.id, allowedTiers: ["D"] }],
      });
      expect((item as any).skipped).toEqual([
        { email: emails.carol(), groupId: g.id },
      ]);
      expect(Object.keys(await recipientsOf(item.id))).toEqual([emails.bob()]);
      const changed = await http("alice", "PATCH", `/api/content/${item.id}`, {
        recipients: [{ groupId: g.id, allowedTiers: ["D"] }],
      });
      expectStatus(changed, 200);
      expect((changed.data as any).skipped).toEqual([
        { email: emails.carol(), groupId: g.id },
      ]);
      // Keeping them on the group is allowed; only adding is refused.
      expectStatus(
        await http("alice", "PATCH", `/api/groups/${g.id}`, {
          members: [emails.carol()],
        }),
        200,
      );
    } finally {
      expectStatus(
        await http("alice", "PATCH", `/api/admin/users/${carol.id}`, {
          canReceive: true,
        }),
        200,
      );
    }
  });

  it("P23-44 a group's tiers must be within the item's", async () => {
    const g = await group("alice", "tiers", [emails.bob()]);
    expectStatus(
      await http(
        "alice",
        "POST",
        "/api/content",
        fixture("text-basic.json", {
          allowedTiers: ["D"],
          policies: [],
          recipients: [{ groupId: g.id, allowedTiers: ["E"] }],
        }),
      ),
      400,
    );
    expectStatus(
      await http(
        "alice",
        "POST",
        "/api/content",
        fixture("text-basic.json", {
          recipients: [
            { groupId: g.id, email: emails.bob(), allowedTiers: ["D"] },
          ],
        }),
      ),
      400,
      "not both",
    );
  });
});
