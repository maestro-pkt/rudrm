/**
 * @module tests/vitest.unit.config
 * The unit suite's Vitest configuration: `npm run test:unit` in tests/, and `npm run test:unit:cov`
 * for coverage, which deploy/ci/coverage-badge.mjs reads.
 *
 * Server unit tests: logic in server/server/utils with the KMS and PKI edges mocked and the database
 * either mocked or in-process (unit/pg.ts), and a
 * few other parts that need no server (the browser extension, renew-certs.sh, the TLS reload). No
 * stack, no Docker, no globalSetup. The live-stack contract stays in api/ (npm test); these pin the
 * invariants that are painful to reach over HTTP (hash-chain canonicalization, window math,
 * document allowlist, token tamper).
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
/**
 * COVERAGE_LINES=1: report every server source, tested or not, as lcov. deploy/ci/coverage-combine.mjs
 * takes its list of executable lines from that run.
 */
const ALL_SERVER_LINES = process.env.COVERAGE_LINES === "1";

/** Not used at present: the coverage globs below are relative to the repo root. */
const SERVER_UTILS = resolve(REPO, "server", "server", "utils").replaceAll("\\", "/");

export default defineConfig({
  // Root = repo root so v8 coverage can instrument server/server/utils/**;
  // test discovery stays scoped to tests/unit via include below.
  root: REPO,
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // So that the alias below reaches drizzle's own import of PGlite.
    server: { deps: { inline: [/drizzle-orm/] } },
    reporters: ["verbose"],
    coverage: {
      provider: "v8",
      // Report on the server utils the unit layer exercises; the rest of
      // server/ is integration-covered (tests/api) and would need the stack.
      // Globs are repo-root-relative (this config sets root to the repo
      // root). On Windows, absolute-path includes matched nothing in testing
      // (2026-12-21); the repo-relative form is the portable one.
      include: ALL_SERVER_LINES ? ["server/server/**/*.ts"] : ["server/server/utils/*.ts"],
      exclude: ALL_SERVER_LINES ? ["server/server/db/seed.ts", "**/*.d.ts"] : [
        "server/server/utils/metrics.ts",
        "server/server/utils/kms.ts",
        "server/server/utils/kmip.ts",
        "server/server/utils/openbao.ts",
        "server/server/utils/s3.ts",
      ],
      reporter: ALL_SERVER_LINES ? ["lcovonly"] : ["text", "json-summary", "lcovonly"],
      reportsDirectory: ALL_SERVER_LINES ? "./coverage/server-lines" : "./coverage/unit",
    },
  },
  resolve: {
    alias: {
      // unit/pg.ts: drizzle's PGlite driver lives under server/node_modules, PGlite itself here.
      "@electric-sql/pglite": resolve(HERE, "node_modules/@electric-sql/pglite/dist/index.js"),
    },
  },
});
