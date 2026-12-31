/**
 * @module tests/playwright.config
 * Playwright's configuration for the browser specs in e2e/: `npm run test:e2e` in tests/.
 */
import { defineConfig } from "@playwright/test";

// Playwright reads this config (and lib/drm.mjs) before globalSetup runs, and static
// imports evaluate first - so a cold start cannot learn the test stack's address from
// globalSetup's env. Provision here instead: unless DRM_MANAGED=1 names an external
// stack, bring up (or reuse) the dedicated `rudrm-test` stack, then dynamic-import
// lib/drm.mjs so baseURL, fixtures and workers all see the test stack (127.0.0.1:18443,
// pki/out-test). globalSetup then just verifies. See tests/lib/test-stack.mjs.
if (process.env.DRM_MANAGED !== "1") {
  const { acquireStack } = await import("./lib/test-stack.mjs");
  acquireStack();
}
const { SERVER } = await import("./lib/drm.mjs");

// Browser tests (plan.md §13) against a *running* stack, like the Vitest API
// suite: see tests/README.md. They drive the installed Chrome or Edge (no
// browser download) and present a test-PKI client certificate per person
// (e2e/fixtures.ts). One worker, one test at a time: they share one server,
// one audit chain and one set of test people.
//
//   npm run test:e2e         everything except the slow lease-lifecycle checks
//   npm run test:e2e:slow    those (about 4 minutes)
//   DRM_CHANNEL=msedge npm run test:e2e     use Edge; HEADED=1 shows the window
//   DRM_SERVER=https://localhost:443 DRM_MANAGED=1 npm run test:e2e   external stack
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "e2e-report" }]],
  outputDir: "e2e-results",
  use: {
    baseURL: SERVER.origin,
    channel: process.env.DRM_CHANNEL ?? "chrome",
    headless: !process.env.HEADED,
    ignoreHTTPSErrors: true, // the test CA isn't in the browser's trust store
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
