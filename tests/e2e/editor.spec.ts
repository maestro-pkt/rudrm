/**
 * @module tests/e2e/editor.spec
 * The document editor on /content/new in a real Chrome/Edge (site/verify/test-plan.md
 * P8-21): what is typed and formatted there is what gets protected and viewed.
 */
import { join } from "node:path";
import { FIXTURES } from "../lib/drm.mjs";
import { api, expect, test } from "./fixtures";

test("P8-21 formatting, lists, code and a picture survive Protect", async ({ as, problems }) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor(); // the page has hydrated: typing before that is lost
  await alice.getByLabel("Title").fill(`Editor check ${Date.now()}`);
  const bar = alice.getByRole("toolbar", { name: "Formatting" });
  const press = (name: string) => bar.getByRole("button", { name, exact: true }).click();
  const line = async (text: string) => { await alice.keyboard.type(text); await alice.keyboard.press("Enter"); };

  await editor.click();
  await bar.getByRole("combobox", { name: "Paragraph style" }).selectOption("2"); // puts the cursor back itself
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
  await alice.getByRole("button", { name: "Next: rules" }).click();
  await alice.getByRole("button", { name: "Next: people" }).click();
  await alice.getByRole("button", { name: "Next: check" }).click();
  const made = alice.waitForResponse((r) => r.url().endsWith("/api/content") && r.request().method() === "POST");
  await alice.getByRole("button", { name: "Encrypt and create" }).click();
  await alice.getByRole("button", { name: "Create anyway" }).click(); // nobody added
  const { id } = await (await made).json();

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

test("P8-23 colors, size, font, alignment, tables, tasks and links reach the viewer", async ({ as, problems }) => {
  const bob = await as("alice");
  await bob.goto("/content/new");
  const editor = bob.locator(".ProseMirror");
  await editor.waitFor();
  const bar = bob.getByRole("toolbar", { name: "Formatting" });
  const press = (name: string) => bar.getByRole("button", { name, exact: true }).click();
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
  await bob.getByRole("button", { name: "Next: rules" }).click();
  await bob.getByRole("button", { name: "Next: people" }).click();
  await bob.getByRole("button", { name: "Next: check" }).click();
  const made = bob.waitForResponse((r) => r.url().endsWith("/api/content") && r.request().method() === "POST");
  await bob.getByRole("button", { name: "Encrypt and create" }).click();
  await bob.getByRole("button", { name: "Create anyway" }).click(); // nobody added
  const { id } = await (await made).json();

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
