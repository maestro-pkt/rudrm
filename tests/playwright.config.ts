import { defineConfig } from "@playwright/test";

// Browser tests (plan.md §13) against a *running* stack, like the Vitest API
// suite: see tests/README.md. They drive the installed Chrome or Edge (no
// browser download) and present a test-PKI client certificate per person
// (e2e/fixtures.ts). One worker, one test at a time: they share one server,
// one audit chain and one set of test people.
//
//   npm run test:e2e         everything except the slow lease-lifecycle checks
//   npm run test:e2e:slow    those (about 4 minutes)
//   DRM_CHANNEL=msedge npm run test:e2e     use Edge; HEADED=1 shows the window
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "e2e-report" }]],
  outputDir: "e2e-results",
  use: {
    baseURL: process.env.DRM_SERVER ?? "https://localhost:8443",
    channel: process.env.DRM_CHANNEL ?? "chrome",
    headless: !process.env.HEADED,
    ignoreHTTPSErrors: true, // the test CA isn't in the browser's trust store
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
