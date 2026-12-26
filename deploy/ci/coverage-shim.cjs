/**
 * @module deploy/ci/coverage-shim
 * Test-stack only (mounted by deploy/docker-compose.test.yml, loaded via
 * NODE_OPTIONS=--require): make Node processes exit normally on
 * SIGTERM/SIGINT so NODE_V8_COVERAGE flushes its JSON on the way out.
 * Without this, `docker stop` kills server.mjs by signal and its coverage
 * is lost (the short-lived migrate/seed processes exit naturally and flush).
 * Never loaded outside the test compose override.
 */
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => process.exit(0));
}
