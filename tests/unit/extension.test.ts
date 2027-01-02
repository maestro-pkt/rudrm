/**
 * @module tests/unit/extension.test
 * Phase 2 headless tests: extension/background.js + content-bridge.js with a
 * chrome stub - no browser, no Edge, no native host (tests/manual/
 * viewer-tier-e.mjs remains the headed smoke until P11-01...05 are covered
 * here; deprecate it then, per 2026-12-21 decision).
 *
 * The extension files are plain scripts (no exports): background.js wires
 * chrome.runtime.onMessage at load and fetches test-server.json at load.
 * We load each in a vm context with a fake `chrome`/`crypto`/`fetch`, capture
 * the listener, then drive messages through it.
 *
 * Runs with `npm run test:unit` in tests/; it needs no running stack.
 */
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const backgroundSrc = readFileSync(
  new URL("../../extension/background.js", import.meta.url),
  "utf8",
);
const bridgeSrc = readFileSync(
  new URL("../../extension/content-bridge.js", import.meta.url),
  "utf8",
);

/** A well-formed content id. */
const UUID = "123e4567-e89b-42d3-a456-426614174000";
/** The server the extension is set up for. */
const SERVER = "https://drm.local:8443";

/** What background.js uses of a chrome.runtime.Port. */
interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onMessage: { addListener: ReturnType<typeof vi.fn> };
  onDisconnect: { addListener: ReturnType<typeof vi.fn> };
}

/**
 * Runs background.js in a new context with a stubbed `chrome`.
 * Called by: the "extension background: origin gate (P11-01/P11-03 headless)" tests and the
 * "extension background: open-viewer (P11-02 headless)" tests.
 *
 * @param opts.managedServer - the server an administrator's policy sets.
 * @param opts.devServer - the one in test-server.json; without it that file is missing.
 * @param opts.nativeReply - rudrm-agent's answer; null for none.
 * @param opts.nativeError - with no answer, the agent disconnects with this error.
 * @returns `send`, which delivers a message to the script and resolves with its reply, and the
 *   stubs.
 */
function loadBackground(
  opts: {
    managedServer?: string;
    devServer?: string | null;
    manifestVersion?: string;
    nativeReply?: (
      msg: Record<string, unknown>,
    ) => Record<string, unknown> | null;
    nativeError?: string;
  } = {},
) {
  let listener:
    | ((
        msg: unknown,
        sender: unknown,
        sendResponse: (r: unknown) => void,
      ) => boolean)
    | undefined;
  let nativePort: FakePort | undefined;
  let onNativeMessage: ((r: unknown) => void) | undefined;
  let onNativeDisconnect: (() => void) | undefined;

  const chrome = {
    runtime: {
      id: "fake-ext-id",
      getManifest: () => ({ version: opts.manifestVersion ?? "0.1.0" }),
      getURL: (p: string) => `chrome-extension://fake-ext-id/${p}`,
      connectNative: (name: string) => {
        if (name !== "com.rudrm.agent")
          throw new Error(`unexpected native host ${name}`);
        const port: FakePort = {
          postMessage: vi.fn((msg: Record<string, unknown>) => {
            const reply = opts.nativeReply
              ? opts.nativeReply(msg)
              : { requestId: msg.requestId, ok: true };
            if (reply) queueMicrotask(() => onNativeMessage?.(reply));
            else if (opts.nativeError) {
              (
                chrome.runtime as { lastError?: { message: string } }
              ).lastError = { message: opts.nativeError };
              queueMicrotask(() => onNativeDisconnect?.());
            }
          }),
          disconnect: vi.fn(),
          onMessage: {
            addListener: vi.fn((fn: (r: unknown) => void) => {
              onNativeMessage = fn;
            }),
          },
          onDisconnect: {
            addListener: vi.fn((fn: () => void) => {
              onNativeDisconnect = fn;
            }),
          },
        };
        nativePort = port;
        return port;
      },
      onMessage: {
        addListener: vi.fn((fn: typeof listener) => {
          listener = fn;
        }),
      },
      lastError: undefined as { message: string } | undefined,
    },
    storage: {
      managed: {
        get: async () =>
          opts.managedServer !== undefined
            ? { server: opts.managedServer }
            : {},
      },
    },
  };

  /** Answers the script's fetch of test-server.json. */
  const fetchStub = async () => ({
    ok: opts.devServer !== null && opts.devServer !== undefined,
    json: async () => (opts.devServer ? { server: opts.devServer } : {}),
  });

  const ctx = createContext({
    chrome,
    fetch: fetchStub,
    crypto: globalThis.crypto,
    console,
    setTimeout,
    clearTimeout,
    URL,
  });
  runInContext(backgroundSrc, ctx, { filename: "background.js" });
  if (!listener) throw new Error("background.js did not register onMessage");

  /** Delivers a message as Chrome does; resolves with the reply. */
  const send = (msg: unknown, sender: { id?: string; url?: string }) =>
    new Promise<unknown>((resolve) => {
      listener!(msg, { id: chrome.runtime.id, ...sender }, resolve);
    });

  return {
    send,
    chrome,
    get nativePort() {
      return nativePort;
    },
  };
}

describe("extension background: origin gate (P11-01/P11-03 headless)", () => {
  it("ping from the configured server origin answers ok+version", async () => {
    const { send } = loadBackground({ managedServer: SERVER });
    await expect(
      send({ type: "ping" }, { url: `${SERVER}/viewer/${UUID}` }),
    ).resolves.toEqual({ ok: true, version: "0.1.0" });
  });

  it("ping from another origin is ignored (no answer to the page)", async () => {
    const { send } = loadBackground({ managedServer: SERVER });
    await expect(
      send({ type: "ping" }, { url: `https://evil.test/viewer/${UUID}` }),
    ).resolves.toEqual({ ignored: true });
  });

  it("no configured server -> ignored for everyone", async () => {
    const { send } = loadBackground({});
    await expect(
      send({ type: "ping" }, { url: `${SERVER}/viewer/${UUID}` }),
    ).resolves.toEqual({ ignored: true });
  });

  it("a sender that is not this extension is ignored even on the right origin", async () => {
    const { send } = loadBackground({ managedServer: SERVER });
    await expect(
      send(
        { type: "ping" },
        { id: "other-ext", url: `${SERVER}/viewer/${UUID}` },
      ),
    ).resolves.toEqual({ ignored: true });
  });

  it("http (not https) configured server is refused - origin stays null", async () => {
    const { send } = loadBackground({ managedServer: "http://drm.local:8443" });
    await expect(
      send({ type: "ping" }, { url: `http://drm.local:8443/viewer/${UUID}` }),
    ).resolves.toEqual({ ignored: true });
  });

  it("dev test-server.json server is used when managed storage has none", async () => {
    const { send } = loadBackground({ devServer: SERVER });
    await expect(
      send({ type: "ping" }, { url: `${SERVER}/viewer/${UUID}` }),
    ).resolves.toEqual({ ok: true, version: "0.1.0" });
  });

  it("managed server wins over dev server", async () => {
    const { send } = loadBackground({
      managedServer: "https://prod.example",
      devServer: SERVER,
    });
    await expect(
      send({ type: "ping" }, { url: `${SERVER}/viewer/${UUID}` }),
    ).resolves.toEqual({ ignored: true });
    await expect(
      send({ type: "ping" }, { url: `https://prod.example/viewer/${UUID}` }),
    ).resolves.toEqual({ ok: true, version: "0.1.0" });
  });

  it("unknown message type errors; missing type errors", async () => {
    const { send } = loadBackground({ managedServer: SERVER });
    const sender = { url: `${SERVER}/viewer/${UUID}` };
    await expect(send({ type: "attest" }, sender)).resolves.toMatchObject({
      ok: false,
    });
    await expect(send({}, sender)).resolves.toMatchObject({ ok: false });
    await expect(send(null, sender)).resolves.toMatchObject({ ok: false });
  });
});

describe("extension background: open-viewer (P11-02 headless)", () => {
  it("valid UUID relays to the native host and answers ok", async () => {
    const bg = loadBackground({ managedServer: SERVER });
    await expect(
      bg.send(
        { type: "open-viewer", contentId: UUID },
        { url: `${SERVER}/viewer/${UUID}` },
      ),
    ).resolves.toEqual({ ok: true });
    expect(bg.nativePort?.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "open-viewer", contentId: UUID }),
    );
    expect(bg.nativePort?.disconnect).toHaveBeenCalled();
  });

  it("non-UUID contentId is refused before touching the native host", async () => {
    const bg = loadBackground({ managedServer: SERVER });
    for (const bad of ["../etc/passwd", "123", "", 42, null, undefined]) {
      const res = await bg.send(
        { type: "open-viewer", contentId: bad },
        { url: `${SERVER}/viewer/${UUID}` },
      );
      expect(res).toMatchObject({ ok: false });
      expect((res as { error: string }).error).toMatch(/UUID/);
    }
    expect(bg.nativePort).toBeUndefined();
  });

  it("agent refusal (ok:false) surfaces its error text", async () => {
    const { send } = loadBackground({
      managedServer: SERVER,
      nativeReply: (msg) => ({
        requestId: msg.requestId,
        ok: false,
        error: "device service isn't running",
      }),
    });
    await expect(
      send(
        { type: "open-viewer", contentId: UUID },
        { url: `${SERVER}/viewer/${UUID}` },
      ),
    ).resolves.toMatchObject({
      ok: false,
      error: "device service isn't running",
    });
  });

  it("agent disconnect error surfaces as an error reply", async () => {
    const { send } = loadBackground({
      managedServer: SERVER,
      nativeReply: () => null,
      nativeError: "Specified native messaging host not found",
    });
    const res = await send(
      { type: "open-viewer", contentId: UUID },
      { url: `${SERVER}/viewer/${UUID}` },
    );
    expect(res).toMatchObject({ ok: false });
    expect((res as { error: string }).error).toContain(
      "Specified native messaging host not found",
    );
  });
});

describe("extension content-bridge: page-message filters", () => {
  /**
   * Runs content-bridge.js with a stubbed page and `chrome`, and records what it relays and posts.
   * Called by: the "extension content-bridge: page-message filters" tests.
   */
  function loadBridge() {
    const listeners: ((e: {
      source: unknown;
      origin: string;
      data: unknown;
    }) => void)[] = [];
    const sent: unknown[] = [];
    const posted: { msg: unknown; origin: string }[] = [];
    let replyCallback: ((r: unknown) => void) | undefined;

    const fakeWindow = {
      addEventListener: (_t: string, fn: (e: never) => void) =>
        listeners.push(fn as never),
      postMessage: (msg: unknown, origin: string) =>
        posted.push({ msg, origin }),
    };
    const fakeLocation = { origin: SERVER };
    const chrome = {
      runtime: {
        sendMessage: (msg: unknown, cb: (r: unknown) => void) => {
          sent.push(msg);
          replyCallback = cb;
        },
        lastError: undefined as { message: string } | undefined,
      },
    };

    const ctx = createContext({
      window: fakeWindow,
      location: fakeLocation,
      chrome,
      console,
    });
    runInContext(bridgeSrc, ctx, { filename: "content-bridge.js" });
    /** Delivers a page message, by default one from the page itself. */
    const dispatch = (e: {
      source?: unknown;
      origin?: string;
      data?: unknown;
    }) =>
      listeners.forEach((fn) =>
        fn({ source: fakeWindow, origin: SERVER, ...e }),
      );
    return {
      dispatch,
      sent,
      posted,
      reply: (r: unknown) => replyCallback?.(r),
      window: fakeWindow,
    };
  }

  it("forwards ping/open-viewer from this page+origin only, answers the same id", () => {
    const b = loadBridge();
    b.dispatch({ data: { source: "rudrm-page", id: "1", type: "ping" } });
    expect(b.sent).toEqual([{ type: "ping", contentId: undefined }]);
    b.reply({ ok: true, version: "0.1.0" });
    expect(b.posted).toEqual([
      {
        msg: {
          source: "rudrm-extension",
          id: "1",
          ok: true,
          error: undefined,
          version: "0.1.0",
        },
        origin: SERVER,
      },
    ]);
  });

  it("passes a device-status question and the agent's answer through", () => {
    const b = loadBridge();
    b.dispatch({
      data: { source: "rudrm-page", id: "2", type: "device-status" },
    });
    expect(b.sent).toEqual([{ type: "device-status", contentId: undefined }]);
    b.reply({
      ok: true,
      deviceReady: false,
      deviceStatus: "Waiting for approval",
      deviceTpm: true,
    });
    expect((b.posted[0] as { msg: object }).msg).toMatchObject({
      id: "2",
      ok: true,
      deviceReady: false,
      deviceStatus: "Waiting for approval",
      deviceTpm: true,
    });
  });

  it("ignores other sources, other origins, other types, and malformed data", () => {
    const b = loadBridge();
    b.dispatch({
      source: {},
      data: { source: "rudrm-page", id: "1", type: "ping" },
    });
    b.dispatch({
      origin: "https://evil.test",
      data: { source: "rudrm-page", id: "1", type: "ping" },
    });
    b.dispatch({ data: { source: "rudrm-page", id: "1", type: "attest" } });
    b.dispatch({ data: { source: "other", id: "1", type: "ping" } });
    b.dispatch({ data: { source: "rudrm-page", type: "ping" } });
    b.dispatch({ data: null });
    b.dispatch({ data: undefined });
    expect(b.sent).toEqual([]);
    expect(b.posted).toEqual([]);
  });

  it("an ignored/error reply from the worker sends nothing to the page", () => {
    const b = loadBridge();
    b.dispatch({
      data: {
        source: "rudrm-page",
        id: "9",
        type: "open-viewer",
        contentId: UUID,
      },
    });
    expect(b.sent).toEqual([{ type: "open-viewer", contentId: UUID }]);
    b.reply({ ignored: true });
    expect(b.posted).toEqual([]);
    b.dispatch({ data: { source: "rudrm-page", id: "10", type: "ping" } });
    b.reply(null);
    expect(b.posted).toEqual([]);
  });
});
