/**
 * @module tests/api/p23-invitations.test
 * site/verify/test-plan.md phase 23: inviting someone who has a certificate but no account. The
 * test stack allows invite.rudrm.test and mails to a sink (tests/lib/mail-sink.mjs).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { fixture, http } from "../lib/drm.mjs";
import { createContent, expectStatus, getJson, psql, userPki } from "./util";

const stamp = Date.now();
const address = (name: string) => `${name}-${stamp}@invite.rudrm.test`;
const [dana, erin, finn, gus] = ["dana", "erin", "finn", "gus"].map(
  address,
) as [string, string, string, string];

/** The mails the sink has taken for `to`. */
const mailsFor = (to: string) =>
  execFileSync("docker", ["logs", "rudrm-test-mailsink-1"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as { to: string; message: string })
    .filter((m) => m.to === to);

const invite = (who: "alice" | "bob", body: Record<string, unknown>) =>
  http(who, "POST", "/api/invitations", body);
/** Whether the server knows the holder of this certificate. */
const signIn = async (email: string) =>
  ((await http(email, "GET", "/api/session")).data as any).signedIn as boolean;

describe("P23 invitations", () => {
  beforeAll(() => {
    for (const email of [dana, erin, finn, gus]) userPki("add", email);
  });

  it("P23-60 goes only to listed domains, from someone who may create", async () => {
    expectStatus(
      await invite("alice", { email: "someone@elsewhere.test" }),
      400,
      "invite.rudrm.test",
    );
    expectStatus(
      await http("none", "POST", "/api/invitations", { email: dana }),
      401,
    );
    expectStatus(
      await invite("alice", { email: dana, allowedTiers: ["D"] }),
      400,
      "contentId",
    );
    const bobs = await createContent("bob", "text-basic.json", {
      recipients: [],
    });
    expectStatus(
      await invite("alice", { email: dana, contentId: bobs.id }),
      400,
      "item of yours",
    );
    expect(mailsFor(dana)).toHaveLength(0);
  });

  it("P23-61 mails once, without the title, and the certificate then signs them in to the item", async () => {
    expect(await signIn(dana)).toBe(false);
    const title = `Secret plans ${stamp}`;
    const item = await createContent("alice", "text-basic.json", {
      title,
      recipients: [],
    });
    const sent = await invite("alice", {
      email: dana.toUpperCase(),
      contentId: item.id,
      allowedTiers: ["D"],
    });
    expectStatus(sent, 200);
    expect(sent.data).toMatchObject({
      email: dana,
      status: "waiting",
      mailSent: true,
      contentIds: [item.id],
    });
    expect((await invite("alice", { email: dana })).data).toMatchObject({
      mailSent: false,
      contentIds: [item.id],
    });
    const mails = mailsFor(dana);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.message).toContain("https://rudrm.test");
    expect(mails[0]!.message).not.toContain("Secret");

    expect(await signIn(dana)).toBe(true);
    const received = await getJson(dana as never, "/api/content/received");
    expect(received.rows.map((r: any) => r.contentId)).toEqual([item.id]);
    expectStatus(
      await http(dana, "POST", "/api/content", fixture("text-basic.json")),
      403,
    );
    expect(
      (await getJson("alice", `/api/invitations?contentId=${item.id}`))
        .invitations[0].status,
    ).toBe("accepted");
    expectStatus(
      await invite("alice", { email: dana }),
      409,
      "already have an account",
    );
  });

  it("P23-62 an uninvited, cancelled or expired address gets no account", async () => {
    expect(await signIn(erin)).toBe(false);

    const cancelled = await invite("alice", { email: erin });
    expectStatus(cancelled, 200);
    const id = (cancelled.data as any).id;
    expectStatus(await http("bob", "DELETE", `/api/invitations/${id}`), 404);
    expectStatus(await http("alice", "DELETE", `/api/invitations/${id}`), 200);
    expect(await signIn(erin)).toBe(false);

    expectStatus(await invite("bob", { email: finn }), 200);
    psql(
      `update invitations set expires_at = now() - interval '1 minute' where email = '${finn}'`,
    );
    expect(await signIn(finn)).toBe(false);
    expectStatus(await http("bob", "GET", "/api/invitations?all=1"), 403);
    const all = (await getJson("alice", "/api/invitations?all=1")).invitations;
    expect(all.find((i: any) => i.email === finn).status).toBe("expired");
    expect(
      psql(`select count(*) from users where email in ('${erin}', '${finn}')`),
    ).toBe("0");
  });

  it("P23-63 an item revoked before they arrive isn't addressed to them", async () => {
    const item = await createContent("alice", "text-basic.json", {
      recipients: [],
    });
    expectStatus(
      await invite("alice", { email: gus, contentId: item.id }),
      200,
    );
    expectStatus(
      await http("alice", "PATCH", `/api/content/${item.id}`, {
        status: "revoked",
      }),
      200,
    );
    expect(await signIn(gus)).toBe(true);
    expect((await getJson(gus as never, "/api/content/received")).rows).toEqual(
      [],
    );
  });
});
