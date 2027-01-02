/**
 * @module tests/api/global-setup
 * Vitest's globalSetup for the API suite (vitest.config.ts, vitest.slow.config.ts).
 * Fail fast with a clear message instead of 100 connection errors - and, unless
 * DRM_MANAGED=1 reuses an external stack, provision the dedicated test stack first
 * (TODO #103): test PKI in pki/out-test, `rudrm-test` Compose project on 18443/14443,
 * migrated and seeded. See tests/lib/test-stack.mjs.
 *
 * Vitest loads a global-setup file in the runner process *before* the tests, but test
 * files are collected (and lib/drm.mjs imported) by a separate runner that does not
 * inherit this process's mutated env - so provisioning here alone is not enough.
 * setup() therefore (a) has acquireStack() provision in a child process, and (b) re-invokes
 * Vitest's CLI with testStackExports() in the environment, so the
 * test process imports lib/drm.mjs with the test stack's values. The DRM_TEST_STACK_DONE
 * guard marks the re-invoked process so this file does not loop: in it, setup() just
 * verifies the stack answers.
 */
import { acquireStack, testStackExports } from "../lib/test-stack.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Provisions the stack and re-runs Vitest against it, or, in that second process, checks that the
 * stack answers.
 * Called by: Vitest, once before any test file.
 *
 * @throws when Node is too old, the test PKI is missing, or the server is down or not seeded.
 */
export default async function setup() {
  if (process.env.DRM_TEST_STACK_DONE === "1") {
    // Re-invoked by the bootstrap below with the test stack's env: verify and go.
    const { http, nodeVersionOk, PKI_OUT, SERVER } =
      await import("../lib/drm.mjs");
    if (!nodeVersionOk()) {
      throw new Error(
        `Node ${process.versions.node} is too old: ML-KEM/ML-DSA need Node >= 24.7`,
      );
    }
    if (!existsSync(join(PKI_OUT, "web", "users", "alice.crt"))) {
      throw new Error(
        `no test PKI at ${PKI_OUT}: run pki/make-pki.sh first (pki/README.md), or unset DRM_MANAGED to let the suite build pki/out-test itself`,
      );
    }
    try {
      const res = await http("alice", "GET", "/api/whoami");
      if (res.status !== 200) {
        throw new Error(
          `alice's /api/whoami returned ${res.status}: is the DB seeded (npm run db:seed)?`,
        );
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ECONNREFUSED") {
        throw new Error(
          `no server at ${SERVER.origin}: docker compose up -d nuxt-mtls (deploy/), or unset DRM_MANAGED to let the suite bring up its own test stack`,
        );
      }
      throw e;
    }
    return;
  }

  // Bootstrap process: provision (unless DRM_MANAGED=1 already names a running stack),
  // then hand off to a fresh Vitest process carrying the test stack's env.
  const { managed } = acquireStack();
  const { spawnSync } = await import("node:child_process");
  const env = {
    ...process.env,
    ...(managed ? {} : testStackExports()),
    DRM_TEST_STACK_DONE: "1",
  };
  // `run` is put back below; whatever else was given (file filters, --config) passes through.
  const args = process.argv.slice(2).filter((a) => a !== "run");
  const child = spawnSync(
    process.execPath,
    ["node_modules/vitest/vitest.mjs", "run", ...args],
    {
      encoding: "utf8",
      env,
      stdio: "inherit",
      cwd: process.cwd(),
    },
  );
  // The child ran the suite, so this process must stop before it runs the tests again.
  process.exit(child.status ?? 1);
}
