/**
 * @module tests/vitest.slow.config
 * The API suite with the timed checks: `npm run test:slow` in tests/. DRM_SLOW turns them on (SLOW
 * in api/util.ts).
 *
 * The timed checks are the ones that wait for real (lease expiry, access window closing, nonce
 * expiry): several minutes of waiting in total.
 */
import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

export default mergeConfig(
  base,
  defineConfig({ test: { env: { DRM_SLOW: "1" }, testTimeout: 240_000 } }),
);
