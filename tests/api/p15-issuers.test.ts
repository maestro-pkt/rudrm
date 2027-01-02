/**
 * @module tests/api/p15-issuers.test
 * Several user CAs at once, against the running stack. The test PKI's trust directory gets two more
 * user CAs and a services CA while the server runs, and is put back afterwards.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import https from "node:https";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { http, PKI_USER_DOMAIN, SERVER } from "../lib/drm.mjs";
import { addIssuers, trust } from "./issuers.ts";
import { expectStatus, psql } from "./util.ts";

/** Marks this run's people, so the database can be asked about them alone. */
const run = randomBytes(4).toString("hex");
/**
 * This run's address for a person.
 * Called by: addPerson(), beforeAll and P15-02.
 */
const email = (name: string) => `${name}.${run}@${PKI_USER_DOMAIN}`;
/** A client certificate and its key, as PEM. */
type Identity = { cert: string; key: string };
/** The extra CAs; see addIssuers(). */
let extra: Awaited<ReturnType<typeof addIssuers>>;
let dana: Identity; // from Users CA A
let erin: Identity; // from Users CA B, with the same serial

/**
 * GET /api/whoami over a new connection each time, so that the server's current CA list is used.
 * Called by: eventually().
 */
const whoami = (as: Identity) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const url = new URL("/api/whoami", SERVER);
    const req = https.request(
      url,
      {
        agent: false,
        cert: as.cert,
        key: as.key,
        ecdhCurve: "X25519MLKEM768",
        ca: readFileSync(join(trust, "root.crt")),
      },
      (res) => {
        let body = "";
        res
          .on("data", (c) => (body += c))
          .on("end", () => resolve({ status: res.statusCode!, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
/**
 * Waits up to 10 seconds for this answer, because the server rereads its files only every few
 * seconds.
 * Called by: P15-01, P15-02, P15-03, P15-04 and P15-05.
 *
 * @param message - a part of the body.
 */
const eventually = async (as: Identity, status: number, message = "") => {
  let last = await whoami(as);
  for (
    let i = 0;
    i < 40 && !(last.status === status && last.body.includes(message));
    i++
  ) {
    await new Promise((r) => setTimeout(r, 250));
    last = await whoami(as);
  }
  expect(last.body).toContain(message);
  expect(last.status, last.body).toBe(status);
};
/** Ids of the people added, to remove at the end. */
const added: string[] = [];
/**
 * Adds a person as the administrator.
 * Called by: P15-01 and P15-02.
 *
 * @returns the user id.
 */
const addPerson = async (name: string) => {
  const res = await http("alice", "POST", "/api/admin/users", {
    email: email(name),
    displayName: name,
  });
  expectStatus(res, 200);
  const { id } = res.data as { id: string };
  added.push(id);
  return id;
};
/**
 * Enrolls a certificate for a person, as the administrator.
 * Called by: P15-01 and P15-02.
 */
const enroll = (id: string, certificate: string) =>
  http("alice", "POST", `/api/admin/users/${id}/certs`, { certificate });

beforeAll(async () => {
  extra = await addIssuers();
  dana = extra.pki.leaf("dana", email("dana"), "users-a", 4242);
  erin = extra.pki.leaf("erin", email("erin"), "users-b", 4242);
});

afterAll(async () => {
  extra.restore();
  for (const id of added)
    await http("alice", "DELETE", `/api/admin/users/${id}`);
});

describe("P15 more than one issuer", () => {
  it("P15-01 people from two user CAs enroll, with the same serial, and sign in", async () => {
    for (const [name, identity] of [
      ["dana", dana],
      ["erin", erin],
    ] as const) {
      expectStatus(await enroll(await addPerson(name), identity.cert), 200);
      await eventually(identity, 200);
    }
    expect(
      psql(
        `select string_agg(distinct issuer, ',' order by issuer) from certs where subject like '%.${run}@%'`,
      ),
    ).toBe("users-a,users-b");
  });

  it("P15-02 a services certificate can't be enrolled, nor sign in", async () => {
    const id = await addPerson("svc");
    const svc = extra.pki.leaf("svc", email("svc"), "services", 7);
    expectStatus(
      await enroll(id, svc.cert),
      400,
      "not issued by the RUDRM user CA",
    );
    await eventually(svc, 401, "not from a user CA");
  });

  it("P15-03 each CA's CRL revokes only its own certificates", async () => {
    extra.pki.crl("users-a", ["dana"]);
    extra.publish("users-a.crl");
    await eventually(dana, 401, "revoked");
    await eventually(erin, 200);
  });

  it("P15-04 an expired CRL over a good one is not taken", async () => {
    extra.pki.crl("users-b", [], true);
    extra.publish("users-b.crl");
    // Long enough for the server to have read the new file and refused it.
    await new Promise((r) => setTimeout(r, 3000));
    await eventually(erin, 200);
  });

  it("P15-05 a removed CA is refused at once, on an open connection too", async () => {
    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });
    /** A request over the agent's one kept-alive connection. */
    const open = () =>
      new Promise<number>((resolve, reject) => {
        https
          .get(
            new URL("/api/whoami", SERVER),
            {
              agent,
              cert: erin.cert,
              key: erin.key,
              ecdhCurve: "X25519MLKEM768",
              ca: readFileSync(join(trust, "root.crt")),
            },
            (res) => res.resume().on("end", () => resolve(res.statusCode!)),
          )
          .on("error", reject);
      });
    expect(await open()).toBe(200);
    extra.list("users-a", "services");
    await new Promise((r) => setTimeout(r, 3000));
    expect(await open()).toBe(401);
    await eventually(erin, 401);
    agent.destroy();
  });
});
