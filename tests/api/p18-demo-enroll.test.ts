/**
 * @module tests/api/p18-demo-enroll.test
 * A public demo adds people by their certificate (DEMO_ENROLL_DOMAIN; site/configure/settings.md).
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { http, PKI_USER_DOMAIN } from "../lib/drm.mjs";
import { addIssuers } from "./issuers.ts";
import { expectStatus, psql } from "./util.ts";

/** Marks this run's people. */
const run = randomBytes(4).toString("hex");
const DEMO = "demo.rudrm.test"; // as docker-compose.test.yml sets it
const OWNER = `samples@${DEMO}`; // its DEMO_SAMPLE_OWNER
/** The extra CAs; see addIssuers(). */
let extra: Awaited<ReturnType<typeof addIssuers>>;
/** The next serial: each certificate gets its own. */
let serial = 800;
/**
 * A new certificate for the address `cn`.
 * Called by: P18-01, P18-02 and P18-03.
 *
 * @param signer - the CA's id.
 */
const issue = (cn: string, signer = "users-b") =>
  extra.pki.leaf(`demo-${serial}`, cn, signer, serial++);
/**
 * Makes a request that needs a signed-in person; returns the status.
 * Called by: P18-01 and P18-03.
 */
const session = async (who: { cert: string; key: string }) =>
  (await http(who, "GET", "/api/me/certs")).status;

beforeAll(async () => {
  extra = await addIssuers();
});

afterAll(async () => {
  extra.restore();
  for (const id of psql(`select id from users where email like '%-${run}@%'`)
    .split("\n")
    .filter(Boolean)) {
    await http("alice", "DELETE", `/api/admin/users/${id}`);
  }
});

describe("P18 demo enrollment", () => {
  it("P18-01 adds a person with a demo address once, however many requests arrive together", async () => {
    const email = `ada-${run}@${DEMO}`;
    const ada = issue(email);
    const statuses = await Promise.all(
      [1, 2, 3, 4, 5, 6].map(() => session(ada)),
    );
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200]);
    expect(
      psql(
        `select is_admin, can_create, can_receive from users where email = '${email}'`,
      ).trim(),
    ).toBe("f|t|t");
  });

  it("P18-02 leaves any other domain to an administrator", async () => {
    for (const cn of [
      `eve-${run}@${PKI_USER_DOMAIN}`,
      `eve-${run}@x.${DEMO}`,
      `eve-${run}@${DEMO}.example`,
    ]) {
      expectStatus(
        await http(issue(cn), "GET", "/api/me/certs"),
        401,
        "not enrolled",
      );
      expect(
        psql(`select count(*) from users where email = '${cn}'`).trim(),
      ).toBe("0");
    }
  });

  it("P18-03 refuses a second certificate for a person who exists, and a server CA's", async () => {
    const email = `bea-${run}@${DEMO}`;
    expect(await session(issue(email))).toBe(200);
    expectStatus(
      await http(issue(email), "GET", "/api/me/certs"),
      401,
      "not enrolled",
    );
    expectStatus(
      await http(
        issue(`cy-${run}@${DEMO}`, "services"),
        "GET",
        "/api/me/certs",
      ),
      401,
      "not from a user CA",
    );
  });

  it("P18-04 gives a newcomer the sample owner's open items, and no one else's", async () => {
    // A certificate from an earlier run isn't this one: start the owner afresh.
    const old = psql(`select id from users where email = '${OWNER}'`).trim();
    const owner = issue(OWNER);
    if (old) {
      expectStatus(
        await http("alice", "POST", `/api/admin/users/${old}/certs`, {
          certificate: owner.cert,
        }),
        200,
      );
    }
    expect(await session(owner)).toBe(200);

    const create = async (
      who: Parameters<typeof session>[0] | "alice",
      title: string,
    ) => {
      const res = await http(who, "POST", "/api/content", {
        title,
        contentType: "text",
        text: "A sample.",
        notBefore: new Date(Date.now() - 60_000).toISOString(),
        notAfter: new Date(Date.now() + 3_600_000).toISOString(),
        allowedTiers: ["D"],
        policies: [{ tier: "D" }],
        recipients: [],
      });
      expectStatus(res, 200);
      return res.data.id as string;
    };
    const sample = await create(owner, `sample-${run}`);
    const revoked = await create(owner, `revoked-${run}`);
    expectStatus(await http(owner, "DELETE", `/api/content/${revoked}`), 200);
    const other = await create("alice", `other-${run}`);

    const dee = issue(`dee-${run}@${DEMO}`);
    const received = await http(dee, "GET", "/api/content/received?limit=100");
    expectStatus(received, 200);
    const ids = (received.data.rows as { contentId: string }[]).map(
      (r) => r.contentId,
    );
    expect(ids).toContain(sample);
    expect(ids).not.toContain(revoked);
    expect(ids).not.toContain(other);
    expectStatus(
      await http(dee, "POST", "/api/license", { contentId: sample, tier: "D" }),
      200,
    );
    await http(owner, "DELETE", `/api/content/${sample}`);
  });
});
