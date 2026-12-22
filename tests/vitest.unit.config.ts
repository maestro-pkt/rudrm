import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const SERVER_UTILS = resolve(REPO, "server", "server", "utils").replaceAll("\\", "/");

// Server unit tests (throwaway/improve-test-coverage.md Phase 1): pure logic
// in server/server/utils/** with the DB, KMS and PKI edges mocked. No stack,
// no Docker, no globalSetup - `npm run test:unit` here. The live-stack
// contract stays in api/ (npm test); these pin the invariants that are
// painful to reach over HTTP (hash-chain canonicalization, window math,
// document allowlist, token tamper).
export default defineConfig({
  // Root = repo root so v8 coverage can instrument server/server/utils/**;
  // test discovery stays scoped to tests/unit via include below.
  root: REPO,
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    reporters: ["verbose"],
    coverage: {
      provider: "v8",
      // Report on the server utils the unit layer exercises; the rest of
      // server/ is integration-covered (tests/api) and would need the stack.
      // Globs are repo-root-relative (this config sets root to the repo
      // root). On Windows, absolute-path includes matched nothing in testing
      // (2026-12-21); the repo-relative form is the portable one.
      include: ["server/server/utils/*.ts"],
      exclude: [
        "server/server/utils/metrics.ts",
        "server/server/utils/kms.ts",
        "server/server/utils/kmip.ts",
        "server/server/utils/openbao.ts",
        "server/server/utils/s3.ts",
      ],
      reporter: ["text", "json-summary"],
      reportsDirectory: "./coverage/unit",
    },
  },
  resolve: {
    alias: {
      // Server sources import each other with explicit .ts / extensionless
      // paths; Vitest resolves both. Nothing to alias - this is documentation.
    },
  },
});
