/**
 * @module tests/e2e/editor.spec
 * The document editor on /content/new in a real Chrome/Edge (site/verify/test-plan.md
 * P8-21): what is typed and formatted there is what gets protected and viewed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { FIXTURES, fixture, http } from "../lib/drm.mjs";
import { api, expect, test } from "./fixtures";

/** Goes through the other steps and creates the item. Returns its id. */
async function protect(page: Page): Promise<string> {
  for (const next of ["Next: rules", "Next: people", "Next: check"])
    await page.getByRole("button", { name: next }).click();
  // Nobody is addressed here, which the page asks about.
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const made = page.waitForResponse(
    (r) => r.url().endsWith("/api/content") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Encrypt and create" }).click();
  return (await (await made).json()).id;
}

/** Presses a ribbon button, going to its tab first. */
async function ribbon(
  on: import("@playwright/test").Locator | import("@playwright/test").Page,
  name: string,
) {
  const tab = [
    "Add a table",
    "Add an image",
    "Diagram",
    "Link",
    "Footnote",
    "Page break",
  ].includes(name)
    ? "Insert"
    : "Home";
  await on.getByRole("tab", { name: tab, exact: true }).click();
  await on.getByRole("button", { name, exact: true }).click();
}

test("P21-01 formatting, lists, code and a picture survive Protect", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor(); // the page has hydrated: typing before that is lost
  await alice.getByLabel("Title").fill(`Editor check ${Date.now()}`);
  const bar = alice.getByRole("toolbar", { name: "Formatting" });
  const press = (name: string) => ribbon(bar, name);
  const line = async (text: string) => {
    await alice.keyboard.type(text);
    await alice.keyboard.press("Enter");
  };

  await editor.click();
  await bar.getByRole("button", { name: "Heading 2", exact: true }).click();
  await expect(editor).toBeFocused();
  await line("A heading");
  await press("Bold");
  await alice.keyboard.type("bold");
  await press("Bold");
  await line(" then plain");
  await press("Bulleted list");
  await line("first point");
  await line("second point");
  await alice.keyboard.press("Enter"); // an empty item ends the list
  await press("Code block");
  await alice.keyboard.type("let a = 1;");
  await alice.keyboard.press("ArrowDown"); // out of the code block
  await alice
    .getByLabel("Formatting")
    .locator('input[type="file"][accept^="image"]')
    .setInputFiles(join(FIXTURES, "test-image.png"));
  await expect(editor.locator("img")).toHaveCount(1);
  await alice.getByText("Now: 5 paragraphs and 1 image.").waitFor();
  expect(
    await bar.locator("button:not([title])").count(),
    "buttons without a tooltip",
  ).toBe(0);

  await expect(editor.locator("h2")).toHaveText("A heading");
  await expect(editor.locator("pre code")).toHaveText("let a = 1;");
  const id = await protect(alice);

  const meta = await api(alice, `/api/content/${id}`);
  expect(
    meta.data.segments.filter((s: { kind: string }) => s.kind === "rich_text"),
  ).toHaveLength(5);
  // The viewer draws into closed shadow roots, and its text is scrambled: check the blocks' shape.
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto(`/viewer/${id}`);
  const shape = () =>
    alice.evaluate(() =>
      (window as any).roots.flatMap((r: ShadowRoot) =>
        [...r.querySelectorAll("h2, p, .li, pre, canvas")].map((e: Element) =>
          e.tagName === "DIV" ? e.className : e.tagName.toLowerCase(),
        ),
      ),
    );
  await expect
    .poll(shape)
    .toEqual(["h2", "p", "li bullet", "li bullet", "pre", "canvas"]);
  expect(problems).toEqual([]);
});

test("P21-02 colors, size, font, alignment, tables, tasks and links reach the viewer", async ({
  as,
  problems,
}) => {
  const bob = await as("alice");
  await bob.goto("/content/new");
  const editor = bob.locator(".ProseMirror");
  await editor.waitFor();
  const bar = bob.getByRole("toolbar", { name: "Formatting" });
  const press = (name: string) => ribbon(bar, name);
  const choose = (name: string, label: string) =>
    bar.getByRole("combobox", { name, exact: true }).selectOption({ label });
  await bob.getByLabel("Title").fill(`Formats ${Date.now()}`);
  await editor.click();
  await press("Align center");
  await choose("Font", "Mono");
  await choose("Font size", "18");
  await bar.getByLabel("Text color").fill("#c0392b");
  await press("Superscript");
  await bob.keyboard.type("styled");
  await bob.keyboard.press("Enter");
  await press("Task list");
  await bob.keyboard.type("a task");
  await bob.keyboard.press("Enter");
  await bob.keyboard.press("Enter");
  await press("Add a table");
  await bob.keyboard.type("north");
  await bob.keyboard.press("Tab");
  await bob.keyboard.type("south");
  expect(
    await bar.locator("button:not([title]), select:not([title])").count(),
    "controls without a tooltip",
  ).toBe(0);
  const id = await protect(bob);

  await bob.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await bob.goto(`/viewer/${id}`);
  const look = () =>
    bob.evaluate(() => {
      const root = (window as any).roots.find((r: ShadowRoot) =>
        r.querySelector(".doc"),
      );
      const span = root?.querySelector(".doc p span");
      if (!span) return null;
      const css = getComputedStyle(span);
      const cells = [...root.querySelectorAll(".table .td")].map((c: any) =>
        c.getBoundingClientRect(),
      );
      return {
        align: getComputedStyle(span.parentElement).textAlign,
        size: css.fontSize,
        font: css.fontFamily.split(",")[0],
        sup: span.classList.contains("m-sup"),
        colored: css.color.includes("0.75") || css.color.startsWith("rgb(192"),
        mono: document.fonts.check("15px RUDRMMono"),
        task: root.querySelectorAll(".li.task").length,
        cells: cells.length,
        sideBySide:
          cells.length > 1 &&
          cells[0].y === cells[1].y &&
          cells[1].x > cells[0].x,
      };
    });
  await expect.poll(look).toEqual({
    align: "center",
    size: "24px",
    font: "RUDRMMono",
    sup: true,
    colored: true,
    mono: true,
    task: 1,
    cells: 2,
    sideBySide: true,
  });
  await bob.screenshot({
    path: test.info().outputPath("p8-23-viewer.png"),
    fullPage: true,
  });
  expect(problems).toEqual([]);
});

test("P21-03 pages: editor and viewer break in the same places, with header, footer and page break", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor();
  await alice.getByLabel("Title").fill(`Pages ${Date.now()}`);
  await alice.getByRole("tab", { name: "Layout" }).click();
  await alice.getByLabel("Header").fill("Quarterly report");
  await alice.getByLabel("Footer").fill("Internal");
  await editor.click();
  for (let i = 1; i <= 50; i++) {
    await alice.keyboard.insertText(
      `Paragraph ${i}. ` +
        "The quick brown fox jumps over the lazy dog. ".repeat((i % 3) + 1),
    );
    await alice.keyboard.press("Enter");
  }
  await ribbon(alice, "Page break");
  await alice.keyboard.insertText("After the break.");

  /** Which page each paragraph starts on, its lines, and how many pages there are. */
  const layout = (inViewer: boolean) =>
    alice.evaluate((viewer) => {
      const flow = viewer
        ? (window as any).roots
            .map((r: ShadowRoot) => r.querySelector(".pg-flow"))
            .find(Boolean)
        : document.querySelector(".ProseMirror.pg-flow");
      if (!flow) return null;
      const step = 1123 + 24;
      const paragraphs = [...flow.querySelectorAll(":scope > p")].filter(
        (p: any) => p.textContent.trim(),
      );
      return {
        pages: flow.querySelectorAll(".pg-gap").length + 1,
        on: paragraphs.map((p: any) => Math.floor(p.offsetTop / step) + 1),
        lines: paragraphs.map((p: any) => Math.round(p.offsetHeight / 28.5)),
      };
    }, inViewer);
  await expect.poll(async () => (await layout(false))?.on.length).toBe(51);
  await alice.waitForTimeout(300);
  const written = (await layout(false))!;
  expect(
    written.pages,
    "the text is longer than a page",
  ).toBeGreaterThanOrEqual(3);
  expect(written.on.at(-1), "the page break starts a page").toBe(
    written.on.at(-2)! + 1,
  );

  const id = await protect(alice);
  await alice.goto(`/viewer/${id}`);
  await expect.poll(() => layout(true)).toEqual(written);
  const margins = await alice.evaluate(() => {
    const root = (window as any).roots.find((r: ShadowRoot) =>
      r.querySelector(".pg-flow"),
    );
    return {
      header: root.querySelector(".pg-first span").textContent,
      plain: root.textContent.includes("Quarterly"),
    };
  });
  expect(margins.header).toHaveLength("Quarterly report".length);
  expect(margins.plain, "the header is scrambled like the text").toBe(false);
  await alice.screenshot({ path: test.info().outputPath("p21-03-viewer.png") });
  expect(problems).toEqual([]);
});

test("P21-04 a table taller than a page doesn't send the viewer adding pages for ever", async ({
  as,
  problems,
}) => {
  const rows = Array.from(
    { length: 60 },
    (_, i) => `<tr><td><p>row ${i}</p></td><td><p>cell</p></td></tr>`,
  ).join("");
  const made = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title: `Tall table ${Date.now()}`,
      contentType: "document",
      text: undefined,
      recipients: [],
      html: `<p>before</p><table><tbody>${rows}</tbody></table><p>after</p>`,
      page: {
        size: "a4",
        landscape: false,
        margin: "normal",
        header: "",
        footer: "",
      },
    }),
  );
  expect(made.status).toBe(200);
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto(`/viewer/${(made.data as any).id}`);
  const gaps = () =>
    alice.evaluate(() => {
      const flow = (window as any).roots
        .map((r: ShadowRoot) => r.querySelector(".pg-flow"))
        .find(Boolean);
      return flow?.querySelector(".table")
        ? flow.querySelectorAll(".pg-gap").length
        : -1;
    });
  await expect.poll(gaps).toBeGreaterThanOrEqual(0);
  await alice.waitForTimeout(500);
  expect(await gaps(), "it is shown as one column instead").toBe(0);
  expect(problems).toEqual([]);
});

test("P21-05 footnotes sit at the foot of their page, scrambled, adding nothing to the paragraph", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor();
  await alice.getByLabel("Title").fill(`Notes ${Date.now()}`);
  await editor.click();
  const addNote = async (text: string) => {
    await ribbon(alice, "Footnote");
    await alice.getByLabel("Footnote text").fill(text);
    await alice.getByRole("button", { name: "Add", exact: true }).click();
    await expect(editor).toBeFocused(); // Tiptap gives the focus back a frame later
  };
  for (let i = 1; i <= 30; i++) {
    await alice.keyboard.insertText(
      `Paragraph ${i}. ` +
        "The quick brown fox jumps over the lazy dog. ".repeat((i % 3) + 1),
    );
    if (i === 2) await addNote("First source");
    if (i === 28) await addNote("Second source");
    // no empty last paragraph: the server drops it, and it could start a page in the editor alone
    if (i < 30) await alice.keyboard.press("Enter");
  }

  /** The notes drawn on each page, and where every paragraph starts. */
  const layout = (inViewer: boolean) =>
    alice.evaluate((viewer) => {
      const flow = viewer
        ? (window as any).roots
            .map((r: ShadowRoot) => r.querySelector(".pg-flow"))
            .find(Boolean)
        : document.querySelector(".ProseMirror.pg-flow");
      if (!flow) return null;
      const notes = [...flow.querySelectorAll(".pg-notes")];
      return {
        pages: flow.querySelectorAll(".pg-gap").length + 1,
        notes: notes.map((n: any) =>
          [...n.children].map(
            (p: any) => `${p.dataset.number}:${p.textContent.length}`,
          ),
        ),
        tops: [...flow.querySelectorAll(":scope > p")]
          .filter((p: any) => p.textContent.trim())
          .map((p: any) => p.offsetTop),
      };
    }, inViewer);
  await expect
    .poll(async () => (await layout(false))?.notes.flat())
    .toEqual(["1:12", "2:13"]);
  await alice.waitForTimeout(300);
  const written = (await layout(false))!;
  expect(written.pages).toBeGreaterThanOrEqual(2);
  expect(written.notes, "each on its own page").toHaveLength(2);

  const id = await protect(alice);
  await alice.goto(`/viewer/${id}`);
  await expect.poll(() => layout(true)).toEqual(written);
  const seen = await alice.evaluate(() => {
    const root = (window as any).roots.find((r: ShadowRoot) =>
      r.querySelector(".pg-flow"),
    );
    const marked = root.querySelector("[data-footnote]").parentElement;
    return {
      plain: root.textContent.includes("source"),
      paragraph: marked.textContent.length,
    };
  });
  expect(seen.plain, "notes are scrambled like the text").toBe(false);
  expect(seen.paragraph).toBe(
    (
      "Paragraph 2. " +
      "The quick brown fox jumps over the lazy dog. ".repeat(3)
    ).trim().length,
  );
  await alice.screenshot({
    path: test.info().outputPath("p21-05-viewer.png"),
    fullPage: true,
  });
  expect(problems).toEqual([]);
});

test("P21-06 a tab indent, inline code, a link and a diagram reach the viewer", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor();
  await alice.getByLabel("Title").fill(`Extensions ${Date.now()}`);
  await editor.click();
  await alice.keyboard.press("Tab");
  await alice.keyboard.type("Indented with `code` inside.");
  await alice.keyboard.press("Enter");
  await alice.keyboard.type("linked words");
  await alice.keyboard.press("Shift+Home");
  await ribbon(alice, "Link");
  await alice
    .locator('input[name="hyperlink-url"]')
    .fill("https://example.com/page");
  await alice.keyboard.press("Enter");
  await expect(editor.locator('a[href="https://example.com/page"]')).toHaveText(
    "linked words",
  );
  await editor.locator("p").last().click();
  await alice.keyboard.press("End");
  await alice.keyboard.press("Enter");
  await ribbon(alice, "Diagram");
  await expect(editor.locator("svg.pele")).toBeVisible();

  const sent = alice.waitForRequest(
    (r) => r.url().endsWith("/api/content") && r.method() === "POST",
  );
  const id = await protect(alice);
  const html: string = (await sent).postDataJSON().html;
  expect(html).not.toContain("language-mermaid");
  expect(html).toContain('<img src="data:image/png;base64,');

  await alice.goto(`/viewer/${id}`);
  const seen = () =>
    alice.evaluate(() => {
      const root = (window as any).roots
        .map((r: ShadowRoot) => r.querySelector(".doc"))
        .find(Boolean);
      if (!root) return null;
      return {
        canvas: !!root.querySelector("canvas"),
        link: !!root.querySelector(".m-a"),
        indent: root.querySelector("p")?.textContent.startsWith("\t"),
        code: !!root.querySelector(".m-c"),
        plain: root.textContent.includes("linked"),
      };
    });
  await expect.poll(seen).toEqual({
    canvas: true,
    link: true,
    indent: true,
    code: true,
    plain: false,
  });
  await alice.screenshot({ path: test.info().outputPath("p21-06-viewer.png") });
  expect(problems).toEqual([]);
});

test("P21-07 the toolbar is a ribbon: tabs, groups, keyboard, and a Table tab inside a table", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor();
  const tabs = alice.getByRole("tablist", { name: "Ribbon" });
  const tab = (name: string) => tabs.getByRole("tab", { name, exact: true });
  await expect(tabs.getByRole("tab")).toHaveText(["Home", "Insert", "Layout"]); // no Review without a draft, no Table outside one
  await expect(tab("Home")).toHaveAttribute("aria-selected", "true");
  await expect(alice.getByRole("button", { name: "Bold" })).toBeVisible();
  await expect(
    alice.getByRole("group", { name: "Font", exact: true }),
  ).toBeVisible();
  await expect(alice.getByRole("button", { name: "Add a table" })).toBeHidden();
  await tab("Home").press("ArrowRight");
  await expect(tab("Insert")).toBeFocused();
  await alice.getByRole("button", { name: "Add a table" }).click();
  await tab("Table").click();
  await alice.getByRole("button", { name: "Add a row below" }).click();
  await expect(editor.locator("tr")).toHaveCount(4);
  await alice.getByRole("button", { name: "Delete the table" }).click();
  await expect(tab("Table")).toHaveCount(0);
  await expect(tab("Home")).toHaveAttribute("aria-selected", "true");
  await alice.screenshot({ path: test.info().outputPath("p21-07-ribbon.png") });
  expect(problems).toEqual([]);
});

test("P21-08 columns and line numbers look the same in the editor and the viewer", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor();
  await alice.getByLabel("Title").fill(`Columns ${Date.now()}`);
  const tab = (name: string) =>
    alice
      .getByRole("tablist", { name: "Ribbon" })
      .getByRole("tab", { name })
      .click();

  await editor.click();
  await alice.keyboard.type("above");
  await alice.keyboard.press("Enter");
  await alice.keyboard.type("west");
  await tab("Layout");
  await alice.getByRole("button", { name: "Two columns" }).click();
  await editor.locator("[data-column]").nth(1).click();
  await alice.keyboard.type("east");
  await alice.keyboard.press("Enter");
  await alice.keyboard.type("more east");
  await expect(editor.locator("[data-column]")).toHaveCount(2);
  await alice
    .getByRole("combobox", { name: "Line numbers" })
    .selectOption("continuous");
  // "above" is the only numbered line: columns are not numbered
  await expect(editor.locator(".pg-numbers > div")).toHaveText(["1"]);
  // one column puts everything back in order, three leaves the text in the first
  await editor.locator("[data-column]").first().click();
  await alice.getByRole("button", { name: "One column" }).click();
  // the empty line at the end is the one the editor keeps below a column layout
  await expect(editor.locator("p")).toHaveText([
    "above",
    "west",
    "east",
    "more east",
    "",
  ]);
  await expect(editor.locator(".pg-numbers > div")).toHaveText([
    "1",
    "2",
    "3",
    "4",
  ]);
  await alice.getByRole("spinbutton", { name: "Start at" }).fill("5");
  await alice.getByRole("spinbutton", { name: "Start at" }).blur();
  await expect(editor.locator(".pg-numbers > div")).toHaveText([
    "5",
    "6",
    "7",
    "8",
  ]);
  await editor.getByText("east", { exact: true }).click();
  await alice.getByRole("button", { name: "Two columns" }).click();
  await expect(editor.locator("[data-column]").first()).toHaveText("east");

  const made = await protect(alice);
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto(`/viewer/${made}`);
  const look = () =>
    alice.evaluate(() => {
      const root = (window as any).roots.find((r: ShadowRoot) =>
        r.querySelector(".doc"),
      );
      const cols = [...(root?.querySelectorAll(".pg-col") ?? [])].map(
        (c: any) => c.getBoundingClientRect(),
      );
      return {
        columns: cols.length,
        sideBySide:
          cols.length === 2 &&
          cols[1].x > cols[0].right &&
          cols[1].y === cols[0].y,
        numbers: [...(root?.querySelectorAll(".pg-numbers > div") ?? [])].map(
          (n: any) => n.textContent,
        ),
      };
    });
  await expect
    .poll(look)
    .toEqual({ columns: 2, sideBySide: true, numbers: ["5", "6", "7"] });
  await alice.screenshot({
    path: test.info().outputPath("columns-viewer.png"),
    fullPage: true,
  });
  expect(problems).toEqual([]);
});

test("P21-09 the style list and point sizes look the same in the viewer", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  const bar = alice.getByRole("toolbar", { name: "Formatting" });
  const styles = bar.getByRole("group", { name: "Styles" });
  const style = async (name: string, text: string) => {
    await styles.getByRole("button", { name: "More styles" }).click();
    await styles.getByRole("button", { name, exact: true }).click();
    await expect(editor).toBeFocused();
    await alice.keyboard.type(text);
    await alice.keyboard.press("Enter");
  };
  await editor.click();
  await style("Title", "A title");
  await style("Subtitle", "A subtitle");
  await style("Heading 4", "Fourth");
  await style("Heading 6", "Sixth");
  await style("Intense quote", "Quoted hard");
  await style("Normal", "Sized");
  await alice.keyboard.press("ArrowUp");
  await alice.keyboard.press("Home");
  await alice.keyboard.press("Shift+End");
  await bar
    .getByRole("combobox", { name: "Font size" })
    .selectOption({ label: "17" });
  await alice.getByLabel("Title", { exact: true }).fill(`Styles ${Date.now()}`);
  const id = await protect(alice);
  await alice.addInitScript(() => {
    const w = window as unknown as { roots: ShadowRoot[] };
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto(`/viewer/${id}`);
  const look = () =>
    alice.evaluate(() => {
      const root = (window as unknown as { roots: ShadowRoot[] }).roots.find(
        (r) => r.querySelector(".doc"),
      );
      return [
        ...(root?.querySelectorAll<HTMLElement>("[data-segment-index]") ?? []),
      ].map((el) => {
        const size = el.querySelector<HTMLElement>("span")?.style.fontSize;
        return `${el.tagName.toLowerCase()}${el.dataset.style ? `.${el.dataset.style}` : ""}${size ? ` ${size}` : ""}`;
      });
    });
  await expect
    .poll(look)
    .toEqual([
      "div.title",
      "div.subtitle",
      "h4",
      "h6",
      "blockquote.intense",
      "p 23px",
    ]);
  expect(problems).toEqual([]);
});

test("P21-10 the number strip between pages is drawn in the session font", async ({
  as,
  problems,
}) => {
  const made = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title: `Two pages ${Date.now()}`,
      contentType: "document",
      text: undefined,
      recipients: [],
      html: Array.from({ length: 60 }, (_, i) => `<p>line ${i}</p>`).join(""),
      page: {
        size: "a4",
        landscape: false,
        margin: "normal",
        header: "",
        footer: "",
      },
    }),
  );
  expect(made.status).toBe(200);
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto(`/viewer/${(made.data as any).id}`);
  const font = () =>
    alice.evaluate(() => {
      const band = (window as any).roots
        .map((r: ShadowRoot) => r.querySelector(".pg-band"))
        .find(Boolean) as HTMLElement | undefined;
      return band?.textContent ? getComputedStyle(band).fontFamily : "";
    });
  await expect.poll(font).toContain("RUDRMSession");
  expect(problems).toEqual([]);
});

test("P21-11 the ribbon fits the writing area, and widens to the window when asked", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  await alice.setViewportSize({ width: 1800, height: 900 });
  await alice.goto("/content/new");
  await expect(alice.locator(".ProseMirror")).toBeVisible();
  const at = () =>
    alice.evaluate(() => {
      const box = (s: string) =>
        document.querySelector(s)!.getBoundingClientRect();
      const ribbon = box(".ribbon");
      // what is drawn near the window's edges: an ancestor that clipped the ribbon would show itself here
      const drawn = [4, window.innerWidth - 24].every(
        (x) =>
          !!document.elementFromPoint(x, ribbon.y + 20)?.closest(".ribbon"),
      );
      return {
        fits: Math.abs(ribbon.width - box(".doc-editor .page").width) <= 1,
        full: ribbon.width >= document.documentElement.clientWidth - 1,
        drawn,
        narrow: box(".doc-editor").width < 1200,
        sideways:
          window.scrollX +
          (document.documentElement.scrollWidth >
          document.documentElement.clientWidth
            ? 1
            : 0),
      };
    });
  const fitted = {
    fits: true,
    full: false,
    drawn: false,
    narrow: true,
    sideways: 0,
  };
  const widened = {
    fits: false,
    full: true,
    drawn: true,
    narrow: true,
    sideways: 0,
  };
  const toggle = alice.getByRole("button", { name: "Full width ribbon" });
  await expect.poll(at).toEqual(fitted);
  await alice.screenshot({ path: test.info().outputPath("ribbon-fitted.png") });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(at).toEqual(widened);
  await alice.reload();
  await expect.poll(at, "the choice is remembered").toEqual(widened);
  const gap = () =>
    alice.evaluate(() => {
      const page = document.querySelector(".doc-editor .page")!;
      return {
        below:
          page.getBoundingClientRect().y -
            document.querySelector(".ribbon")!.getBoundingClientRect().bottom >=
          8,
        edged: getComputedStyle(page).borderTopWidth,
      };
    });
  expect(await gap()).toEqual({ below: true, edged: "1px" });
  await alice.screenshot({ path: test.info().outputPath("ribbon.png") });
  await toggle.click();
  await expect.poll(at).toEqual(fitted);
  await alice.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(at).toEqual(fitted);
  expect(problems).toEqual([]);
});

test("P21-12 the viewer says which steps it has done, and keeps them when one fails", async ({
  as,
}) => {
  const made = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title: `Steps ${Date.now()}`,
      recipients: [],
    }),
  );
  expect(made.status).toBe(200);
  const alice = await as("alice");
  await alice.route("**/api/license", (route) => route.abort());
  await alice.goto(`/viewer/${(made.data as any).id}`);
  const steps = alice
    .getByRole("list", { name: "Loading steps" })
    .getByRole("listitem");
  await expect(steps).toHaveText([
    "Item details received",
    "Requesting the license…",
  ]);
  await expect(alice.locator(".viewer-root")).toContainText(
    "Error: Failed to fetch (while requesting the license)",
  );
});

test("P21-13 an item with many pictures says why it takes longer to prepare", async ({
  as,
}) => {
  const picture = `<img src="data:image/png;base64,${readFileSync(join(FIXTURES, "test-image.png")).toString("base64")}">`;
  const alice = await as("alice");
  // the first piece of content never comes, which leaves the list on screen
  await alice.route("**/api/segment/**", (route) => route.abort());
  const steps = alice
    .getByRole("list", { name: "Loading steps" })
    .getByRole("listitem");
  const open = async (html: string) => {
    const made = await http(
      "alice",
      "POST",
      "/api/content",
      fixture("text-basic.json", {
        title: `Pictures ${Date.now()}`,
        contentType: "document",
        text: undefined,
        recipients: [],
        html,
      }),
    );
    expect(made.status).toBe(200);
    await alice.goto(`/viewer/${(made.data as any).id}`);
    await expect(alice.locator(".viewer-root")).toContainText(
      "Error: Failed to fetch",
    );
  };

  await open(picture.repeat(21));
  await expect(
    steps.filter({ hasText: "This item has 21 pictures" }),
  ).toHaveText(
    /^This item has 21 pictures \(\d+(\.\d)? MB\)\. Each is watermarked for you, so it takes longer to prepare\.$/,
  );
  await expect(steps.last()).toHaveText("Requesting content, picture 1 of 21…");

  await open(picture);
  await expect(steps.filter({ hasText: "This item has" })).toHaveCount(0);
});

/** A document of numbered paragraphs, and the viewer's shadow root kept for the test to read. */
async function longDocument(as: (who: string) => Promise<Page>, count: number) {
  const made = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title: `Long ${Date.now()}`,
      contentType: "document",
      text: undefined,
      recipients: [],
      html: Array.from(
        { length: count },
        (_, i) => `<p>paragraph ${i}</p>`,
      ).join(""),
    }),
  );
  expect(made.status).toBe(200);
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  return { alice, url: `/viewer/${(made.data as any).id}` };
}
/** How many paragraphs are drawn. */
const drawn = (page: Page) =>
  page.evaluate(() =>
    (window as any).roots.reduce(
      (n: number, r: ShadowRoot) =>
        n + r.querySelectorAll("p[data-segment-index] span").length,
      0,
    ),
  );
/** Where a paragraph is in the window. */
const topOf = (page: Page, index: number) =>
  page.evaluate(
    (i) =>
      (window as any).roots
        .map((r: ShadowRoot) => r.querySelector(`[data-segment-index="${i}"]`))
        .find(Boolean)
        ?.getBoundingClientRect().top as number | undefined,
    index,
  );

test("P21-16 a long document can be read before all of it has arrived", async ({
  as,
}) => {
  const { alice, url } = await longDocument(as, 200);
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let asked = 0;
  await alice.route("**/api/segment/**", async (route) => {
    if (++asked > 80) await held;
    await route.continue();
  });
  await alice.goto(url);
  await expect(alice.getByText(/Loading the rest of this item/)).toBeVisible();
  expect(await drawn(alice)).toBeGreaterThan(30);
  expect(await drawn(alice)).toBeLessThan(200);
  release();
  await expect.poll(() => drawn(alice)).toBe(200);
  await expect(alice.getByText(/Loading the rest of this item/)).toBeHidden();
});

test("P21-17 being asked to slow down delays a document but doesn't fail it", async ({
  as,
}) => {
  const { alice, url } = await longDocument(as, 100);
  let refused = 0;
  await alice.route("**/api/segment/**", (route) =>
    ++refused <= 3
      ? route.fulfill({
          status: 429,
          headers: { "retry-after": "1" },
          body: "",
        })
      : route.continue(),
  );
  await alice.goto(url);
  await expect.poll(() => drawn(alice)).toBe(100);
});

test("P21-18 an item opens again where it was left", async ({ as }) => {
  const { alice, url } = await longDocument(as, 200);
  await alice.goto(url);
  await expect.poll(() => drawn(alice)).toBe(200);
  const saved = alice.waitForResponse(
    (r) => r.url().endsWith("/position") && r.request().method() === "PUT",
  );
  await alice.evaluate(() =>
    (window as any).roots
      .map((r: ShadowRoot) => r.querySelector(`[data-segment-index="150"]`))
      .find(Boolean)
      .scrollIntoView(),
  );
  expect((await saved).status()).toBe(200);
  await alice.reload();
  await expect.poll(() => drawn(alice)).toBe(200);
  await expect
    .poll(async () => Math.abs((await topOf(alice, 150)) ?? 1e9))
    .toBeLessThan(200);
});

test("P21-19 a score is imported, cut to one part and two bars, and protected as pictures", async ({
  as,
}) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  await expect(alice.locator(".ProseMirror")).toBeVisible();
  await alice.getByRole("tab", { name: "Insert" }).click();
  await alice
    .getByLabel("Score file")
    .setInputFiles(join(FIXTURES, "song.mxl"));
  const dialog = alice.getByRole("dialog", { name: "Add music" });
  const lines = dialog.getByRole("img", { name: /Line \d+ of the music/ });
  // two parts and sixteen bars: several lines
  await expect(lines.first()).toBeVisible({ timeout: 30_000 });
  const all = await lines.count();
  expect(all).toBeGreaterThan(1);
  await dialog.getByLabel("Piano").uncheck();
  await dialog.getByLabel("to").fill("2");
  await expect(lines).toHaveCount(1);
  await dialog.getByRole("button", { name: "Insert" }).click();
  await expect(alice.locator(".ProseMirror img")).toHaveCount(1);

  await alice.getByLabel("Title").fill(`Music ${Date.now()}`);
  const id = await protect(alice);
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto(`/viewer/${id}`);
  // the line of music, drawn on a canvas at twice the text width; its words are not text anywhere
  await expect
    .poll(() =>
      alice.evaluate(() =>
        (window as any).roots.flatMap((r: ShadowRoot) =>
          [...r.querySelectorAll("canvas")].map((c) => c.width),
        ),
      ),
    )
    .toEqual([1248]);
  expect(
    await alice.evaluate(() =>
      (window as any).roots.map((r: ShadowRoot) => r.textContent).join(""),
    ),
  ).not.toContain("Snow");
});

test("P21-20 script styles, and in the viewer a contents list and an actor's own part", async ({
  as,
}) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await expect(editor).toBeVisible();
  await editor.click();
  const style = async (name: string) => {
    const bar = alice.getByRole("toolbar", { name: "Formatting" });
    const button = bar.getByRole("button", { name, exact: true });
    if (!(await button.isVisible()))
      await bar.getByRole("button", { name: "More styles" }).click();
    await button.click();
    await expect(editor).toBeFocused();
  };
  const line = async (text: string) => {
    await alice.keyboard.type(text);
    await alice.keyboard.press("Enter");
  };
  await style("Scene");
  await line("Scene one");
  await style("Character");
  await line("ELSA:");
  await line("Elsa speaks first.");
  await style("Character");
  await line("ANNA, OLAF:");
  await line("Anna answers.");
  await style("Character");
  await line("ELSA (cont'd):");
  await alice.keyboard.type("Elsa again.");
  await expect(editor.locator('p[data-style="dialogue"]')).toHaveCount(3);

  await alice.getByLabel("Title").fill(`Script ${Date.now()}`);
  const id = await protect(alice);
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const r = attach.call(this, init);
      w.roots.push(r);
      return r;
    };
  });
  await alice.goto(`/viewer/${id}`);
  const all = (selector: string) =>
    alice.evaluate(
      (s) =>
        (window as any).roots.flatMap((r: ShadowRoot) =>
          [...r.querySelectorAll(s)].map(
            (e) => e.getAttribute("data-segment-index") ?? e.textContent,
          ),
        ),
      selector,
    );
  const press = (selector: string, at: number) =>
    alice.evaluate(
      ([s, i]) =>
        (window as any).roots
          .flatMap((r: ShadowRoot) => [
            ...r.querySelectorAll<HTMLElement>(s as string),
          ])
          [i as number].click(),
      [selector, at] as const,
    );
  // Contents: the scene. My part: Elsa, Anna and Olaf, each once.
  await expect.poll(async () => (await all(".contents button")).length).toBe(1);
  expect(await all(".part button")).toHaveLength(3);
  // names are never readable text in the page
  expect(
    await alice.evaluate(() =>
      (window as any).roots.map((r: ShadowRoot) => r.textContent).join(""),
    ),
  ).not.toContain("ELSA");
  await press(".part button", 0);
  // Elsa's two speeches with their names, and the line before the second as a cue
  await expect.poll(() => all(".doc .mine")).toEqual(["1", "2", "5", "6"]);
  expect(await all(".doc .cue")).toEqual(["4"]);
  await press(".part button", 0);
  await expect.poll(() => all(".doc .mine")).toEqual([]);
});

test("P21-22 a picture can be selected in the viewer, alone or with the text around it", async ({
  as,
  problems,
}) => {
  const alice = await as("alice");
  const png = readFileSync(join(FIXTURES, "test-image.png")).toString("base64");
  const made = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title: `Select ${Date.now()}`,
      contentType: "document",
      text: undefined,
      html: `<p>Above the picture</p><p><img src="data:image/png;base64,${png}"></p><p>Below the picture</p>`,
      allowedTiers: ["D"],
      policies: [{ tier: "D", canView: true, canClipWord: true }],
      recipients: [],
    }),
  );
  expect(made.status, JSON.stringify(made.data)).toBe(200);
  const id = (made.data as any).id;

  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init);
      w.roots.push(root);
      return root;
    };
  });
  const ranges: any[] = [];
  await alice.route("**/api/clip", async (r) => {
    ranges.push(r.request().postDataJSON().range);
    await r.continue();
  });
  await alice.setViewportSize({ width: 1280, height: 1600 });
  await alice.goto(`/viewer/${id}`);
  const box = (selector: string) =>
    alice.evaluate((s) => {
      const e = (window as any).roots
        .flatMap((r: ShadowRoot) => [...r.querySelectorAll(s)])
        .filter((x: Element) => x.textContent || x.matches("canvas"));
      return e.map((x: Element) => {
        const b = x.getBoundingClientRect();
        return { x: b.x, y: b.y, w: b.width, h: b.height };
      });
    }, selector);
  await expect
    .poll(async () => (await box(".doc [data-segment-index]")).length)
    .toBe(2);
  await expect
    .poll(async () => (await box(".doc canvas"))[0]?.h ?? 0)
    .toBeGreaterThan(20);
  const pic = (await box(".doc canvas"))[0];
  const [above, below] = await box(".doc [data-segment-index]");
  const clip = async (from: [number, number], to: [number, number]) => {
    await alice.mouse.click(5, 1500);
    await alice.mouse.move(...from);
    await alice.mouse.down();
    await alice.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
    await alice.mouse.move(...to);
    await alice.mouse.up();
    await alice.screenshot({
      path: test.info().outputPath(`selection-${ranges.length}.png`),
    });
    const n = ranges.length;
    await alice.getByRole("button", { name: "Copy to…" }).click();
    await alice.getByRole("menuitem", { name: "Word" }).click();
    await expect.poll(() => ranges.length).toBe(n + 1);
    await expect(alice.getByText(/Ready to insert/)).toBeVisible();
    return ranges[n];
  };
  const mid = pic.y + pic.h / 2;
  const meta = await api(alice, `/api/content/${id}`);
  const tiles = meta.data.segments
    .filter((s: any) => s.kind === "image_tile")
    .map((s: any) => s.segmentIndex);
  const [first, last] = [Math.min(...tiles), Math.max(...tiles)];
  expect(
    await clip([pic.x + 4, mid], [pic.x + pic.w - 4, mid]),
    "the picture alone",
  ).toEqual({
    kind: "range",
    startIndex: first,
    endIndex: last,
    startOffset: 0,
    endOffset: 1,
  });
  expect(
    await clip([pic.x + 40, mid], [pic.x + 40, mid]),
    "a click on the picture",
  ).toEqual({
    kind: "range",
    startIndex: first,
    endIndex: last,
    startOffset: 0,
    endOffset: 1,
  });
  expect(
    await clip([above.x + 1, above.y + above.h / 2], [pic.x + pic.w - 4, mid]),
    "from the text above",
  ).toEqual({
    kind: "range",
    startIndex: 0,
    endIndex: last,
    startOffset: 0,
    endOffset: 1,
  });
  expect(
    await clip([below.x + 60, below.y + below.h / 2], [pic.x + 4, mid]),
    "backwards from the text below",
  ).toMatchObject({
    kind: "range",
    startIndex: first,
    endIndex: last + 1,
    startOffset: 0,
  });
  expect(problems).toEqual([]);
});
