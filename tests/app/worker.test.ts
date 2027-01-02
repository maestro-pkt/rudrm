/** The key worker's whole protocol, with real ML-KEM and AES-GCM: the keys stay inside, and a wipe leaves none. */
import {
  createCipheriv,
  createPublicKey,
  encapsulate,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const gcm = (key: Buffer, plain: Buffer) => {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
};

describe("the key worker", () => {
  it("opens a lease, decrypts, serves its cache and forgets everything on wipe", async () => {
    const sent: any[] = [];
    vi.spyOn(self, "postMessage").mockImplementation(
      (m: unknown) => void sent.push(m),
    );
    await import("../../server/app/workers/decrypt-worker");
    const send = async (msg: object) => {
      sent.length = 0;
      await (self.onmessage as any)({ data: msg });
      return sent[0];
    };

    expect(
      await send({
        type: "lease-ready",
        leaseId: "l",
        kemCiphertextB64: "",
        segments: [],
      }),
    ).toMatchObject({ type: "error", message: "worker not initialized" });
    const { jwk } = await send({ type: "init" });
    const { sharedKey, ciphertext } = encapsulate(
      createPublicKey({ format: "jwk", key: jwk }),
    );
    const wrapKey = Buffer.from(
      hkdfSync(
        "sha384",
        sharedKey,
        Buffer.alloc(0),
        Buffer.from("lease-1"),
        32,
      ),
    );
    const dek = randomBytes(32);
    expect(
      await send({
        type: "lease-ready",
        leaseId: "lease-1",
        kemCiphertextB64: ciphertext.toString("base64"),
        segments: [
          {
            segmentId: "s1",
            wrappedKeyB64: gcm(wrapKey, dek).toString("base64"),
          },
        ],
      }),
    ).toEqual({ type: "lease-ready-ack" });

    const sealed = new Uint8Array(gcm(dek, Buffer.from("the text"))).buffer;
    const text = (m: any) => Buffer.from(m.plaintext).toString();
    expect(
      text(
        await send({
          type: "decrypt-segment",
          segmentId: "s1",
          kind: "text",
          ciphertext: sealed,
        }),
      ),
    ).toBe("the text");
    expect(text(await send({ type: "get-cached", segmentId: "s1" }))).toBe(
      "the text",
    );
    expect(await send({ type: "get-cached", segmentId: "s2" })).toBeUndefined();
    expect(
      await send({
        type: "decrypt-segment",
        segmentId: "s2",
        kind: "text",
        ciphertext: sealed,
      }),
    ).toMatchObject({ type: "error", segmentId: "s2" });

    expect(await send({ type: "wipe" })).toEqual({ type: "wipe-ack" });
    expect(await send({ type: "get-cached", segmentId: "s1" })).toBeUndefined();
    expect(
      await send({
        type: "decrypt-segment",
        segmentId: "s1",
        kind: "text",
        ciphertext: sealed,
      }),
    ).toMatchObject({ type: "error" });
    expect(
      await send({
        type: "lease-ready",
        leaseId: "x",
        kemCiphertextB64: "",
        segments: [],
      }),
    ).toMatchObject({ type: "error" });
  });
});
