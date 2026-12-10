import { defineConfig } from "vitest/config";

// API integration tests (plan.md §13) against a *running* stack - see
// tests/README.md. Files run one at a time: they share one server, one
// audit chain and one device, and P5's tamper test briefly breaks the chain.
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
