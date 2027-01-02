/**
 * @module tests/unit/aes-gcm.test
 * GCM accepts a shortened tag unless authTagLength is set, so a truncated blob
 * would be checked against as few as 4 bytes. Both unwrap paths must refuse it.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("../../server/server/utils/metrics.ts", () => ({
  timed: (_op: string, fn: () => unknown) => fn(),
}));

/** Holds the KEK file that kms.ts reads (KMS_KEK_PATH), set before kms.ts is imported. */
const dir = mkdtempSync(join(tmpdir(), "rudrm-kek-"));
const kek = randomBytes(32);
writeFileSync(join(dir, "kek.bin"), kek);
process.env.KMS_KEK_PATH = join(dir, "kek.bin");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const { aesGcmDecrypt, aesGcmEncrypt } =
  await import("../../server/server/utils/aes-gcm.ts");
const { unwrapKey } = await import("../../server/server/utils/kms.ts");

/**
 * A genuine iv || 4-byte tag over an empty message: valid GCM, too short.
 * Called by: the "GCM tag length" tests.
 */
function shortTagBlob(key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 4 });
  cipher.final();
  return Buffer.concat([iv, cipher.getAuthTag()]);
}

describe("GCM tag length", () => {
  it("aesGcmDecrypt still round-trips, including an empty message", () => {
    const key = randomBytes(32);
    for (const text of ["", "hello"]) {
      expect(
        aesGcmDecrypt(key, aesGcmEncrypt(key, Buffer.from(text))).toString(),
      ).toBe(text);
    }
  });

  it("aesGcmDecrypt refuses a 4-byte tag", () => {
    const key = randomBytes(32);
    expect(() => aesGcmDecrypt(key, shortTagBlob(key))).toThrow();
  });

  it("file-KEK unwrap refuses a 4-byte tag", async () => {
    await expect(
      unwrapKey(shortTagBlob(kek).toString("base64")),
    ).rejects.toThrow();
  });
});
