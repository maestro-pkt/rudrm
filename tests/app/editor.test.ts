/** The document editor and its ribbon, with a real Tiptap editor. Layout is left to e2e/editor.spec.ts. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import DocumentEditor from "../../server/app/components/DocumentEditor.vue";
import EditorRibbon from "../../server/app/components/EditorRibbon.vue";

// Nuxt registers components by itself.
const quiet = {
  global: { components: { EditorRibbon }, config: { warnHandler: () => {} } },
};
let mounted: { unmount(): void }[] = [];
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
});

async function open(html: string, page: object | null = null) {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve() },
  });
  const wrapper = mount(DocumentEditor, {
    ...quiet,
    attachTo: document.body,
    props: {
      modelValue: html,
      page: page as never,
      labelledby: "l",
      "onUpdate:modelValue": (v: string) => wrapper.setProps({ modelValue: v }),
    },
  });
  mounted.push(wrapper);
  await flushPromises();
  const vm = wrapper.vm as any;
  await vi.waitFor(() => expect(vm.editor).toBeDefined());
  await flushPromises(); // the ribbon gets the editor on the next render
  const editor = vm.editor;
  const ribbon = wrapper.findComponent(EditorRibbon);
  return {
    wrapper,
    editor,
    ribbon: ribbon.vm as any,
    html: () => editor.getHTML() as string,
  };
}
/** Tiptap tells Vue about a change two animation frames later. */
const settle = async () => {
  await new Promise((r) => setTimeout(r, 50));
  await flushPromises();
};
const PAGE = {
  size: "a4",
  landscape: false,
  margin: "normal",
  header: "",
  footer: "",
};
const press = (editor: any, key: string) =>
  editor.view.someProp("handleKeyDown", (f: any) =>
    f(editor.view, new KeyboardEvent("keydown", { key })),
  );

describe("the editor", () => {
  it("reports what is written, and nothing for an empty document", async () => {
    const { editor, wrapper } = await open("<p>one</p>");
    editor.commands.setContent("<p>two</p>");
    editor.commands.selectAll();
    editor.commands.insertContent("three");
    await settle();
    expect((wrapper.props() as any).modelValue).toBe("<p>three</p>");
    editor.commands.clearContent(true);
    await settle();
    expect((wrapper.props() as any).modelValue).toBe("");
  });

  it("indents between 0 and 8, and sets the line spacing", async () => {
    const { editor, html } = await open("<p>a</p>");
    editor.commands.indentBy(-1);
    expect(html()).toBe("<p>a</p>");
    for (let i = 0; i < 12; i++) editor.commands.indentBy(1);
    expect(html()).toContain('data-indent="8"');
    editor.commands.setLineSpacing("1.5");
    expect(html()).toContain("line-height: 1.5");
  });

  it("goes from a character to their dialogue on Enter, and out from an empty line", async () => {
    const { editor, html } = await open('<p data-style="character">HAMLET</p>');
    editor.commands.focus("end");
    press(editor, "Enter");
    expect(html()).toContain('<p data-style="dialogue"></p>');
    editor.commands.setContent('<p data-style="lyric"></p>');
    editor.commands.focus("end");
    press(editor, "Enter");
    expect(html()).toBe("<p></p>");
  });

  it("splits blocks into columns, merges extra ones and goes back", async () => {
    const { editor, html } = await open("<p>a</p><p>b</p>");
    const columns = () => (html().match(/data-column=""/g) ?? []).length;
    editor.commands.selectAll();
    editor.commands.setColumns(1);
    expect(columns()).toBe(0);
    editor.commands.setColumns(3);
    expect(columns()).toBe(3);
    editor.commands.setTextSelection(3);
    editor.commands.setColumns(2);
    expect(columns()).toBe(2);
    editor.commands.setColumns(1);
    expect(columns()).toBe(0);
    expect(html()).toContain("<p>a</p><p>b</p>");
    // A page break can't go into a column.
    editor.commands.setContent('<div data-page-break=""></div>');
    editor.commands.selectAll();
    expect(editor.commands.setColumns(2)).toBe(false);
  });

  it("keeps a footnote's text, and inserts a page break", async () => {
    const { editor, html, ribbon } = await open("<p>a</p>");
    editor.commands.focus("end");
    ribbon.noteText = " see below ";
    ribbon.applyFootnote();
    expect(html()).toContain('data-footnote="see below"');
    editor.commands.setNodeSelection(2);
    ribbon.noteText = "changed";
    ribbon.applyFootnote();
    expect(html()).toContain('data-footnote="changed"');
    editor.commands.setNodeSelection(2);
    ribbon.noteText = "";
    ribbon.applyFootnote();
    expect(html()).not.toContain("data-footnote");
    editor.commands.focus("end");
    editor.commands.setPageBreak();
    expect(html()).toContain('<div data-page-break=""></div>');
  });

  it("lays the text out on pages only when the page has a size", async () => {
    const { wrapper, editor } = await open("<p>a</p>", PAGE);
    const frame = () => new Promise((r) => setTimeout(r, 40));
    await frame();
    expect(editor.view.dom.classList.contains("pg-flow")).toBe(true);
    await wrapper.setProps({ page: null });
    await frame();
    expect(editor.view.dom.classList.contains("pg-flow")).toBe(false);
  });

  it("puts in pictures: files that were dropped, and lines of music", async () => {
    const { wrapper, editor, html } = await open("<p></p>");
    const vm = wrapper.vm as any;
    await vm.addImages(editor, [
      new File(["x"], "a.png", { type: "image/png" }),
    ]);
    expect(html()).toContain("data:image/png;base64,eA==");
    editor.commands.focus("end");
    vm.addMusic([
      { src: "data:image/png;base64,AA==", sung: [[0, 1, "ELSA"]] },
      { src: "data:image/png;base64,AQ==", sung: [] },
    ]);
    expect(html()).toContain('alt="Line 2 of the music"');
    expect(html()).toContain('data-sung="[[0,1,&quot;ELSA&quot;]]"');
  });
});

describe("the ribbon", () => {
  it("applies each style and shows which one is on", async () => {
    const { editor, ribbon, html } = await open("<p>a</p>");
    for (const id of [
      "h1",
      "h6",
      "title",
      "subtitle",
      "quote",
      "intense",
      "scene",
      "lyric",
      "p",
    ]) {
      ribbon.setStyle(id);
      await settle();
      expect(ribbon.current, id).toBe(id);
    }
    editor.commands.toggleBulletList();
    ribbon.setStyle("scene");
    expect(html()).toContain('<p data-style="scene">a</p>');
    expect(html()).not.toContain("<ul");
  });

  it("sets the font and size, and takes them away", async () => {
    const { editor, ribbon, html } = await open("<p>abc</p>");
    editor.commands.selectAll();
    ribbon.setTextStyle("fontSize", "20px");
    expect(html()).toContain("font-size: 20px");
    ribbon.setTextStyle("fontSize", "");
    expect(html()).toBe("<p>abc</p>");
  });

  it("runs every button on a tab without breaking the document", async () => {
    const { editor, wrapper, html } = await open("<p>word</p>");
    const bar = wrapper.findComponent(EditorRibbon);
    const click = async (tab: string) => {
      await settle();
      await bar
        .findAll('[role="tab"]')
        .find((t) => t.text() === tab)!
        .trigger("click");
      for (const button of bar.findAll('[role="tabpanel"] button')) {
        editor.commands.focus("end");
        await button.trigger("mousedown");
        await button.trigger("click");
      }
    };
    await click("Home");
    await click("Insert");
    expect(html()).toContain("<table");
    expect(html()).toContain("data-page-break");
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);
    editor.commands.setContent("<table><tr><td><p>x</p></td></tr></table>");
    editor.commands.setTextSelection(4);
    await flushPromises();
    await click("Table");
    expect(html()).toBeDefined();
  });

  it("moves between tabs with the arrow keys, and widens and remembers", async () => {
    const { wrapper, ribbon } = await open("<p>a</p>");
    const tabs = wrapper.findComponent(EditorRibbon).findAll('[role="tab"]');
    await tabs[0]!.trigger("keydown", { key: "ArrowRight" });
    expect(ribbon.tab).toBe("Insert");
    await tabs[1]!.trigger("keydown", { key: "ArrowLeft" });
    await tabs[0]!.trigger("keydown", { key: "ArrowLeft" });
    expect(ribbon.tab).toBe("Layout");
    ribbon.toggleWide();
    expect(localStorage.getItem("rudrm-ribbon-wide")).toBe("1");
    ribbon.toggleWide();
    expect(ribbon.wide).toBe(false);
  });

  it("sets the page size and line numbering", async () => {
    const { wrapper, ribbon } = await open("<p>a</p>");
    const page = () => (wrapper.props() as any).page;
    await wrapper.setProps({
      "onUpdate:page": (v: unknown) => wrapper.setProps({ page: v as never }),
    } as never);
    ribbon.setPageSize("a4");
    await flushPromises();
    expect(page()).toMatchObject({ size: "a4", margin: "normal" });
    ribbon.setLines("page");
    await flushPromises();
    expect(page().lines).toEqual({
      start: 1,
      countBy: 1,
      distance: 0,
      restart: "page",
    });
    ribbon.setLine("start", "20000", 1, 9999);
    ribbon.setLine("countBy", "", 1, 100);
    ribbon.setLine("distance", "1.25", 0, 2);
    expect(page().lines).toMatchObject({
      start: 9999,
      countBy: 1,
      distance: 1.25,
    });
    ribbon.setLines("");
    ribbon.setPageSize("");
    await flushPromises();
    expect(page()).toBeNull();
  });

  // 577262d: a redraw between typing and leaving the field used to put the old number back.
  it("keeps a line number that is typed while the ribbon redraws", async () => {
    const { wrapper, editor, ribbon } = await open("<p>a</p>", {
      ...PAGE,
      lines: { start: 1, countBy: 1, distance: 0, restart: "page" },
    });
    const bar = wrapper.findComponent(EditorRibbon);
    await bar
      .findAll('[role="tab"]')
      .find((t) => t.text() === "Layout")!
      .trigger("click");
    const field = bar.find<HTMLInputElement>('.number input[type="number"]');
    const type = async (value: string) => {
      field.element.value = value;
      await field.trigger("input");
    };
    await type("5");
    editor.commands.selectAll(); // redraws the ribbon; no change event has fired
    await settle();
    expect((ribbon.page as any).lines.start).toBe(5);
    expect(field.element.value).toBe("5");
    await type("");
    await type("0");
    expect((ribbon.page as any).lines.start).toBe(5);
  });

  it("hands chosen files to the editor, and closes the style list from outside", async () => {
    const { ribbon, wrapper } = await open("<p>a</p>");
    const bar = wrapper.findComponent(EditorRibbon);
    const file = new File(["x"], "a.png");
    const input = { files: [file], value: "v" };
    ribbon.onPicked({ target: input });
    ribbon.onScore({ target: { files: [file], value: "v" } });
    expect(bar.emitted("images")).toEqual([[[file]]]);
    expect(bar.emitted("score")).toEqual([[file]]);
    expect(input.value).toBe("");
    ribbon.stylesOpen = true;
    await flushPromises();
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
    expect(ribbon.stylesOpen).toBe(false);
  });
});
