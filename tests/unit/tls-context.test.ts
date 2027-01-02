/**
 * @module tests/unit/tls-context.test
 * The server takes new certificates and CA lists while it runs (server/tls-context.mjs).
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { createServer, request } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { watchTls } from "../../server/tls-context.mjs";
import { issuerPki } from "./issuer-pki.ts";

const dir = mkdtempSync(join(tmpdir(), "rudrm-tls-"));
let pki: ReturnType<typeof issuerPki>;
let server: ReturnType<typeof createServer>;
let stop: () => void;
/** A person from Users CA B, whose CA the tests add and remove. */
let ann: { cert: string; key: string };

/**
 * The files the server watches.
 * Called by: beforeAll.
 */
const files = () => [
  pki.at("bundle.pem"),
  pki.at("server.crt"),
  pki.at("server.key"),
];
/**
 * Its TLS options, read afresh.
 * Called by: beforeAll.
 */
const read = () => ({
  cert: readFileSync(pki.at("server.crt")),
  key: readFileSync(pki.at("server.key")),
  ca: readFileSync(pki.at("bundle.pem")),
  ecdhCurve: "X25519MLKEM768",
});
/**
 * Replaces the client CA bundle with these CAs.
 * Called by: beforeAll and the "TLS reload" tests.
 */
const trust = (...names: string[]) =>
  writeFileSync(
    pki.at("bundle.pem"),
    names.map((n) => readFileSync(pki.at(`${n}.crt`), "utf8")).join(""),
  );
/**
 * A fresh connection: whether the server authorized the client certificate, and the server's
 * serial.
 * Called by: the "TLS reload" tests.
 */
const connect = () =>
  new Promise<{ authorized: boolean; serial: string }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        agent: false,
        rejectUnauthorized: false,
        cert: ann.cert,
        key: ann.key,
        ecdhCurve: "X25519MLKEM768",
      },
      (res) => {
        const socket = res.socket as TLSSocket;
        const serial = socket.getPeerCertificate().serialNumber;
        let body = "";
        res
          .on("data", (c) => (body += c))
          .on("end", () => resolve({ authorized: body === "true", serial }));
      },
    );
    req.on("error", reject);
    req.end();
  });
/**
 * Waits up to 5 seconds, plus the checks' own time, for `check` to hold.
 * Called by: the "TLS reload" tests.
 */
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100 && !(await check()); i++)
    await new Promise((r) => setTimeout(r, 50));
  expect(await check()).toBe(true);
};

beforeAll(async () => {
  pki = issuerPki(dir);
  ann = pki.leaf("ann", "ann@x.test", "users-b", 7);
  pki.leaf("server", "localhost", "services", 1);
  trust("users-a", "root");
  server = createServer(
    { ...read(), requestCert: true, rejectUnauthorized: false },
    (req, res) => res.end(String((req.socket as TLSSocket).authorized)),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stop = watchTls(server, read, files(), { interval: 50 });
});
afterAll(() => {
  stop?.();
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("TLS reload", () => {
  it("adds and removes a client CA without a restart", async () => {
    trust("users-a", "root");
    await until(async () => !(await connect()).authorized);
    trust("users-a", "users-b", "root");
    await until(async () => (await connect()).authorized);
    trust("users-a", "root");
    await until(async () => !(await connect()).authorized);
  });

  it("takes a new server certificate, and keeps the old one while the pair doesn't match", async () => {
    const before = (await connect()).serial;
    const old = readFileSync(pki.at("server.key"), "utf8");
    pki.leaf("server", "localhost", "services", 2);
    const fresh = readFileSync(pki.at("server.key"), "utf8");
    writeFileSync(pki.at("server.key"), old);
    await new Promise((r) => setTimeout(r, 300));
    expect((await connect()).serial).toBe(before);
    writeFileSync(pki.at("server.key"), fresh);
    await until(async () => (await connect()).serial !== before);
  });
});
