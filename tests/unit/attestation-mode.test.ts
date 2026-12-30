/**
 * @module tests/unit/attestation-mode
 *
 * server/utils/attestation.ts attestationMode(): what DEVICE_ATTESTATION means, unset included.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { attestationMode } from "../../server/server/utils/attestation.ts";

describe("DEVICE_ATTESTATION", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [undefined, "require"],
    ["", "require"],
    ["off", "off"],
    [" Report ", "report"],
    ["require", "require"],
    ["typo", "require"],
  ])("%j means %s", (value, mode) => {
    vi.stubEnv("DEVICE_ATTESTATION", value);
    expect(attestationMode()).toBe(mode);
  });
});
