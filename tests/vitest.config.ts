/**
 * @module tests/vitest.config
 * The API suite's Vitest configuration: `npm test` in tests/. vitest.slow.config.ts extends it.
 *
 * API integration tests (plan.md §13) against a *running* stack - see tests/README.md. Files run
 * one at a time: they share one server, one audit chain and one device, and P5's tamper test
 * briefly breaks the chain.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["api/**/*.test.ts"],
    globalSetup: ["api/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    reporters: ["verbose"],
  },
});
