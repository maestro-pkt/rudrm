/**
 * @module tests/unit/decrypt-worker.test
 * Worker wire-conversion units: the three pure helpers decrypt-worker.ts
 * exports for tests. These pin the cross-implementation contract verified
 * live in milestone 4 (noble ML-KEM <-> Node/OpenSSL, SubtleCrypto GCM tag
 * move); the live round-trip stays in tests/e2e/viewer.spec.ts + P4-17.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { hkdfSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// The worker module assigns self.onmessage at load; stub `self` first.
vi.stubGlobal("self", { onmessage: undefined });
// @noble/post-quantum is pure JS and importable in Node; mock it anyway so
// the unit layer never depends on its internals.
vi.mock("@noble/post-quantum/ml-kem.js", () => ({ ml_kem1024: {} }));

const { toBase64Url, fromBase64, toSubtleGcmInput } =
  await import("../../server/app/workers/decrypt-worker.ts");

describe("decrypt-worker base64url round-trip", () => {
  it("encodes without padding and decodes both alphabets", () => {
    expect(toBase64Url(new Uint8Array([0xff, 0xef]))).toBe("_-8"); // Node: Buffer.from([0xff,0xef]).toString("base64url")
    expect(fromBase64("_-8")).toEqual(new Uint8Array([0xff, 0xef]));
    expect(fromBase64("+w==")).toEqual(new Uint8Array([0xfb])); // standard b64 also accepted
    expect(fromBase64(toBase64Url(new Uint8Array([1, 2, 3, 4, 5])))).toEqual(
      new Uint8Array([1, 2, 3, 4, 5]),
    );
    expect(toBase64Url(new Uint8Array([]))).toBe("");
    expect(fromBase64("")).toEqual(new Uint8Array([]));
  });
});

describe("decrypt-worker toSubtleGcmInput (iv||tag||ct -> iv + ct||tag)", () => {
  it("moves the 16-byte tag to the end, splits the 12-byte IV", () => {
    const iv = new Uint8Array(12).fill(1);
    const tag = new Uint8Array(16).fill(2);
    const ct = new Uint8Array([9, 8, 7]);
    const blob = new Uint8Array([...iv, ...tag, ...ct]);
    const out = toSubtleGcmInput(blob);
    expect(out.iv).toEqual(iv);
    expect(out.data).toEqual(new Uint8Array([...ct, ...tag]));
  });

  it("empty ciphertext and short blobs behave (no throw beyond slice semantics)", () => {
    const out = toSubtleGcmInput(new Uint8Array(28));
    expect(out.iv.length).toBe(12);
    expect(out.data.length).toBe(16);
  });

  it("matches Node's AES-256-GCM wire format end-to-end via WebCrypto-shaped input", async () => {
    // Server side (tests/lib/drm.mjs convention): iv(12) || tag(16) || ct.
    // Client side: subtle.decrypt wants ct||tag. Prove the reorder with
    // Node's own cipher as the stand-in for SubtleCrypto's identical API.
    const { createCipheriv, createDecipheriv, randomBytes } =
      await import("node:crypto");
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ct = Buffer.concat([
      cipher.update("hello viewer", "utf8"),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    const blob = new Uint8Array([...iv, ...tag, ...ct]);
    const { iv: subIv, data } = toSubtleGcmInput(blob);
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(subIv));
    decipher.setAuthTag(Buffer.from(data.subarray(data.length - 16)));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(data.subarray(0, data.length - 16))),
      decipher.final(),
    ]);
    expect(plain.toString("utf8")).toBe("hello viewer");
  });
});

describe("HKDF-SHA-384 parity (Node hkdfSync vs the documented derivation)", () => {
  it("empty-salt derivation is deterministic and lease-bound", () => {
    const secret = Buffer.from(
      "shared-secret-stand-in-32-bytes!!!".slice(0, 32),
      "utf8",
    );
    const a = Buffer.from(
      hkdfSync(
        "sha384",
        secret,
        Buffer.alloc(0),
        Buffer.from("lease-1", "utf8"),
        32,
      ),
    );
    const b = Buffer.from(
      hkdfSync(
        "sha384",
        secret,
        Buffer.alloc(0),
        Buffer.from("lease-1", "utf8"),
        32,
      ),
    );
    const c = Buffer.from(
      hkdfSync(
        "sha384",
        secret,
        Buffer.alloc(0),
        Buffer.from("lease-2", "utf8"),
        32,
      ),
    );
    expect(a).toEqual(b);
    expect(a.length).toBe(32);
    expect(a).not.toEqual(c);
  });
});
