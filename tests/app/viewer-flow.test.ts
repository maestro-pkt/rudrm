/** The viewer page's Tier D flow and its actions, with the key holder's Worker and the server faked. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import Viewer from "../../server/app/pages/viewer/[id].vue";
import { app, fakeServer } from "./setup";

/** The decrypt Worker: answers the key holder's messages with the ciphertext it was given. */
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
        say({
          type: "pubkey",
          jwk: { kty: "AKP", alg: "ML-KEM-1024", pub: "p" },
        });
      if (m.type === "lease-ready") say({ type: "lease-ready-ack" });
      if (m.type === "wipe") say({ type: "wipe-ack" });
      if (m.type === "decrypt-segment") {
        cache.set(m.segmentId, m.ciphertext);
        say({
          type: "segment-plaintext",
          segmentId: m.segmentId,
          plaintext: m.ciphertext,
        });
      }
      if (m.type === "get-cached" && cache.has(m.segmentId)) {
        say({
          type: "segment-plaintext",
          segmentId: m.segmentId,
          plaintext: cache.get(m.segmentId),
        });
      }
    },
  };
  return { worker, sent };
}

/** An EventSource that keeps its listeners so a test can push an event. */
class FakeSource {
  static last: FakeSource;
  handlers = new Map<string, (e: any) => void>();
  closed = false;
  constructor() {
    FakeSource.last = this;
  }
  addEventListener(type: string, f: (e: any) => void) {
    this.handlers.set(type, f);
  }
  send(type: string, data: object) {
    this.handlers.get(type)!({ data: JSON.stringify(data) });
  }
  close() {
    this.closed = true;
  }
}

const meta = () => ({
  id: "c1",
  title: "Plan",
  contentType: "text",
  imageWidth: null,
  imageHeight: null,
  allowedTiers: ["D"],
  isCreator: false,
  readTracking: false,
  position: null,
  policies: [
    {
      tier: "D",
      canView: true,
      canClipWord: true,
      canClipPpt: true,
      canClipOutlook: true,
      canShare: true,
      canShareWhole: true,
      canRequestPrint: true,
      canAnnotate: true,
    },
  ],
  segments: [0, 1].map((i) => ({
    id: `s${i + 1}`,
    segmentIndex: i,
    kind: "text_paragraph",
    sizeBytes: 5,
    blockIndex: null,
    place: null,
    tileLeft: null,
    tileTop: null,
    tileWidth: null,
    tileHeight: null,
  })),
});

function routes(
  overrides: Record<string, unknown | ((body: any) => unknown)> = {},
) {
  return {
    "GET /api/session": {
      signedIn: true,
      email: "bob@x.test",
      userNumber: "1234567",
      canCreate: true,
    },
    "GET /api/content/c1": meta(),
    "POST /api/license": { licenseId: "lic1", viewCode: "654321" },
    "POST /api/lease": {
      leaseId: "lease1",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      kemCiphertext: "kem",
      segments: [
        { segmentId: "s1", wrappedKey: "w1" },
        { segmentId: "s2", wrappedKey: "w2" },
      ],
    },
    "GET /api/lease/lease1/font": { charMap: {}, fontWoff2Base64: "AA==" },
    "GET /api/annotations": { layerId: null, blob: null },
    "GET /api/segment/s1": () =>
      new Response(new TextEncoder().encode("Hello "), { status: 200 }),
    "GET /api/segment/s2": () =>
      new Response(new TextEncoder().encode("world"), { status: 200 }),
    "GET /api/print-requests": { outgoing: [] },
    "GET /api/users/directory": [
      { email: "carol@x.test", displayName: "Carol" },
    ],
    "POST /api/share": {},
    "POST /api/clip": { ref: "11111111-1111-4111-8111-111111111111:whole" },
    "POST /api/print-requests": {
      requestId: "p1",
      clean: false,
      status: "pending",
    },
    "POST /api/print-requests/p1/use": { requestId: "p1", clean: false },
    ...overrides,
  };
}

async function settle(check: () => boolean) {
  for (let i = 0; i < 30; i++) {
    await flushPromises();
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await flushPromises();
}

async function openViewer(
  overrides: Record<string, unknown | ((body: any) => unknown)> = {},
) {
  const calls = fakeServer(routes(overrides));
  app.route.params = { id: "c1" };
  const wrapper = mount(Viewer, {
    shallow: true,
    global: { renderStubDefaultSlot: true, config: { warnHandler: () => {} } },
  });
  const vm = wrapper.vm as any;
  await settle(
    () =>
      vm.status === "ready" ||
      vm.status === "error" ||
      vm.status === "ended" ||
      vm.status === "elsewhere" ||
      vm.status === "managed-only",
  );
  return { wrapper, vm, calls };
}

const changes = (calls: { method: string; url: string; body: any }[]) =>
  calls.filter((c) => c.method !== "GET");
const { worker } = fakeWorker();

beforeEach(() => {
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        return worker as never;
      }
    },
  );
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "FontFace",
    class {
      constructor(
        public family: string,
        public source: string,
      ) {}
      async load() {
        return this;
      }
    },
  );
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: async () => [], add: vi.fn(), ready: Promise.resolve() },
  });
  vi.stubGlobal("requestAnimationFrame", (fn: (t: number) => void) => {
    const id = 1;
    queueMicrotask(() => fn(0));
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
  Object.defineProperty(document, "hasFocus", {
    configurable: true,
    value: () => true,
  });
  vi.stubGlobal("print", vi.fn());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) },
  });
});

describe("the viewer page", () => {
  it("loads a Tier D item, shows its watermark, shares it, clips it, asks to print and ends on a revoke", async () => {
    const { wrapper, vm, calls } = await openViewer();
    expect(vm.status).toBe("ready");
    expect(vm.contentMeta).toMatchObject({ id: "c1", title: "Plan" });
    expect(vm.viewTier).toBe("D");
    expect(vm.watermarkLabel).toContain("Tier D");
    expect(vm.watermarkLabel).toContain("user no. 1234567");
    expect(vm.watermarkLabel).not.toContain("lease");
    expect(calls.some((c) => c.url === "/api/lease/lease1/font")).toBe(true);
    expect(vm.annotator).toBeTruthy();
    expect(vm.canClip).toEqual({ word: true, ppt: true, outlook: true });
    expect(vm.canShare).toEqual({ part: true, whole: true });
    expect(vm.canAskPrint).toBe(true);
    expect(vm.printItems.map((p: any) => p.label)).toEqual([
      "Protected document…",
      "Without visible watermark…",
    ]);

    // Share the whole item with Carol.
    await vm.openShare(true);
    expect(vm.shareOpen).toBe(true);
    vm.shareTo = [{ email: "carol@x.test", displayName: "Carol" }];
    vm.shareNote = "  for review  ";
    await vm.sendShare();
    expect(vm.shareOpen).toBe(false);
    expect(vm.shareMessage).toContain("the whole item");
    expect(changes(calls).find((c) => c.url === "/api/share")!.body).toEqual({
      contentId: "c1",
      sharedToEmail: "carol@x.test",
      tier: "D",
      contextNote: "for review",
      range: { kind: "whole" },
    });
    // A selection share needs a selection first.
    await vm.openShare(false);
    expect(vm.shareMessage).toBe("Select the text to share first.");

    // Copy to Word and to an Outlook email.
    await vm.copyTo("word");
    expect(vm.clipMessage).toContain("Word");
    expect(
      changes(calls)
        .filter((c) => c.url === "/api/clip")
        .at(-1)!.body,
    ).toMatchObject({
      contentId: "c1",
      tier: "D",
      targetApp: "word",
      range: { kind: "whole" },
    });
    await vm.copyTo("outlook");
    expect(vm.clipMessage).toContain("protected reference");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      expect.stringContaining(
        "[RUDRM:11111111-1111-4111-8111-111111111111:whole]",
      ),
    );

    // Ask to print, then print once approved.
    vm.openPrintAsk(false);
    vm.printJustification = "Need it for the meeting";
    await vm.sendPrintAsk();
    expect(vm.printMessage).toContain("Print request sent");
    expect(
      changes(calls).find((c) => c.url === "/api/print-requests")!.body,
    ).toEqual({
      contentId: "c1",
      justification: "Need it for the meeting",
      clean: false,
    });
    vm.printReqs = [{ id: "p1", clean: false, status: "approved" }];
    expect(vm.printItems[0].label).toBe("Protected document: print now");
    await vm.startPrint(false);
    await settle(() =>
      calls.some((c) => c.url === "/api/print-requests/p1/use"),
    );
    expect(window.print).toHaveBeenCalled();

    // A pushed revoke of this license ends the view and wipes the keys.
    FakeSource.last.send("revoke", { licenseId: "lic1", contentId: "c1" });
    await flushPromises();
    expect(vm.status).toBe("ended");
    expect(vm.endedReason).toContain("revoked");
    expect(FakeSource.last.closed).toBe(true);
    wrapper.unmount();
  });

  it("shows a load error when the item can't be fetched, with the step it failed at", async () => {
    const { vm } = await openViewer({
      "GET /api/content/c1": () => new Response("no", { status: 500 }),
    });
    expect(vm.status).toBe("error");
    expect(vm.errorMessage).toContain("content fetch failed: 500");
    expect(vm.errorMessage).toContain("requesting item details");
  });

  it("ends when a license is refused, and when a print is approved or declined over SSE", async () => {
    const { vm } = await openViewer({
      "POST /api/license": () =>
        new Response('{"statusMessage":"no license"}', { status: 403 }),
    });
    expect(vm.status).toBe("error");
    expect(vm.errorMessage).toContain("license request failed: 403 no license");

    const second = await openViewer();
    FakeSource.last.send("print-decided", {
      contentId: "c1",
      status: "approved",
      clean: true,
    });
    await flushPromises();
    expect(second.vm.printMessage).toContain("approved");
    expect(app.toasts.at(-1)).toMatchObject({
      summary: "Print without visible watermark approved",
    });
    FakeSource.last.send("print-decided", {
      contentId: "c1",
      status: "declined",
      clean: false,
    });
    await flushPromises();
    expect(second.vm.printMessage).toContain("declined");
    expect(app.toasts.at(-1)).toMatchObject({ summary: "Print declined" });
    FakeSource.last.send("print-decided", {
      contentId: "other",
      status: "declined",
      clean: false,
    });
    await flushPromises();
    second.wrapper.unmount();
  });

  it("pauses on blur, resumes after checking the lease, and ends when the lease is refused on renewal", async () => {
    const { vm, wrapper } = await openViewer();
    expect(vm.status).toBe("ready");
    window.dispatchEvent(new Event("blur"));
    expect(vm.hidden).toBe(true);
    window.dispatchEvent(new Event("focus"));
    await flushPromises();
    expect(vm.hidden).toBe(false);

    // Renewal refused: the view ends with the server's reason.
    fakeServer(
      routes({
        "POST /api/lease": () =>
          new Response('{"statusMessage":"revoked"}', { status: 401 }),
      }),
    );
    await vm.renewLease();
    await flushPromises();
    expect(vm.status).toBe("ended");
    expect(vm.endedReason).toContain("ended: revoked");
    wrapper.unmount();
  });

  it("when the lease itself runs out, says so and offers to reopen the item", async () => {
    const { wrapper, vm } = await openViewer();
    expect(vm.status).toBe("ready");
    vm.endView("Your access to this item has expired.", true);
    await flushPromises();
    expect(vm.status).toBe("ended");
    expect(vm.endedExpired).toBe(true);
    expect(wrapper.find("h1").text()).toBe(
      "The lease for this content has expired",
    );
    expect(wrapper.text()).toContain(
      "Press here to request a new one or reopen this item",
    );
    const button = wrapper
      .findAll("button")
      .find((b) => b.text() === "Reopen this item");
    expect(button).toBeTruthy();
    wrapper.unmount();
  });

  it("keeps the view when renewal fails for a network reason, and blocks copy shortcuts", async () => {
    const { vm, wrapper } = await openViewer();
    vi.useFakeTimers();
    fakeServer(
      routes({
        "POST /api/lease": () => {
          throw new Error("offline");
        },
      }),
    );
    await vm.renewLease();
    expect(vm.status).toBe("ready");
    vi.useRealTimers();

    const ev = new KeyboardEvent("keydown", {
      key: "c",
      ctrlKey: true,
      cancelable: true,
    });
    document.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    const plain = new KeyboardEvent("keydown", { key: "c", cancelable: true });
    document.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it("reports errors from sharing and clipping", async () => {
    const { vm, wrapper } = await openViewer({
      "GET /api/users/directory": () => new Response("no", { status: 500 }),
      "POST /api/clip": () =>
        new Response('{"statusMessage":"not allowed"}', { status: 403 }),
    });
    await vm.openShare(true);
    expect(vm.shareMessage).toContain("Couldn't load people");
    await vm.copyTo("ppt");
    expect(vm.clipMessage).toBe("Copy failed: not allowed");
    wrapper.unmount();
  });
});
