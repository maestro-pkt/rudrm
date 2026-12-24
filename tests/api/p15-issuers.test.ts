// Several user CAs at once, against the running stack. The test PKI's trust directory gets two more
// user CAs and a services CA while the server runs, and is put back afterwards.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { http, PKI_OUT, PKI_USER_DOMAIN, SERVER } from "../lib/drm.mjs";
import { issuerPki } from "../unit/issuer-pki.ts";
import { expectStatus, psql } from "./util.ts";

const trust = join(PKI_OUT, "classical");
const work = mkdtempSync(join(tmpdir(), "rudrm-p15-"));
const run = randomBytes(4).toString("hex");
const email = (name: string) => `${name}.${run}@${PKI_USER_DOMAIN}`;
type Identity = { cert: string; key: string };
let pki: ReturnType<typeof issuerPki>;
let dana: Identity; // from Users CA A
let erin: Identity; // from Users CA B, with the same serial
const saved = new Map(["generations.json", "ca-bundle.pem"].map((f) => [f, readFileSync(join(trust, f), "utf8")]));

/** Renamed into place, as trust-sync does it. */
const put = (name: string, content: string) => {
  writeFileSync(join(trust, `.${name}.new`), content, { mode: 0o644 });
  renameSync(join(trust, `.${name}.new`), join(trust, name));
};
const publish = (name: string) => put(name, readFileSync(pki.at(name), "utf8"));
const entry = (id: string, role: string) => ({ id, role, state: "issuing", certificate: `${id}.crt`, crl: `${id}.crl` });
const base = JSON.parse(saved.get("generations.json")!).generations;
const list = (...ids: string[]) => {
  put("ca-bundle.pem", [...ids, "root"].map((id) => readFileSync(pki.at(`${id}.crt`), "utf8")).join("") + saved.get("ca-bundle.pem"));
  put("generations.json", JSON.stringify({ root: "ca/root.crt",
    generations: [...base, ...ids.map((id) => entry(id, id === "services" ? "services" : "users"))] }));
};
/** A new connection each time, so that the server's current CA list is used. */
const whoami = (as: Identity) => new Promise<{ status: number; body: string }>((resolve, reject) => {
  const url = new URL("/api/whoami", SERVER);
  const req = https.request(url, { agent: false, cert: as.cert, key: as.key, ecdhCurve: "X25519MLKEM768",
    ca: readFileSync(join(trust, "ca", "root.crt")) }, (res) => {
    let body = "";
    res.on("data", (c) => (body += c)).on("end", () => resolve({ status: res.statusCode!, body }));
  });
  req.on("error", reject);
  req.end();
});
/** The server rereads files within a few seconds. */
const eventually = async (as: Identity, status: number, message = "") => {
  let last = await whoami(as);
  for (let i = 0; i < 40 && !(last.status === status && last.body.includes(message)); i++) {
    await new Promise((r) => setTimeout(r, 250));
    last = await whoami(as);
  }
  expect(last.body).toContain(message);
  expect(last.status, last.body).toBe(status);
};
const added: string[] = [];
const addPerson = async (name: string) => {
  const res = await http("alice", "POST", "/api/admin/users", { email: email(name), displayName: name });
  expectStatus(res, 200);
  const { id } = res.data as { id: string };
  added.push(id);
  return id;
};
const enroll = (id: string, certificate: string) => http("alice", "POST", `/api/admin/users/${id}/certs`, { certificate });

beforeAll(async () => {
  pki = issuerPki(work);
  for (const id of ["users-a", "users-b", "services"]) {
    publish(`${id}.crt`);
    publish(`${id}.crl`);
  }
  list("users-a", "users-b", "services");
  dana = pki.leaf("dana", email("dana"), "users-a", 4242);
  erin = pki.leaf("erin", email("erin"), "users-b", 4242);
  // The server picks up the list within a few seconds.
  await new Promise((r) => setTimeout(r, 3000));
});

afterAll(async () => {
  // Another run's CAs have the same ids, so their serials must not stay enrolled.
  psql("delete from certs where issuer in ('users-a', 'users-b', 'services')");
  for (const id of added) await http("alice", "DELETE", `/api/admin/users/${id}`);
  for (const [name, content] of saved) put(name, content);
  for (const id of ["users-a", "users-b", "services"]) {
    for (const ext of ["crt", "crl"]) rmSync(join(trust, `${id}.${ext}`), { force: true });
  }
  rmSync(work, { recursive: true, force: true });
});

describe("P15 more than one issuer", () => {
  it("P15-01 people from two user CAs enroll, with the same serial, and sign in", async () => {
    for (const [name, identity] of [["dana", dana], ["erin", erin]] as const) {
      expectStatus(await enroll(await addPerson(name), identity.cert), 200);
      await eventually(identity, 200);
    }
    expect(psql(`select string_agg(distinct issuer, ',' order by issuer) from certs where subject like '%.${run}@%'`))
      .toBe("users-a,users-b");
  });

  it("P15-02 a services certificate can't be enrolled, nor sign in", async () => {
    const id = await addPerson("svc");
    const svc = pki.leaf("svc", email("svc"), "services", 7);
    expectStatus(await enroll(id, svc.cert), 400, "not issued by the RUDRM user CA");
    await eventually(svc, 401, "not from a user CA");
  });

  it("P15-03 each CA's CRL revokes only its own certificates", async () => {
    pki.crl("users-a", ["dana"]);
    publish("users-a.crl");
    await eventually(dana, 401, "revoked");
    await eventually(erin, 200);
  });

  it("P15-04 an expired CRL over a good one is not taken", async () => {
    pki.crl("users-b", [], true);
    publish("users-b.crl");
    await new Promise((r) => setTimeout(r, 3000));
    await eventually(erin, 200);
  });

  it("P15-05 a removed CA is refused at once, on an open connection too", async () => {
    const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });
    const open = () => new Promise<number>((resolve, reject) => {
      https.get(new URL("/api/whoami", SERVER), { agent, cert: erin.cert, key: erin.key, ecdhCurve: "X25519MLKEM768",
        ca: readFileSync(join(trust, "ca", "root.crt")) }, (res) => res.resume().on("end", () => resolve(res.statusCode!)))
        .on("error", reject);
    });
    expect(await open()).toBe(200);
    list("users-a", "services");
    await new Promise((r) => setTimeout(r, 3000));
    expect(await open()).toBe(401);
    await eventually(erin, 401);
    agent.destroy();
  });
});
