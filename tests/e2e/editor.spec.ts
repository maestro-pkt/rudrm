/**
 * @module tests/e2e/editor.spec
 * The document editor on /content/new in a real Chrome/Edge (site/verify/test-plan.md
 * P8-21): what is typed and formatted there is what gets protected and viewed.
 */
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { FIXTURES, fixture, http } from "../lib/drm.mjs";
import { api, expect, test } from "./fixtures";

/** Goes through the other steps and creates the item. Returns its id. */
async function protect(page: Page): Promise<string> {
  for (const next of ["Next: rules", "Next: people", "Next: check"]) await page.getByRole("button", { name: next }).click();
  const made = page.waitForResponse((r) => r.url().endsWith("/api/content") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Encrypt and create" }).click();
  // Nobody is addressed here, which the page may ask about.
  const anyway = page.getByRole("button", { name: "Create anyway" });
  await anyway.or(page.getByText("is encrypted and stored")).first().waitFor();
  if (await anyway.isVisible()) await anyway.click();
  return (await (await made).json()).id;
}

/** Presses a ribbon button, going to its tab first. */
async function ribbon(on: import("@playwright/test").Locator | import("@playwright/test").Page, name: string) {
  const tab = ["Add a table", "Add an image", "Diagram", "Link", "Footnote", "Page break"].includes(name) ? "Insert" : "Home";
  await on.getByRole("tab", { name: tab, exact: true }).click();
  await on.getByRole("button", { name, exact: true }).click();
}

test("P21-01 formatting, lists, code and a picture survive Protect", async ({ as, problems }) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor(); // the page has hydrated: typing before that is lost
  await alice.getByLabel("Title").fill(`Editor check ${Date.now()}`);
  const bar = alice.getByRole("toolbar", { name: "Formatting" });
  const press = (name: string) => ribbon(bar, name);
  const line = async (text: string) => { await alice.keyboard.type(text); await alice.keyboard.press("Enter"); };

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
  await alice.getByLabel("Formatting").locator('input[type="file"]').setInputFiles(join(FIXTURES, "test-image.png"));
  await expect(editor.locator("img")).toHaveCount(1);
  await alice.getByText("Now: 5 paragraphs and 1 image.").waitFor();
  expect(await bar.locator("button:not([title])").count(), "buttons without a tooltip").toBe(0);

  await expect(editor.locator("h2")).toHaveText("A heading");
  await expect(editor.locator("pre code")).toHaveText("let a = 1;");
  const id = await protect(alice);

  const meta = await api(alice, `/api/content/${id}`);
  expect(meta.data.segments.filter((s: { kind: string }) => s.kind === "rich_text")).toHaveLength(5);
  // The viewer draws into closed shadow roots, and its text is scrambled: check the blocks' shape.
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); w.roots.push(r); return r; };
  });
  await alice.goto(`/viewer/${id}`);
  const shape = () => alice.evaluate(() => (window as any).roots.flatMap((r: ShadowRoot) =>
    [...r.querySelectorAll("h2, p, .li, pre, canvas")].map((e: Element) => e.tagName === "DIV" ? e.className : e.tagName.toLowerCase())));
  await expect.poll(shape).toEqual(["h2", "p", "li bullet", "li bullet", "pre", "canvas"]);
  expect(problems).toEqual([]);
});

test("P21-02 colors, size, font, alignment, tables, tasks and links reach the viewer", async ({ as, problems }) => {
  const bob = await as("alice");
  await bob.goto("/content/new");
  const editor = bob.locator(".ProseMirror");
  await editor.waitFor();
  const bar = bob.getByRole("toolbar", { name: "Formatting" });
  const press = (name: string) => ribbon(bar, name);
  const choose = (name: string, label: string) => bar.getByRole("combobox", { name, exact: true }).selectOption({ label });
  await bob.getByLabel("Title").fill(`Formats ${Date.now()}`);
  await editor.click();
  await press("Align center");
  await choose("Font", "Mono");
  await choose("Font size", "24");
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
  expect(await bar.locator("button:not([title]), select:not([title])").count(), "controls without a tooltip").toBe(0);
  const id = await protect(bob);

  await bob.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); w.roots.push(r); return r; };
  });
  await bob.goto(`/viewer/${id}`);
  const look = () => bob.evaluate(() => {
    const root = (window as any).roots.find((r: ShadowRoot) => r.querySelector(".doc"));
    const span = root?.querySelector(".doc p span");
    if (!span) return null;
    const css = getComputedStyle(span);
    const cells = [...root.querySelectorAll(".table .td")].map((c: any) => c.getBoundingClientRect());
    return {
      align: getComputedStyle(span.parentElement).textAlign,
      size: css.fontSize, font: css.fontFamily.split(",")[0], sup: span.classList.contains("m-sup"),
      colored: css.color.includes("0.75") || css.color.startsWith("rgb(192"),
      mono: document.fonts.check("15px RUDRMMono"),
      task: root.querySelectorAll(".li.task").length,
      cells: cells.length, sideBySide: cells.length > 1 && cells[0].y === cells[1].y && cells[1].x > cells[0].x,
    };
  });
  await expect.poll(look).toEqual({ align: "center", size: "24px", font: "RUDRMMono", sup: true, colored: true, mono: true, task: 1, cells: 2, sideBySide: true });
  await bob.screenshot({ path: test.info().outputPath("p8-23-viewer.png"), fullPage: true });
  expect(problems).toEqual([]);
});

test("P21-03 pages: editor and viewer break in the same places, with header, footer and page break", async ({ as, problems }) => {
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); w.roots.push(r); return r; };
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
    await alice.keyboard.insertText(`Paragraph ${i}. ` + "The quick brown fox jumps over the lazy dog. ".repeat(i % 3 + 1));
    await alice.keyboard.press("Enter");
  }
  await ribbon(alice, "Page break");
  await alice.keyboard.insertText("After the break.");

  /** Which page each paragraph starts on, its lines, and how many pages there are. */
  const layout = (inViewer: boolean) => alice.evaluate((viewer) => {
    const flow = viewer
      ? (window as any).roots.map((r: ShadowRoot) => r.querySelector(".pg-flow")).find(Boolean)
      : document.querySelector(".ProseMirror.pg-flow");
    if (!flow) return null;
    const step = 1123 + 24;
    const paragraphs = [...flow.querySelectorAll(":scope > p")].filter((p: any) => p.textContent.trim());
    return {
      pages: flow.querySelectorAll(".pg-gap").length + 1,
      on: paragraphs.map((p: any) => Math.floor(p.offsetTop / step) + 1),
      lines: paragraphs.map((p: any) => Math.round(p.offsetHeight / 28.5)),
    };
  }, inViewer);
  await expect.poll(async () => (await layout(false))?.on.length).toBe(51);
  await alice.waitForTimeout(300);
  const written = (await layout(false))!;
  expect(written.pages, "the text is longer than a page").toBeGreaterThanOrEqual(3);
  expect(written.on.at(-1), "the page break starts a page").toBe(written.on.at(-2)! + 1);

  const id = await protect(alice);
  await alice.goto(`/viewer/${id}`);
  await expect.poll(() => layout(true)).toEqual(written);
  const margins = await alice.evaluate(() => {
    const root = (window as any).roots.find((r: ShadowRoot) => r.querySelector(".pg-flow"));
    return { header: root.querySelector(".pg-first span").textContent, plain: root.textContent.includes("Quarterly") };
  });
  expect(margins.header).toHaveLength("Quarterly report".length);
  expect(margins.plain, "the header is scrambled like the text").toBe(false);
  await alice.screenshot({ path: test.info().outputPath("p21-03-viewer.png") });
  expect(problems).toEqual([]);
});

test("P21-04 a table taller than a page doesn't send the viewer adding pages for ever", async ({ as, problems }) => {
  const rows = Array.from({ length: 60 }, (_, i) => `<tr><td><p>row ${i}</p></td><td><p>cell</p></td></tr>`).join("");
  const made = await http("alice", "POST", "/api/content", fixture("text-basic.json", {
    title: `Tall table ${Date.now()}`, contentType: "document", text: undefined, recipients: [],
    html: `<p>before</p><table><tbody>${rows}</tbody></table><p>after</p>`,
    page: { size: "a4", landscape: false, margin: "normal", header: "", footer: "" },
  }));
  expect(made.status).toBe(200);
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); w.roots.push(r); return r; };
  });
  await alice.goto(`/viewer/${(made.data as any).id}`);
  const gaps = () => alice.evaluate(() => {
    const flow = (window as any).roots.map((r: ShadowRoot) => r.querySelector(".pg-flow")).find(Boolean);
    return flow?.querySelector(".table") ? flow.querySelectorAll(".pg-gap").length : -1;
  });
  await expect.poll(gaps).toBeGreaterThanOrEqual(0);
  await alice.waitForTimeout(500);
  expect(await gaps(), "it is shown as one column instead").toBe(0);
  expect(problems).toEqual([]);
});

test("P21-05 footnotes sit at the foot of their page, scrambled, adding nothing to the paragraph", async ({ as, problems }) => {
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); w.roots.push(r); return r; };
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
    await alice.keyboard.insertText(`Paragraph ${i}. ` + "The quick brown fox jumps over the lazy dog. ".repeat(i % 3 + 1));
    if (i === 2) await addNote("First source");
    if (i === 28) await addNote("Second source");
    // no empty last paragraph: the server drops it, and it could start a page in the editor alone
    if (i < 30) await alice.keyboard.press("Enter");
  }

  /** The notes drawn on each page, and where every paragraph starts. */
  const layout = (inViewer: boolean) => alice.evaluate((viewer) => {
    const flow = viewer
      ? (window as any).roots.map((r: ShadowRoot) => r.querySelector(".pg-flow")).find(Boolean)
      : document.querySelector(".ProseMirror.pg-flow");
    if (!flow) return null;
    const notes = [...flow.querySelectorAll(".pg-notes")];
    return {
      pages: flow.querySelectorAll(".pg-gap").length + 1,
      notes: notes.map((n: any) => [...n.children].map((p: any) => `${p.dataset.number}:${p.textContent.length}`)),
      tops: [...flow.querySelectorAll(":scope > p")].filter((p: any) => p.textContent.trim()).map((p: any) => p.offsetTop),
    };
  }, inViewer);
  await expect.poll(async () => (await layout(false))?.notes.flat()).toEqual(["1:12", "2:13"]);
  await alice.waitForTimeout(300);
  const written = (await layout(false))!;
  expect(written.pages).toBeGreaterThanOrEqual(2);
  expect(written.notes, "each on its own page").toHaveLength(2);

  const id = await protect(alice);
  await alice.goto(`/viewer/${id}`);
  await expect.poll(() => layout(true)).toEqual(written);
  const seen = await alice.evaluate(() => {
    const root = (window as any).roots.find((r: ShadowRoot) => r.querySelector(".pg-flow"));
    const marked = root.querySelector("[data-footnote]").parentElement;
    return { plain: root.textContent.includes("source"), paragraph: marked.textContent.length };
  });
  expect(seen.plain, "notes are scrambled like the text").toBe(false);
  expect(seen.paragraph).toBe(("Paragraph 2. " + "The quick brown fox jumps over the lazy dog. ".repeat(3)).trim().length);
  await alice.screenshot({ path: test.info().outputPath("p21-05-viewer.png"), fullPage: true });
  expect(problems).toEqual([]);
});

test("P21-06 a tab indent, inline code, a link and a diagram reach the viewer", async ({ as, problems }) => {
  const alice = await as("alice");
  await alice.addInitScript(() => {
    const w = window as any;
    w.roots = [];
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); w.roots.push(r); return r; };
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
  await alice.locator('input[name="hyperlink-url"]').fill("https://example.com/page");
  await alice.keyboard.press("Enter");
  await expect(editor.locator('a[href="https://example.com/page"]')).toHaveText("linked words");
  await editor.locator("p").last().click();
  await alice.keyboard.press("End");
  await alice.keyboard.press("Enter");
  await ribbon(alice, "Diagram");
  await expect(editor.locator("svg.pele")).toBeVisible();

  const sent = alice.waitForRequest((r) => r.url().endsWith("/api/content") && r.method() === "POST");
  const id = await protect(alice);
  const html: string = (await sent).postDataJSON().html;
  expect(html).not.toContain("language-mermaid");
  expect(html).toContain('<img src="data:image/png;base64,');

  await alice.goto(`/viewer/${id}`);
  const seen = () => alice.evaluate(() => {
    const root = (window as any).roots.map((r: ShadowRoot) => r.querySelector(".doc")).find(Boolean);
    if (!root) return null;
    return { canvas: !!root.querySelector("canvas"), link: !!root.querySelector(".m-a"), indent: root.querySelector("p")?.textContent.startsWith("\t"), code: !!root.querySelector(".m-c"), plain: root.textContent.includes("linked") };
  });
  await expect.poll(seen).toEqual({ canvas: true, link: true, indent: true, code: true, plain: false });
  await alice.screenshot({ path: test.info().outputPath("p21-06-viewer.png") });
  expect(problems).toEqual([]);
});

test("P21-07 the toolbar is a ribbon: tabs, groups, keyboard, and a Table tab inside a table", async ({ as, problems }) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor();
  const tabs = alice.getByRole("tablist", { name: "Ribbon" });
  const tab = (name: string) => tabs.getByRole("tab", { name, exact: true });
  await expect(tabs.getByRole("tab")).toHaveText(["Home", "Insert", "Layout"]); // no Review without a draft, no Table outside one
  await expect(tab("Home")).toHaveAttribute("aria-selected", "true");
  await expect(alice.getByRole("button", { name: "Bold" })).toBeVisible();
  await expect(alice.getByRole("group", { name: "Font", exact: true })).toBeVisible();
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
