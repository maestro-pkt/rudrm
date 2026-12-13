import { execFileSync } from "node:child_process";
import { expect } from "vitest";
import { join } from "node:path";
import { attestDevice, errorText, fixture, http, REPO, tierEProver } from "../lib/drm.mjs";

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
 * Runs fn with device-01 (alice's) lent to `who`, an attestation token from
 * it (for the license) and a prover (for Tier E leases). The PKI has one device, and a Tier E token only holds while its
 * device belongs to the caller, so Tier E calls for bob or carol go inside.
 * Test files run one at a time (vitest.config.ts), so lending is safe.
 */
export async function withDevice<T>(
  who: Who,
  fn: (attestation: string, prove: ReturnType<typeof tierEProver>) => Promise<T>,
): Promise<T> {
  const dev = await deviceId();
  const owner = psql(`select user_id from devices where id = '${dev}'`);
  const target = psql(`select id from users where email = '${who}@rudrm.test'`);
  if (!target) throw new Error(`no user ${who}`);
  psql(`update devices set user_id = '${target}' where id = '${dev}'`);
  try {
    return await fn(await attestDevice(dev), tierEProver(dev));
  } finally {
    psql(`update devices set user_id = '${owner}' where id = '${dev}'`);
  }
}

let deviceIdCache: string | undefined;
/** device-01's devices.id, from its own /api/whoami (test plan P1-08). */
export async function deviceId(): Promise<string> {
  if (!deviceIdCache) deviceIdCache = (await getJson("device-01", "/api/whoami")).deviceId;
  return deviceIdCache!;
}

/** Run SQL in the compose Postgres container (docker must be on PATH). */
export function psql(sql: string): string {
  return execFileSync("docker", ["exec", "drm-postgres-1", "psql", "-U", "drm", "-d", "drm", "-tAc", sql], {
    encoding: "utf8",
  }).trim();
}

export function dockerAvailable(): boolean {
  try {
    execFileSync("docker", ["ps", "--filter", "name=drm-postgres-1", "-q"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run pki/user-pki.sh in the alpine/openssl container (as an admin would); returns stdout. */
export function userPki(...args: string[]): string {
  const pkiDir = join(REPO, "pki");
  return execFileSync(
    "docker",
    ["run", "--rm", "-v", `${pkiDir}:/pki`, "-e", "HOME=/tmp", "--entrypoint", "sh", "alpine/openssl:latest", "/pki/user-pki.sh", ...args],
    { encoding: "utf8", stdio: "pipe" },
  );
}

/** Run pki/device-pki.sh in the alpine/openssl container (as an admin would). */
export function devicePki(...args: string[]): string {
  return execFileSync(
    "docker",
    ["run", "--rm", "-v", `${join(REPO, "pki")}:/pki`, "-e", "HOME=/tmp", "--entrypoint", "sh", "alpine/openssl:latest", "/pki/device-pki.sh", ...args],
    { encoding: "utf8", stdio: "pipe" },
  );
}
