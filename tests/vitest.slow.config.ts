import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

// Adds the timed checks (lease expiry, access window closing, nonce expiry):
// several minutes of waiting in total.
export default mergeConfig(base, defineConfig({ test: { env: { DRM_SLOW: "1" }, testTimeout: 240_000 } }));
