/**
 * @module tests/e2e/global-teardown
 * Playwright globalTeardown: turns what the pages ran into a coverage report, when
 * BROWSER_COVERAGE=1 (lib/browser-coverage.ts).
 */
export default async function globalTeardown() {
  const { ENABLED, report } = await import("../lib/browser-coverage");
  if (!ENABLED) return;
  const { CONTAINERS } = await import("../lib/drm.mjs");
  await report(CONTAINERS.nuxtMtls);
}
