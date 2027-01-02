/**
 * @module tests/api/util
 * Helpers shared by the API tests: status assertions, content and license requests, SQL in the
 * stack's Postgres, and the test PKI's commands. The transport and crypto are in ../lib/drm.mjs.
 */
import { testkit } from "../lib/testkit.mjs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { expect } from "vitest";
import { join } from "node:path";
import {
  attestDevice,
  CONTAINERS,
  errorText,
  fixture,
  http,
  PKI_OUT,
  REPO,
  tierEProver,
} from "../lib/drm.mjs";

/** The sample identities, as http() in lib/drm.mjs takes them; "none" sends no certificate. */
export type Who = "alice" | "bob" | "carol" | "mallory" | "device-01" | "none";

/**
 * Whether the timed checks run too: vitest.slow.config.ts sets DRM_SLOW.
 * Used by: the P3 and P6 tests.
 */
export const SLOW = process.env.DRM_SLOW === "1";

/**
 * Assert an HTTP status, and (optionally) that the error message contains `message`.
 * Called by: nearly every API test, and the helpers below.
 *
 * @param res - http()'s result; its error text goes into the failure message.
 * @param status - the status wanted.
 * @param message - a part of the server's error text.
 */
export function expectStatus(
  res: { status: number; data: unknown },
  status: number,
  message?: string,
) {
  expect(res.status, `HTTP ${res.status}: ${errorText(res)}`).toBe(status);
  if (message) expect(errorText(res)).toContain(message);
}

/**
 * POST /api/content with a tests/manual/fixtures body; returns the created item.
 * Called by: the API tests that need an item.
 *
 * @param who - the creator.
 * @param name - fixture file, e.g. "text-basic.json".
 * @param overrides - top-level fields to replace.
 */
export async function createContent(
  who: Who,
  name: string,
  overrides: Record<string, unknown> = {},
) {
  const res = await http(who, "POST", "/api/content", fixture(name, overrides));
  expectStatus(res, 200);
  return res.data as {
    id: string;
    status: string;
    segments: { id: string; segmentIndex: number; kind: string }[];
  };
}

/**
 * GET `path`, assert 200 and return the body.
 * Called by: deviceId() and most API tests.
 *
 * @param who - the caller.
 * @param path - with its query.
 */
export async function getJson(who: Who, path: string) {
  const res = await http(who, "GET", path);
  expectStatus(res, 200);
  return res.data as any;
}

/**
 * POST /api/license. Returns the response unchecked, because refusals are tested too.
 * Called by: the API tests that open content.
 *
 * @param who - the person who opens it.
 * @param contentId - the item.
 * @param tier - "D" (browser) or "E" (managed device).
 * @param attestation - a device's attestation token; Tier E needs one.
 */
export async function license(
  who: Who,
  contentId: string,
  tier: "D" | "E" = "D",
  attestation?: string,
) {
  return http(who, "POST", "/api/license", { contentId, tier, attestation });
}

/**
 * Runs fn with an attestation token from device-01 (for a Tier E license) and a
 * prover (for its leases). Devices belong to no one, so any caller can use it.
 * Called by: the P3, P8 and P9 tests of Tier E.
 *
 * @param _who - unused.
 * @param fn - gets the token and the prover; its result is returned.
 */
export async function withDevice<T>(
  _who: Who,
  fn: (
    attestation: string,
    prove: ReturnType<typeof tierEProver>,
  ) => Promise<T>,
): Promise<T> {
  const dev = await deviceId();
  return fn(await attestDevice(dev), tierEProver(dev));
}

/** device-01's id never changes during a run, so one lookup per test file is enough. */
let deviceIdCache: string | undefined;
/**
 * device-01's devices.id, from its own /api/whoami (test plan P1-08).
 * Called by: withDevice() and the device and clip tests.
 */
export async function deviceId(): Promise<string> {
  if (!deviceIdCache)
    deviceIdCache = (await getJson("device-01", "/api/whoami")).deviceId;
  return deviceIdCache!;
}

/**
 * Run SQL in the compose Postgres container (docker must be on PATH).
 * Rows come back one per line, columns split by `|`.
 * Called by: the API tests, and restore() in issuers.ts.
 *
 * @param sql - run as the database's owner.
 * @throws when psql or docker fails.
 */
export function psql(sql: string): string {
  return execFileSync(
    "docker",
    [
      "exec",
      CONTAINERS.postgres,
      "psql",
      "-U",
      "drm",
      "-d",
      "drm",
      "-tAc",
      sql,
    ],
    {
      encoding: "utf8",
    },
  ).trim();
}

/**
 * Best-effort SQL for cleanup paths: never throws (a failed drop must not mask the real failure).
 * Called by: p9-audit-atomic.test.ts.
 */
export function psqlQuiet(sql: string): void {
  try {
    psql(sql);
  } catch {
    /* cleanup only */
  }
}

/**
 * Whether the docker CLI works here. (`docker ps` succeeds whether or not the container it is asked
 * for exists.)
 * Called by: the tests that run containers, to skip themselves (P1, P2, P3, P5, P9, P17).
 */
export function dockerAvailable(): boolean {
  try {
    execFileSync(
      "docker",
      ["ps", "--filter", `name=${CONTAINERS.postgres}`, "-q"],
      { stdio: "pipe" },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Waits `ms` milliseconds.
 * Called by: the tests that poll or let time pass.
 */
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Add or revoke a person in the test PKI's browser-facing half (testkit).
 * The files go to `web/users/<email>.crt` and `.key`; revoking also publishes a new CRL and deletes
 * the key.
 * Called by: the P8 people, P9 rate-limit and P9 revocation tests.
 *
 * @returns what testkit printed.
 * @throws when testkit refuses, e.g. a second revocation.
 */
export function userPki(command: "add" | "revoke", email: string): string {
  return testkit(join(PKI_OUT, "web"), "user", command, email);
}

/**
 * Run pki/test-machine-ca.sh (a throwaway company CA) in the alpine/openssl container.
 * Called by: the P10 machine-certificate and P13 tests.
 *
 * @param args - the script's own: `init`, `issue <name> [flags]`, `revoke <name>`, `crl
 *   [--expired]`.
 * @returns what it printed.
 *
 * On Linux the container runs as whoever runs the tests: as root it would leave files that the
 * tests can neither read (the keys) nor delete. Windows has no user ids.
 */
export function machinePki(...args: string[]): string {
  const pkiDir = join(REPO, "pki");
  // The script takes its output directory relative to pki/, which is what the container mounts.
  const outDir = PKI_OUT.startsWith(join(pkiDir))
    ? PKI_OUT.slice(pkiDir.length + 1)
    : "out";
  const user = process.getuid
    ? ["--user", `${process.getuid()}:${process.getgid!()}`]
    : [];
  return execFileSync(
    "docker",
    [
      "run",
      "--rm",
      ...user,
      "-v",
      `${pkiDir}:/pki`,
      "-e",
      "HOME=/tmp",
      "-e",
      `PKI_OUT_DIR=${outDir}`,
      "--entrypoint",
      "sh",
      "alpine/openssl:latest",
      "/pki/test-machine-ca.sh",
      ...args,
    ],
    {
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, MSYS_NO_PATHCONV: "1" },
    },
  );
}

/**
 * One setting of a container: how tests learn a stack's own passwords. A password is not in the
 * environment but in a file mounted into the container, named by NAME_FILE, so that file is copied
 * out, which works for a one-shot container that has exited too.
 * Called by: s3RootEnv() and p9-credentials.test.ts.
 *
 * @param container - its name, from CONTAINERS.
 * @param name - the variable's.
 */
export function containerEnv(container: string, name: string): string {
  const env = JSON.parse(
    execFileSync(
      "docker",
      ["inspect", "--format", "{{json .Config.Env}}", container],
      { encoding: "utf8" },
    ),
  ) as string[];
  const of = (key: string) =>
    env.find((v) => v.startsWith(`${key}=`))?.slice(key.length + 1);
  const file = of(`${name}_FILE`);
  if (file) {
    const dir = mkdtempSync(join(tmpdir(), "rudrm-env-"));
    try {
      const copy = join(dir, "value");
      execFileSync("docker", ["cp", `${container}:${file}`, copy]);
      return readFileSync(copy, "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const value = of(name);
  if (value === undefined) throw new Error(`${container} has no ${name}`);
  return value;
}

/**
 * The host folder with the stack's internal certificates (deploy/tls), read off the server's mount.
 * Called by: scrapeArgs() and p9-networks.test.ts.
 */
export function internalCertsDir(): string {
  const source = execFileSync(
    "docker",
    [
      "inspect",
      "-f",
      '{{range .Mounts}}{{if eq .Destination "/internal-tls/metrics"}}{{.Source}}{{end}}{{end}}',
      CONTAINERS.nuxtMtls,
    ],
    { encoding: "utf8" },
  ).trim();
  return source.replace(/[\\/]metrics$/, "");
}

/**
 * `docker run` arguments that fetch from the server's metrics port as Vector does, with its
 * client certificate.
 * Called by: p9-cross-site.test.ts and p9-networks.test.ts.
 */
export const scrapeArgs = (path: string) => [
  "run",
  "--rm",
  "--network",
  CONTAINERS.network("metrics"),
  "-v",
  `${internalCertsDir()}/scrape-vector:/c:ro`,
  "curlimages/curl:latest",
  "-sS",
  "--cacert",
  "/c/ca.crt",
  "--cert",
  "/c/tls.crt",
  "--key",
  "/c/tls.key",
  "-w",
  "\\n%{http_code}",
  `https://nuxt-mtls:9464${path}`,
];

/**
 * `docker run` arguments that sign amazon/aws-cli in to RustFS with this key.
 * Called by: s3RootEnv() and p9-credentials.test.ts.
 */
export const s3Env = (key: string, secret: string) => [
  // RustFS's own folder of certificates, for the CA of its HTTPS.
  "--volumes-from",
  `${CONTAINERS.rustfs}:ro`,
  "-e",
  "AWS_CA_BUNDLE=/tls/ca.crt",
  "-e",
  `AWS_ACCESS_KEY_ID=${key}`,
  "-e",
  `AWS_SECRET_ACCESS_KEY=${secret}`,
  "-e",
  "AWS_DEFAULT_REGION=us-east-1",
];

/**
 * `docker run` arguments that sign amazon/aws-cli in to RustFS as its root account.
 * Called by: the P2 and P8 tests that look at stored blobs.
 */
export const s3RootEnv = () =>
  s3Env(
    containerEnv(CONTAINERS.rustfs, "RUSTFS_ACCESS_KEY"),
    containerEnv(CONTAINERS.rustfs, "RUSTFS_SECRET_KEY"),
  );
