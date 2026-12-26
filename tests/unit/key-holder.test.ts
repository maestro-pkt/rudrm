/**
 * The Tier D key holder's side of the decrypt Worker: a failed request or a failed Worker must
 * end the wait, not leave the viewer loading for ever.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("~/utils/drm-extension", () => ({ agentBridge: () => null }));
const { workerKeyHolder } = await import("../../server/app/utils/key-holder.ts");

/** A Worker that answers each request with whatever `answer` returns. */
function fakeWorker(answer: (request: any) => object | undefined) {
  const worker = new EventTarget() as EventTarget & { postMessage(m: any): void; terminate(): void };
  worker.postMessage = (m) => {
    const data = answer(m);
    if (data) queueMicrotask(() => worker.dispatchEvent(Object.assign(new Event("message"), { data })));
  };
  worker.terminate = vi.fn();
  return worker;
}

describe("workerKeyHolder", () => {
  it("rejects a decryption the Worker reports as failed", async () => {
    const worker = fakeWorker((m) => ({ type: "error", segmentId: m.segmentId, message: "no key for segment" }));
    await expect(workerKeyHolder(worker as any).decrypt("s1", new Uint8Array(40))).rejects.toThrow("no key for segment");
  });

  it("rejects a waiting request, and later ones, when the Worker fails", async () => {
    const worker = fakeWorker(() => undefined);
    const holder = workerKeyHolder(worker as any);
    const waiting = holder.leaseRequest("licence", []);
    worker.dispatchEvent(new Event("error"));
    await expect(waiting).rejects.toThrow("decryption worker failed");
    await expect(holder.decrypt("s1", new Uint8Array(40))).rejects.toThrow("decryption worker failed");
    await holder.wipe();
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("answers each segment's request with its own plaintext", async () => {
    const worker = fakeWorker((m) => ({ type: "segment-plaintext", segmentId: m.segmentId, plaintext: new Uint8Array([Number(m.segmentId)]).buffer }));
    const holder = workerKeyHolder(worker as any);
    const [one, two] = await Promise.all([holder.decrypt("1", new Uint8Array(40)), holder.decrypt("2", new Uint8Array(40))]);
    expect([one[0], two[0]]).toEqual([1, 2]);
  });
});
