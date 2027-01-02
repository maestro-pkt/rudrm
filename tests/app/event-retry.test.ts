/**
 * @module tests/app/event-retry.test
 * The tab's one /api/events stream (composables/useDrmEvents): shared, and tried again when the
 * server refuses it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { onDrmEvent } from "../../server/app/composables/useDrmEvents";

class FakeSource {
  static all: FakeSource[] = [];
  readyState = 0;
  closed = false;
  handlers = new Map<string, (e: any) => void>();
  constructor() {
    FakeSource.all.push(this);
  }
  addEventListener(type: string, f: (e: any) => void) {
    this.handlers.set(type, f);
  }
  close() {
    this.closed = true;
  }
  /** As a browser does: readyState 2 after a refusal, 0 while it reconnects by itself. */
  fail(readyState: number) {
    this.readyState = readyState;
    this.handlers.get("error")!({});
  }
}

const last = () => FakeSource.all.at(-1)!;

afterEach(() => {
  vi.useRealTimers();
  FakeSource.all = [];
});

describe("the event stream", () => {
  it("retries a refused stream after 1, 2, 4, 8, 16 and then every 30 seconds", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const heard: unknown[] = [];
    const stop = onDrmEvent("revoke", (e) => heard.push(e));
    for (const seconds of [1, 2, 4, 8, 16, 30, 30]) {
      const count = FakeSource.all.length;
      last().fail(2);
      vi.advanceTimersByTime(seconds * 1000 - 1);
      expect(FakeSource.all).toHaveLength(count);
      vi.advanceTimersByTime(1);
      expect(FakeSource.all).toHaveLength(count + 1);
    }
    // What was listened for is listened for on the new stream.
    last().handlers.get("revoke")!({ data: "{}" });
    expect(heard).toHaveLength(1);
    // Once it opens, the next refusal starts from 1 second again.
    last().handlers.get("open")!({});
    const count = FakeSource.all.length;
    last().fail(2);
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(count + 1);
    stop();
    expect(last().closed).toBe(true);
  });

  it("is shared, left to the browser on a dropped connection, and closed by the last to stop", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const first = onDrmEvent("revoke", () => {});
    const second = onDrmEvent("print-decided", () => {});
    expect(FakeSource.all).toHaveLength(1);
    last().fail(0);
    vi.advanceTimersByTime(60_000);
    expect(FakeSource.all).toHaveLength(1);
    first();
    expect(last().closed).toBe(false);
    second();
    expect(last().closed).toBe(true);
    // Nothing is retried for a tab that stopped listening.
    const again = onDrmEvent("revoke", () => {});
    last().fail(2);
    again();
    vi.advanceTimersByTime(60_000);
    expect(FakeSource.all).toHaveLength(2);
  });
});
