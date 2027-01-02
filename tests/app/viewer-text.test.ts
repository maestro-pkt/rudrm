/** What the viewer adds to decrypted text: the visible watermark, footnotes, and a script's contents
 *  and "My part". Also the shared event stream. */
import { describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import {
  sideText,
  watermarkStyle,
} from "../../server/app/utils/text-watermark";
import { footnoteList } from "../../server/app/utils/footnotes";
import {
  scriptTools,
  type ScriptBlock,
} from "../../server/app/utils/script-tools";
import { parseSung, sungLines } from "../../server/shared/sung";
import {
  connectDrmEvents,
  draftListeners,
  useDraftInvites,
  useDrmEvents,
  usePendingDevices,
  usePendingRequests,
  useUnopened,
} from "../../server/app/composables/useDrmEvents";
import { app, fakeServer } from "./setup";

describe("the visible watermark", () => {
  it("writes the number and this opening's code around the text", () => {
    expect(sideText({ userNumber: "1234567", viewCode: "654321" })).toContain(
      "1234567-654321  ·  1234567",
    );
    expect(sideText({ userNumber: "1234567", viewCode: "" })).not.toContain(
      "-",
    );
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
    expect(
      [...box.querySelectorAll("p")].map((p) => [
        p.dataset.number,
        p.textContent,
      ]),
    ).toEqual([
      ["3", "<b>one</b>"],
      ["4", "two"],
    ]);
    expect(box.querySelector("b")).toBeNull();
  });
});

describe("a script's contents and My part", () => {
  const block = (style: string, text: string): ScriptBlock => ({
    el: document.createElement("p"),
    text,
    style,
  });
  const script = () => [
    block("scene", "Scene 1"),
    block("character", "ANNA"),
    block("dialogue", "Hello"),
    block("character", "ELSA and ANNA (cont'd):"),
    block("dialogue", "Together"),
    block("direction", "They sit"),
    block("character", "OLAF"),
    block("dialogue", "Snow"),
  ];
  const open = (blocks: ScriptBlock[], chosen: string[] = []) => {
    const root = document.createElement("div").attachShadow({ mode: "open" });
    const picked: string[][] = [];
    scriptTools(
      root,
      blocks,
      (s) => s.toUpperCase(),
      chosen,
      (p) => picked.push(p),
    );
    return {
      root,
      picked,
      button: (name: string) =>
        [...root.querySelectorAll("button")].find(
          (b) => b.textContent === name,
        )!,
    };
  };

  it("shows nothing for a document with no headings and no characters", () => {
    expect(open([block("p", "Just text")]).root.childElementCount).toBe(0);
  });

  it("marks a part's lines and the cue before them, and clears them again", () => {
    const blocks = script();
    const { button, picked } = open(blocks);
    button("ELSA").click();
    expect(blocks.map((b) => b.el.className)).toEqual([
      "",
      "",
      "cue",
      "mine",
      "mine",
      "",
      "",
      "",
    ]); // not the direction
    expect(button("ELSA").getAttribute("aria-pressed")).toBe("true");
    button("ELSA").click();
    expect(blocks.some((b) => b.el.className)).toBe(false);
    expect(picked).toEqual([["ELSA"], []]);
  });

  it("keeps the part chosen before, names every speaker and scrolls to a heading", () => {
    const blocks = script();
    const scrolled = vi.fn();
    blocks[0]!.el.scrollIntoView = scrolled;
    const { root, button } = open(blocks, ["OLAF"]);
    expect(blocks[7]!.el.className).toBe("mine");
    expect(
      [...root.querySelectorAll(".part button")].map((b) => b.textContent),
    ).toEqual(["ANNA", "ELSA", "OLAF"]);
    button("SCENE 1").click();
    expect(scrolled).toHaveBeenCalled();
  });

  it("marks several parts at once, each in its own colour", () => {
    const blocks = script();
    const { button, picked } = open(blocks);
    button("ELSA").click();
    button("OLAF").click();
    expect(picked).toEqual([["ELSA"], ["ELSA", "OLAF"]]);
    expect(button("ELSA").getAttribute("aria-pressed")).toBe("true");
    expect(button("OLAF").getAttribute("aria-pressed")).toBe("true");
    expect(button("ANNA").getAttribute("aria-pressed")).toBe("false");
    // Elsa's lines, Olaf's line; Anna's first line is the cue before Elsa's second speech
    expect(blocks.map((b) => b.el.className)).toEqual([
      "",
      "",
      "cue",
      "mine",
      "mine",
      "",
      "mine",
      "mine",
    ]);
    const elsaBg = blocks[4]!.el.style.getPropertyValue("--part-bg");
    const olafBg = blocks[7]!.el.style.getPropertyValue("--part-bg");
    expect(elsaBg).toBeTruthy();
    expect(olafBg).toBeTruthy();
    expect(olafBg).not.toBe(elsaBg);
    expect(button("ELSA").style.backgroundColor).not.toBe(
      button("OLAF").style.backgroundColor,
    );
    // Dropping one part leaves the other marked, in the first colour again
    button("OLAF").click();
    expect(picked.at(-1)).toEqual(["ELSA"]);
    expect(blocks[7]!.el.className).toBe("");
    expect(blocks[7]!.el.style.getPropertyValue("--part-bg")).toBe("");
  });

  it("marks a singing part: lyrics under a song heading that names the singer, and the music between them", () => {
    const blocks = [
      block("song", "Song: ELSA"),
      block("lyric", "Elsa sings"),
      block("pic", ""),
      block("lyric", "still Elsa"),
      block("character", "ANNA"),
      block("dialogue", "Anna speaks"),
      block("character", "OLAF"),
      block("lyric", "Olaf sings"),
    ];
    const { button } = open(blocks);
    button("ELSA").click();
    // the heading itself, Anna's speech and Olaf's lyric stay unmarked; the music picture counts as Elsa's
    expect(blocks.map((b) => b.el.className)).toEqual([
      "",
      "mine",
      "mine",
      "mine",
      "",
      "",
      "",
      "",
    ]);
    expect(blocks[2]!.el.style.getPropertyValue("--part-solid")).toBeTruthy();
    button("ANNA").click();
    expect(blocks[5]!.el.className).toBe("mine");
    expect(blocks[5]!.el.style.getPropertyValue("--part-bg")).not.toBe(
      blocks[1]!.el.style.getPropertyValue("--part-bg"),
    );
    expect(blocks[7]!.el.className).toBe(""); // Olaf was not picked
  });

  it("marks lyrics after a character line across a music picture, as a speech", () => {
    const blocks = [
      block("character", "ELSA"),
      block("pic", ""),
      block("lyric", "sung"),
      block("character", "ANNA"),
      block("dialogue", "spoken"),
    ];
    const { button } = open(blocks);
    button("ELSA").click();
    expect(blocks.map((b) => b.el.className)).toEqual([
      "mine",
      "mine",
      "mine",
      "",
      "",
    ]);
  });
});

describe("the event stream", () => {
  class FakeSource {
    static last: FakeSource;
    static opened = 0;
    handlers = new Map<string, (e: any) => void>();
    constructor() {
      FakeSource.last = this;
      FakeSource.opened++;
    }
    addEventListener(type: string, f: (e: any) => void) {
      this.handlers.set(type, f);
    }
    send(type: string, data: object = {}) {
      this.handlers.get(type)!({ data: JSON.stringify(data) });
    }
  }

  it("is opened once, and keeps the badges and pages up to date", async () => {
    vi.stubGlobal("EventSource", FakeSource);
    fakeServer({
      "GET /api/content/unopened-count": { count: 2 },
      "GET /api/drafts/unopened-count": { count: 3 },
      "GET /api/extension-requests/pending-count": { pending: 4 },
      "GET /api/admin/device-enrollments/pending-count": { pending: 1 },
    });
    const toast = {
      add: (t: (typeof app.toasts)[number]) => app.toasts.push(t),
    } as any;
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
    expect([
      useUnopened().value,
      useDraftInvites().value,
      usePendingRequests().value,
      usePendingDevices().value,
    ]).toEqual([2, 3, 4, 1]);
    expect(useDrmEvents().value).toEqual({
      requests: 1,
      decided: 1,
      printRequests: 3,
      inbox: 1,
      opened: 0,
      devices: 1,
    });
    expect(app.toasts.map((t) => t.summary)).toEqual([
      "You were invited to co-write",
      "New item shared with you",
      "Print without visible watermark approved",
      "Print declined",
    ]);
  });
});

describe("singing in pictures of music", () => {
  const block = (
    style: string,
    text: string,
    extra: Partial<ScriptBlock> = {},
  ): ScriptBlock => ({
    el: document.createElement("div"),
    text,
    style,
    ...extra,
  });

  it("shades the stretches a picked part sings, and counts ALL for everyone", () => {
    const blocks = [
      block("song", "Song: Everyone Knows"),
      block("pic", "", {
        sung: [
          [0, 0.5, "MABEL"],
          [0.5, 1, "PEABODY"],
        ],
      }),
      block("pic", "", { sung: [[0, 1, "ALL"]] }),
      block("character", "ALL"),
      block("lyric", "La"),
    ];
    const root = document.createElement("div").attachShadow({ mode: "open" });
    scriptTools(
      root,
      blocks,
      (s) => s,
      [],
      () => {},
    );
    const button = (name: string) =>
      [...root.querySelectorAll("button")].find((b) => b.textContent === name)!;
    const washes = (i: number) =>
      [...blocks[i]!.el.querySelectorAll<HTMLElement>(".sung")].map(
        (w) => `${w.style.left} ${w.style.width}`,
      );
    button("PEABODY").click();
    expect([washes(1), washes(2)]).toEqual([["50% 50%"], ["0% 100%"]]);
    expect(blocks[4]!.el.className).toBe("mine");
    expect(blocks[1]!.el.className).toBe(""); // shaded where they sing, not as a whole
    button("PEABODY").click();
    expect([washes(1), washes(2), blocks[4]!.el.className]).toEqual([
      [],
      [],
      "",
    ]);
  });
});

describe("reading singers from a score", () => {
  const bar = (x: number, label = "") =>
    `<g class="measure"><path d="M${x} 10 L${x + 100} 10"/>${label ? `<g class="dir"><text><tspan>${label}</tspan></text></g>` : ""}</g>`;
  const line = (...bars: string[]) =>
    `<svg><svg class="definition-scale" viewBox="0 0 400 100"><g class="page-margin" transform="translate(40, 0)">${bars.join("")}</g></svg></svg>`;

  it("gives each bar to the last singer named, into the next line", () => {
    expect(
      sungLines([
        line(bar(0, "MABEL:"), bar(100), bar(200, "GRANDMA EDNA:")),
        line(bar(0)),
      ]),
    ).toEqual([
      [
        [0.1, 0.6, "MABEL"],
        [0.6, 0.85, "GRANDMA EDNA"],
      ],
      [[0.1, 0.35, "GRANDMA EDNA"]],
    ]);
    expect(sungLines([line(bar(0, "dolce"))])).toEqual([[]]);
  });

  it("drops a malformed data-sung", () => {
    expect(
      parseSung('[[0,0.5,"ELSA"],[0.5,2,"ANNA"],[1,0,"X"],[0,1,5]]'),
    ).toEqual([[0, 0.5, "ELSA"]]);
    expect(parseSung("nonsense")).toEqual([]);
  });
});
