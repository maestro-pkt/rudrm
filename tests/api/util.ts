import { execFileSync } from "node:child_process";
import { expect } from "vitest";
import { join } from "node:path";
import { attestDevice, CONTAINERS, errorText, fixture, http, PKI_OUT, REPO, tierEProver } from "../lib/drm.mjs";

export type Who = "alice" | "bob" | "carol" | "mallory" | "device-01" | "none";

export const SLOW = process.env.DRM_SLOW === "1";

/** Assert an HTTP status, and (optionally) that the error message contains `message`. */
export function expectStatus(res: { status: number; data: unknown }, status: number, message?: string) {
  expect(res.status, `HTTP ${res.status}: ${errorText(res)}`).toBe(status);
  if (message) expect(errorText(res)).toContain(message);
}

/** POST /api/content with a tests/manual/fixtures body; returns the created item. */
export async function createContent(who: Who, name: string, overrides: Record<string, unknown> = {}) {
  const res = await http(who, "POST", "/api/content", fixture(name, overrides));
  expectStatus(res, 200);
  return res.data as { id: string; status: string; segments: { id: string; segmentIndex: number; kind: string }[] };
}

export async function getJson(who: Who, path: string) {
  const res = await http(who, "GET", path);
  expectStatus(res, 200);
  return res.data as any;
}

export async function license(who: Who, contentId: string, tier: "D" | "E" = "D", attestation?: string) {
  return http(who, "POST", "/api/license", { contentId, tier, attestation });
}

/**
 * Runs fn with an attestation token from device-01 (for a Tier E license) and a
 * prover (for its leases). Devices belong to no one, so any caller can use it.
 */
export async function withDevice<T>(
  _who: Who,
  fn: (attestation: string, prove: ReturnType<typeof tierEProver>) => Promise<T>,
): Promise<T> {
  const dev = await deviceId();
  return fn(await attestDevice(dev), tierEProver(dev));
}

let deviceIdCache: string | undefined;
/** device-01's devices.id, from its own /api/whoami (test plan P1-08). */
export async function deviceId(): Promise<string> {
  if (!deviceIdCache) deviceIdCache = (await getJson("device-01", "/api/whoami")).deviceId;
  return deviceIdCache!;
}

/** Run SQL in the compose Postgres container (docker must be on PATH). */
export function psql(sql: string): string {
  return execFileSync("docker", ["exec", CONTAINERS.postgres, "psql", "-U", "drm", "-d", "drm", "-tAc", sql], {
    encoding: "utf8",
  }).trim();
}

/** Best-effort SQL for cleanup paths: never throws (a failed drop must not mask the real failure). */
export function psqlQuiet(sql: string): void {
  try {
    psql(sql);
  } catch {
    /* cleanup only */
  }
}

export function dockerAvailable(): boolean {
  try {
    execFileSync("docker", ["ps", "--filter", `name=${CONTAINERS.postgres}`, "-q"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run pki/user-pki.sh in the alpine/openssl container (as an admin would); returns stdout. */
export function userPki(...args: string[]): string {
  const pkiDir = join(REPO, "pki");
  const outDir = PKI_OUT.startsWith(join(pkiDir)) ? PKI_OUT.slice(pkiDir.length + 1) : "out";
  return execFileSync(
    "docker",
    ["run", "--rm", "-v", `${pkiDir}:/pki`, "-e", "HOME=/tmp", "-e", `PKI_OUT_DIR=${outDir}`, "--entrypoint", "sh", "alpine/openssl:latest", "/pki/user-pki.sh", ...args],
    { encoding: "utf8", stdio: "pipe", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
  );
}

/** Run pki/test-machine-ca.sh (a throwaway company CA) in the alpine/openssl container. */
export function machinePki(...args: string[]): string {
  const pkiDir = join(REPO, "pki");
  const outDir = PKI_OUT.startsWith(join(pkiDir)) ? PKI_OUT.slice(pkiDir.length + 1) : "out";
  return execFileSync(
    "docker",
    ["run", "--rm", "-v", `${pkiDir}:/pki`, "-e", "HOME=/tmp", "-e", `PKI_OUT_DIR=${outDir}`, "--entrypoint", "sh", "alpine/openssl:latest", "/pki/test-machine-ca.sh", ...args],
    { encoding: "utf8", stdio: "pipe", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
  );
}

/** One environment variable of a running container: how tests learn a stack's own passwords. */
export function containerEnv(container: string, name: string): string {
  return execFileSync("docker", ["exec", container, "printenv", name], { encoding: "utf8" }).trim();
}

/** `docker run` arguments that sign amazon/aws-cli in to RustFS with this key. */
export const s3Env = (key: string, secret: string) => [
  "-e", `AWS_ACCESS_KEY_ID=${key}`, "-e", `AWS_SECRET_ACCESS_KEY=${secret}`, "-e", "AWS_DEFAULT_REGION=us-east-1",
];

/** The same, as RustFS's root account. */
export const s3RootEnv = () =>
  s3Env(containerEnv(CONTAINERS.rustfs, "RUSTFS_ACCESS_KEY"), containerEnv(CONTAINERS.rustfs, "RUSTFS_SECRET_KEY"));
