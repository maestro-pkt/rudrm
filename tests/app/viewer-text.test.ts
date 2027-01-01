/** What the viewer adds to decrypted text: the visible watermark, footnotes, and a script's contents
 *  and "My part". Also the shared event stream. */
import { describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { sideText, watermarkStyle } from "../../server/app/utils/text-watermark";
import { footnoteList } from "../../server/app/utils/footnotes";
import { scriptTools, type ScriptBlock } from "../../server/app/utils/script-tools";
import { connectDrmEvents, draftListeners, useDraftInvites, useDrmEvents, usePendingDevices, usePendingRequests, useUnopened } from "../../server/app/composables/useDrmEvents";
import { app, fakeServer } from "./setup";

describe("the visible watermark", () => {
  it("writes the number and this opening's code around the text", () => {
    expect(sideText({ userNumber: "1234567", viewCode: "654321" })).toContain("1234567-654321  ·  1234567");
    expect(sideText({ userNumber: "1234567", viewCode: "" })).not.toContain("-");
  });

  it("draws the number and the code in Morse, in both themes", () => {
    const css = watermarkStyle({ userNumber: "1234567", viewCode: "654321" });
    const other = watermarkStyle({ userNumber: "7654321", viewCode: "654321" });
    expect(css).toContain("data:image/svg+xml");
    expect(css).toContain("html.rudrm-dark");
    expect(css).not.toBe(other);
  });
});

describe("footnotes", () => {
  it("lists the notes as text, numbered for CSS to draw", () => {
    const box = footnoteList(["<b>one</b>", "two"], 3);
    expect([...box.querySelectorAll("p")].map((p) => [p.dataset.number, p.textContent])).toEqual([["3", "<b>one</b>"], ["4", "two"]]);
    expect(box.querySelector("b")).toBeNull();
  });
});

describe("a script's contents and My part", () => {
  const block = (style: string, text: string): ScriptBlock => ({ el: document.createElement("p"), text, style });
  const script = () => [
    block("scene", "Scene 1"),
    block("character", "ANNA"), block("dialogue", "Hello"),
    block("character", "ELSA and ANNA (cont'd):"), block("dialogue", "Together"),
    block("direction", "They sit"),
    block("character", "OLAF"), block("dialogue", "Snow"),
  ];
  const open = (blocks: ScriptBlock[], chosen: string | null = null) => {
    const root = document.createElement("div").attachShadow({ mode: "open" });
    const picked: (string | null)[] = [];
    scriptTools(root, blocks, (s) => s.toUpperCase(), chosen, (p) => picked.push(p));
    return { root, picked, button: (name: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === name)! };
  };

  it("shows nothing for a document with no headings and no characters", () => {
    expect(open([block("p", "Just text")]).root.childElementCount).toBe(0);
  });

  it("marks a part's lines and the cue before them, and clears them again", () => {
    const blocks = script();
    const { button, picked } = open(blocks);
    button("ELSA").click();
    expect(blocks.map((b) => b.el.className)).toEqual(["", "", "cue", "mine", "mine", "", "", ""]); // not the direction
    expect(button("ELSA").getAttribute("aria-pressed")).toBe("true");
    button("ELSA").click();
    expect(blocks.some((b) => b.el.className)).toBe(false);
    expect(picked).toEqual(["ELSA", null]);
  });

  it("keeps the part chosen before, names every speaker and scrolls to a heading", () => {
    const blocks = script();
    const scrolled = vi.fn();
    blocks[0]!.el.scrollIntoView = scrolled;
    const { root, button } = open(blocks, "OLAF");
    expect(blocks[7]!.el.className).toBe("mine");
    expect([...root.querySelectorAll(".part button")].map((b) => b.textContent)).toEqual(["ANNA", "ELSA", "OLAF"]);
    button("SCENE 1").click();
    expect(scrolled).toHaveBeenCalled();
  });
});

describe("the event stream", () => {
  class FakeSource {
    static last: FakeSource;
    static opened = 0;
    handlers = new Map<string, (e: any) => void>();
    constructor() { FakeSource.last = this; FakeSource.opened++; }
    addEventListener(type: string, f: (e: any) => void) { this.handlers.set(type, f); }
    send(type: string, data: object = {}) { this.handlers.get(type)!({ data: JSON.stringify(data) }); }
  }

  it("is opened once, and keeps the badges and pages up to date", async () => {
    vi.stubGlobal("EventSource", FakeSource);
    fakeServer({
      "GET /api/content/unopened-count": { count: 2 },
      "GET /api/drafts/unopened-count": { count: 3 },
      "GET /api/extension-requests/pending-count": { pending: 4 },
      "GET /api/admin/device-enrollments/pending-count": { pending: 1 },
    });
    const toast = { add: (t: (typeof app.toasts)[number]) => app.toasts.push(t) } as any;
    connectDrmEvents(toast);
    connectDrmEvents(toast);
    expect(FakeSource.opened).toBe(1);
    const stream = FakeSource.last;
    const heard: unknown[] = [];
    draftListeners.add((e) => heard.push(e));
    stream.send("ready");
    stream.send("device-queue");
    stream.send("draft", { draftId: "d", gone: true });
    stream.send("draft-invite");
    stream.send("new-content");
    stream.send("extension-request");
    stream.send("extension-decided");
    stream.send("print-request");
    stream.send("print-decided", { status: "approved", clean: true });
    stream.send("print-decided", { status: "declined", clean: false });
    await flushPromises();
    draftListeners.clear();
    expect(heard).toEqual(["reconnected", { draftId: "d", gone: true }]);
    expect([useUnopened().value, useDraftInvites().value, usePendingRequests().value, usePendingDevices().value]).toEqual([2, 3, 4, 1]);
    expect(useDrmEvents().value).toEqual({ requests: 1, decided: 1, printRequests: 3, inbox: 1, opened: 0, devices: 1 });
    expect(app.toasts.map((t) => t.summary)).toEqual([
      "You were invited to co-write", "New item shared with you", "Print without visible watermark approved", "Print declined",
    ]);
  });
});
