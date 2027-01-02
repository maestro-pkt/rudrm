/**
 * @module tests/e2e/global-setup
 *
 * Playwright globalSetup: verify the stack the config provisioned (TODO #103).
 * playwright.config.ts calls acquireStack() before importing lib/drm.mjs, so by the
 * time tests run the env already names the dedicated `rudrm-test` stack (or the
 * DRM_MANAGED=1 external stack the caller pointed DRM_SERVER at). This just fails
 * fast with a clear message instead of 100 connection errors.
 */
/**
 * Check the Node version, the test PKI and that alice can sign in.
 * Called by: Playwright, once before any test (`globalSetup` in playwright.config.ts).
 * @throws with the command that fixes it, when a prerequisite is missing
 */
export default async function globalSetup() {
  // Imported dynamically: lib/drm.mjs reads the environment as it loads, so acquireStack() must run first.
  const { acquireStack } = await import("../lib/test-stack.mjs");
  acquireStack();
  (await import("../lib/browser-coverage")).reset();
  const { http, nodeVersionOk, PKI_OUT, SERVER } =
    await import("../lib/drm.mjs");
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");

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
}
