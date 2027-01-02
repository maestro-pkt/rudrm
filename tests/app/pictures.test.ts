/** Diagrams and music scores, turned into pictures in the browser before an item is protected. */
import { deflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { diagramsToPictures } from "../../server/app/utils/mermaid-picture";
import { readScore, scoreEngraver } from "../../server/app/utils/score";
import ScoreDialog from "../../server/app/components/ScoreDialog.vue";

/** happy-dom draws nothing: an image that decodes at once, and a canvas that records its size. */
function drawing() {
  const sizes: [number, number][] = [];
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      width = 100;
      height = 40;
      async decode() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect() {},
    drawImage() {},
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(
    function (this: HTMLCanvasElement) {
      sizes.push([this.width, this.height]);
      return "data:image/png;base64,AA==";
    },
  );
  return sizes;
}

describe("diagrams", () => {
  const block = (source: string) =>
    `<pre><code class="language-mermaid">${source}</code></pre>`;

  it("replaces each mermaid block with a picture, leaving other code alone", async () => {
    drawing();
    const plain = "<p>a</p><pre><code>x = 1</code></pre>";
    expect(await diagramsToPictures(plain)).toBe(plain);
    const out = await diagramsToPictures(
      `<p>a</p>${block("flowchart LR\n A--&gt;B")}`,
    );
    expect(out).toContain('<img src="data:image/png;base64,AA==">');
    expect(out).not.toContain("flowchart");
  });

  it("names the diagram that can't be drawn, and refuses undecided suggestions", async () => {
    drawing();
    await expect(
      diagramsToPictures(
        block("flowchart LR\n A--&gt;B") + block("not a diagram"),
      ),
    ).rejects.toThrow(/^diagram 2 can't be drawn/);
    await expect(
      diagramsToPictures(
        block('flowchart LR\n <span data-tracked="x">A</span>'),
      ),
    ).rejects.toThrow(/suggested change/);
    await expect(
      diagramsToPictures(
        `<div data-change-id="1">${block("flowchart LR\n A")}</div>`,
      ),
    ).rejects.toThrow(/suggested change/);
  });
});

const XML = `<score-partwise><part-list><score-part id="P1"><part-name>Flute</part-name></score-part><score-part id="P2"/></part-list>
<part id="P1"><measure/><measure/><measure/></part><part id="P2"><measure/><measure/><measure/></part></score-partwise>`;
const file = (data: string | Uint8Array, name = "a.musicxml") =>
  new File([data as BlobPart], name);

/** A .mxl: a zip with the container that names the score. */
function mxl(files: Record<string, string>, method: 0 | 8): Uint8Array {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = method ? deflateRawSync(Buffer.from(text)) : Buffer.from(text);
    const head = Buffer.alloc(30),
      entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(method, 8);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(name.length, 26);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    local.push(head, Buffer.from(name), data);
    central.push(entry, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, ...central, end]));
}
const CONTAINER = `<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>`;

describe("reading a score", () => {
  it("finds the parts and bars of MusicXML, MEI and UTF-16", async () => {
    expect(await readScore(file(XML))).toMatchObject({
      bars: 3,
      parts: [
        { id: "P1", name: "Flute" },
        { id: "P2", name: "Part 2" },
      ],
    });
    expect(
      await readScore(file("<mei><measure/><measure/></mei>")),
    ).toMatchObject({ bars: 2, parts: [] });
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(XML, "utf16le"),
    ]);
    expect((await readScore(file(utf16))).bars).toBe(3);
  });

  it.each([0, 8] as const)(
    "opens a compressed score (zip method %i)",
    async (method) => {
      expect(
        (
          await readScore(
            file(
              mxl(
                { "META-INF/container.xml": CONTAINER, "score.xml": XML },
                method,
              ),
              "a.mxl",
            ),
          )
        ).bars,
      ).toBe(3);
    },
  );

  it.each([
    ["something else", "<html/>", /isn't a MusicXML/],
    ["no bars", "<score-partwise/>", /no bars/],
    [
      "a zip without its end",
      new Uint8Array([0x50, 0x4b, ...Array(30).fill(0)]),
      /damaged/,
    ],
    [
      "a zip without a score",
      mxl({ "META-INF/container.xml": CONTAINER }, 0),
      /no score/,
    ],
  ])("refuses %s", async (_what, data, message) => {
    await expect(readScore(file(data))).rejects.toThrow(message);
  });

  it("refuses a file over 20 MB, packed or not", async () => {
    await expect(
      readScore(file(new Uint8Array(20 * 1024 * 1024 + 1))),
    ).rejects.toThrow(/too large/);
    const bomb = mxl(
      {
        "META-INF/container.xml": CONTAINER,
        "score.xml": " ".repeat(21 * 1024 * 1024),
      },
      8,
    );
    await expect(readScore(file(bomb, "b.mxl"))).rejects.toThrow(/too large/);
  });
});

/** A worker that answers each job with `reply`. */
function engraving(
  reply: (job: { id: number; xml: string; range?: string }) => object | null,
) {
  const jobs: { id: number; xml: string; range?: string }[] = [];
  const workers: any[] = [];
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: any;
      onerror: any;
      terminate = vi.fn();
      constructor() {
        workers.push(this);
      }
      postMessage(job: (typeof jobs)[number]) {
        jobs.push(job);
        const answer = reply(job);
        queueMicrotask(() =>
          answer
            ? this.onmessage({ data: { id: job.id, ...answer } })
            : this.onerror(),
        );
      }
    },
  );
  return { jobs, workers };
}

describe("the engraver", () => {
  it("sends only the chosen parts and bars, and returns a picture per line", async () => {
    const sizes = drawing();
    const { jobs, workers } = engraving(() => ({ svgs: ["<svg/>", "<svg/>"] }));
    const score = await readScore(file(XML));
    const engraver = scoreEngraver();
    expect(
      await engraver.pictures(score, { from: 1, to: 3, parts: ["P1", "P2"] }),
    ).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ xml: score.xml, range: undefined });
    await engraver.pictures(score, { from: 2, to: 3, parts: ["P2"] });
    expect(jobs[1]!.range).toBe("2-3");
    expect(jobs[1]!.xml).not.toContain('id="P1"');
    expect(sizes[0]).toEqual([200, 80]);
    engraver.close();
    expect(workers[0].terminate).toHaveBeenCalled();
  });

  it("passes on the worker's failure, or says that it didn't start", async () => {
    drawing();
    const score = await readScore(file(XML));
    const choice = { from: 1, to: 3, parts: ["P1", "P2"] };
    engraving(() => ({ error: "no such note" }));
    await expect(scoreEngraver().pictures(score, choice)).rejects.toThrow(
      "no such note",
    );
    engraving(() => null);
    await expect(scoreEngraver().pictures(score, choice)).rejects.toThrow(
      "didn't start",
    );
  });
});

describe("the score dialog", () => {
  const open = () =>
    mount(ScoreDialog, {
      props: { file: null },
      shallow: true,
      global: { config: { warnHandler: () => {} } },
    });
  const settled = async () => {
    await new Promise((r) => setTimeout(r, 350));
    await flushPromises();
  };

  it("draws the chosen bars, inserts them and closes", async () => {
    drawing();
    engraving(() => ({ svgs: ["<svg/>"] }));
    const wrapper = open();
    const vm = wrapper.vm as any;
    await wrapper.setProps({ file: file(XML) });
    await vi.waitFor(() => expect(vm.pictures).toHaveLength(1), {
      timeout: 2000,
    });
    expect([vm.from, vm.to, vm.parts]).toEqual([1, 3, ["P1", "P2"]]);
    vm.from = 4;
    await settled();
    expect(vm.error).toContain("Choose at least one part");
    expect(vm.pictures).toEqual([]);
    vm.from = 2;
    await vi.waitFor(() => expect(vm.pictures).toHaveLength(1), {
      timeout: 2000,
    });
    vm.insert();
    expect(wrapper.emitted("insert")).toEqual([
      [[{ src: "data:image/png;base64,AA==", sung: [] }]],
    ]);
    expect(wrapper.emitted("update:file")!.at(-1)).toEqual([null]);
    expect(vm.score).toBeNull();
  });

  it("says why a file or a drawing fails", async () => {
    drawing();
    engraving(() => ({ error: "no such note" }));
    const wrapper = open();
    const vm = wrapper.vm as any;
    await wrapper.setProps({ file: file("<html/>") });
    await vi.waitFor(() => expect(vm.error).toContain("isn't a MusicXML"));
    expect(vm.busy).toBe(false);
    await wrapper.setProps({ file: file(XML) });
    await vi.waitFor(() => expect(vm.error).toBe("no such note"), {
      timeout: 2000,
    });
    vm.close();
  });
});

describe("the engraver's worker", () => {
  it("engraves the bars asked for with Verovio, and reports a file it can't read", async () => {
    const sent: any[] = [];
    const post = vi
      .spyOn(self, "postMessage")
      .mockImplementation((m: unknown) => void sent.push(m));
    await import("../../server/app/workers/score-worker");
    const note =
      "<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>";
    const xml = `<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>A</part-name></score-part></part-list>
      <part id="P1"><measure number="1"><attributes><divisions>1</divisions><clef><sign>G</sign><line>2</line></clef></attributes>${note}</measure>
      <measure number="2">${note}</measure></part></score-partwise>`;
    await (self.onmessage as any)({ data: { id: 7, xml, range: "2-2" } });
    expect(sent[0]).toMatchObject({ id: 7 });
    expect(sent[0].svgs[0]).toContain("<svg");
    await (self.onmessage as any)({ data: { id: 8, xml: "nonsense" } });
    expect(sent[1]).toMatchObject({ id: 8, error: expect.stringMatching(/./) });
    post.mockRestore();
  }, 60_000);
});
