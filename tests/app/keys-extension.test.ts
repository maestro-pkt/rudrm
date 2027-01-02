/** Who holds the lease keys (utils/key-holder), and the two ways the viewer talks to what is
 *  installed on the PC (utils/drm-extension). */
import { describe, expect, it, vi } from "vitest";
import {
  agentKeyHolder,
  workerKeyHolder,
} from "../../server/app/utils/key-holder";
import {
  agentBridge,
  attestDevice,
  deviceStatusViaExtension,
  extensionPresent,
  hostInfo,
  inProtectedViewer,
  launchProtectedViewerLink,
  openProtectedViewer,
  protectedViewerLink,
} from "../../server/app/utils/drm-extension";

/** A WebView2 bridge whose agent answers as `answer` says; undefined answers nothing. */
function bridge(answer: (message: any) => object | undefined) {
  const listeners = new Set<(e: MessageEvent) => void>();
  const sent: any[] = [];
  vi.stubGlobal("chrome", {
    webview: {
      postMessage(m: any) {
        sent.push(m);
        const reply = answer(m);
        if (reply)
          queueMicrotask(() =>
            listeners.forEach((l) =>
              l({ data: { id: m.id, ...reply } } as MessageEvent),
            ),
          );
      },
      addEventListener: (_: string, l: (e: MessageEvent) => void) =>
        listeners.add(l),
      removeEventListener: (_: string, l: (e: MessageEvent) => void) =>
        listeners.delete(l),
    },
  });
  return sent;
}

/** The decrypt Worker, answering the messages key-holder sends it. */
function fakeWorker() {
  const listeners = new Set<(e: { data: any }) => void>();
  const sent: any[] = [];
  const cache = new Map<string, ArrayBuffer>();
  const say = (data: any) =>
    queueMicrotask(() => listeners.forEach((l) => l({ data })));
  const worker = {
    terminated: false,
    addEventListener: (_: string, l: any) => listeners.add(l),
    removeEventListener: (_: string, l: any) => listeners.delete(l),
    terminate() {
      this.terminated = true;
    },
    postMessage(m: any) {
      sent.push(m);
      if (m.type === "init")
        say({ type: "pubkey", jwk: { kty: "AKP", pub: "p" } });
      if (m.type === "lease-ready") say({ type: "lease-ready-ack" });
      if (m.type === "wipe") say({ type: "wipe-ack" });
      if (m.type === "decrypt-segment") {
        cache.set(m.segmentId, m.ciphertext);
        say({
          type: "segment-plaintext",
          segmentId: "another",
          plaintext: new ArrayBuffer(1),
        });
        say({
          type: "segment-plaintext",
          segmentId: m.segmentId,
          plaintext: m.ciphertext,
        });
      }
      if (m.type === "get-cached" && cache.has(m.segmentId))
        say({
          type: "segment-plaintext",
          segmentId: m.segmentId,
          plaintext: cache.get(m.segmentId),
        });
    },
  };
  return { worker, sent };
}

const lease = {
  leaseId: "l1",
  kemCiphertext: "kem",
  segments: [{ segmentId: "s1", wrappedKey: "w1" }],
  annotations: { layerId: "layer", wrappedKey: "w2", keptUntil: "" },
};

describe("the Tier D key holder", () => {
  it("gets a key, hands over every wrapped key, decrypts its own segment and wipes", async () => {
    const { worker, sent } = fakeWorker();
    const holder = workerKeyHolder(worker as unknown as Worker);
    expect((await holder.leaseRequest("lic", ["s1"])).clientKemPub.pub).toBe(
      "p",
    );
    await holder.acceptLease(lease);
    // The annotation layer is one more key.
    expect(sent.at(-1).segments).toEqual([
      { segmentId: "s1", wrappedKeyB64: "w1" },
      { segmentId: "layer", wrappedKeyB64: "w2" },
    ]);
    const blob = new Uint8Array([9, 1, 2, 3]).subarray(1); // a view on a larger buffer
    expect([...(await holder.decrypt("s1", blob))]).toEqual([1, 2, 3]);
    expect([...(await holder.cached("s1"))!]).toEqual([1, 2, 3]);
    await holder.wipe();
    expect(worker.terminated).toBe(true);
  });

  it("answers null for a segment the Worker has no copy of", async () => {
    vi.useFakeTimers();
    const { worker } = fakeWorker();
    const found = workerKeyHolder(worker as unknown as Worker).cached("never");
    await vi.advanceTimersByTimeAsync(500);
    expect(await found).toBeNull();
  });
});

describe("the Tier E key holder", () => {
  it("has the agent do every key operation, and keeps no plaintext after a wipe", async () => {
    const sent = bridge((m) =>
      m.type === "tier-e-lease-key"
        ? { ok: true, clientKemPub: { pub: "a" }, deviceProof: { nonce: "n" } }
        : m.type === "decrypt"
          ? { ok: true, plaintext: btoa("hello") }
          : { ok: true },
    );
    const holder = agentKeyHolder();
    expect(await holder.leaseRequest("lic", ["s1"], "prev")).toEqual({
      clientKemPub: { pub: "a" },
      deviceProof: { nonce: "n" },
    });
    await holder.acceptLease(lease);
    expect(
      new TextDecoder().decode(
        await holder.decrypt("s1", new Uint8Array(40000)),
      ),
    ).toBe("hello");
    expect(atob(sent.at(-1).blob)).toHaveLength(40000);
    expect(await holder.cached("s1")).not.toBeNull();
    const late = holder.decrypt("s2", new Uint8Array(1));
    await holder.wipe();
    await late;
    expect(await holder.cached("s1")).toBeNull();
    expect(await holder.cached("s2")).toBeNull();
    expect(sent.map((m) => m.type)).toContain("wipe");
  });

  it("ends the view when the server refused the device, and not for a network error", async () => {
    bridge(() => ({
      ok: false,
      error: "HTTP status client error (401 Unauthorized)",
    }));
    await expect(
      agentKeyHolder().leaseRequest("lic", []),
    ).rejects.toMatchObject({ status: 401 });
    bridge(() => ({ ok: false, error: "connection reset" }));
    await expect(attestDevice()).rejects.toMatchObject({ status: undefined });
    await expect(agentBridge("decrypt")).rejects.toThrow(
      "rudrm-agent: connection reset",
    );
  });
});

describe("the protected viewer's bridge", () => {
  it("isn't there in an ordinary browser", async () => {
    expect(inProtectedViewer()).toBe(false);
    await expect(attestDevice()).rejects.toThrow(
      "only in the RUDRM protected viewer",
    );
    expect(await hostInfo()).toEqual({
      capture: "unknown: not in the protected viewer",
    });
  });

  it("gives the token, and gives up on an agent that says nothing", async () => {
    const sent = bridge((m) =>
      m.type === "attest" ? { ok: true, attestationToken: "t" } : undefined,
    );
    expect(await attestDevice()).toBe("t");
    // A payload can't replace the request's own type or id.
    vi.useFakeTimers();
    const silent = agentBridge("decrypt", { type: "wipe", id: 0 });
    const failed = expect(silent).rejects.toThrow("didn't answer");
    await vi.advanceTimersByTimeAsync(20_000);
    await failed;
    expect(sent.at(-1).type).toBe("decrypt");
    expect(sent.at(-1).id).toBeGreaterThan(0);
  });
});

describe("the extension", () => {
  /** Stands in for the content script: answers the page's requests. */
  function extension(answer: (m: any) => object) {
    const sent: any[] = [];
    vi.spyOn(window, "postMessage").mockImplementation((m: any) => {
      sent.push(m);
      const reply = { source: "rudrm-extension", id: m.id, ...answer(m) };
      // Ignored: the wrong origin, and the right origin from another window.
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { ...reply, ok: false },
          origin: "https://evil.test",
          source: window,
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: reply,
          origin: location.origin,
          source: window,
        }),
      );
    });
    return sent;
  }

  it("says whether it is there, and what this device can do", async () => {
    extension((m) =>
      m.type === "device-status"
        ? {
            ok: true,
            deviceReady: true,
            deviceStatus: "enrolled",
            deviceTpm: true,
          }
        : { ok: true },
    );
    expect(await extensionPresent()).toBe(true);
    expect(await deviceStatusViaExtension()).toEqual({
      ready: true,
      status: "enrolled",
      tpm: true,
    });
    expect((await openProtectedViewer("c")).ok).toBe(true);
  });

  it("tries three times before saying it isn't", async () => {
    vi.useFakeTimers();
    const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    const present = extensionPresent();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await present).toBe(false);
    expect(posted).toHaveBeenCalledTimes(3);
  });

  it("builds a viewer link from a content id and nothing else", () => {
    expect(protectedViewerLink("0F8FAD5B-D9CB-469F-A165-70867728950E")).toBe(
      "rudrm://open?content=0f8fad5b-d9cb-469f-a165-70867728950e",
    );
    expect(() => protectedViewerLink("x&server=https://evil.test")).toThrow(
      "not a content id",
    );
  });

  it("knows a link was taken when the page loses focus, and that it wasn't when nothing happens", async () => {
    vi.useFakeTimers();
    const taken = launchProtectedViewerLink("#taken");
    window.dispatchEvent(new Event("blur"));
    expect(await taken).toEqual({ ok: true });
    const ignored = launchProtectedViewerLink("#ignored", 100);
    await vi.advanceTimersByTimeAsync(100);
    expect((await ignored).ok).toBe(false);
  });
});
