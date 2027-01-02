/**
 * @module tests/e2e/drafts.spec
 * Two people co-writing a draft in a real browser, then its owner protecting it
 * (site/verify/test-plan.md phase 20). Runs with `npm run test:e2e` in tests/.
 */
import type { Locator } from "@playwright/test";
import { api, expect, test } from "./fixtures";

/** The words under one kind of suggestion, without the other writer's caret label inside them. */
const marked = (editor: Locator, tag: string) =>
  editor.locator(`${tag}[data-change-id]`).evaluateAll((els) =>
    els.map((el) => {
      const copy = el.cloneNode(true) as Element;
      copy
        .querySelectorAll(".collaboration-carets__caret")
        .forEach((c) => c.remove());
      return copy.textContent!.replace(/\u2060/g, "");
    }),
  );

test("P20-10 and P20-11 two people write one draft, and only its owner protects it", async ({
  as,
  problems,
}) => {
  const title = `Co-written ${Date.now()}`;
  const alice = await as("alice");
  const bob = await as("bob");
  await alice.goto("/content/new");
  const a = alice.locator(".ProseMirror");
  await a.waitFor();
  await alice.getByLabel("Title").fill(title);
  await a.click();
  await alice.keyboard.type("Written before the draft.");
  await alice.getByRole("button", { name: "Co-write as a draft" }).click();
  await alice.getByRole("combobox", { name: "Person to invite" }).click();
  await alice.getByRole("option", { name: /^Bob/ }).click();
  await alice.getByRole("button", { name: "Invite" }).click();
  await expect(alice.getByRole("list", { name: "Co-writers" })).toContainText(
    "Bob",
  );

  await bob.goto("/content");
  await bob.getByRole("link", { name: title }).click();
  const b = bob.locator(".ProseMirror");
  await expect(b).toContainText("Written before the draft.");
  await expect(bob.getByLabel("Title")).toHaveValue(title);
  await expect(bob.getByRole("button", { name: "Next: rules" })).toBeDisabled();

  await b.click();
  await bob.keyboard.press("Control+End");
  await bob.keyboard.press("Enter");
  await bob.keyboard.type("Bob was here.");
  await expect(a).toContainText("Bob was here.");
  await expect(alice.locator(".collaboration-carets__label")).toContainText(
    "Bob",
  );
  await a.getByText("Written before").click();
  await alice.waitForTimeout(300);
  await alice.keyboard.press("Home");
  await alice.waitForTimeout(300);
  await alice.keyboard.type("Alice: ");
  await expect(b).toContainText(
    /Alice: (Alice \(creator, admin\))?Written before the draft\./,
  );

  // a late reload still has everything
  await bob.reload();
  await expect(b).toContainText(
    /Alice: (Alice \(creator, admin\))?Written before the draft\./,
  );
  await expect(b).toContainText("Bob was here.");

  for (const next of ["Next: rules", "Next: people", "Next: check"])
    await alice.getByRole("button", { name: next }).click();
  await alice.getByRole("button", { name: "Continue", exact: true }).click(); // nobody added
  await alice.getByRole("button", { name: "Encrypt and create" }).click();
  await alice.waitForURL(/\/content\/[0-9a-f-]{36}$/);
  await expect(bob).toHaveURL(/\/content$/);
  expect(
    (await api(alice, "/api/drafts")).data.map((d: any) => d.title),
  ).not.toContain(title);
  expect(problems.filter((p) => !p.includes("404"))).toEqual([]);
});

test("P20-12 a comment on selected words shows to the other writer, is resolved, and never reaches the item", async ({
  as,
  problems,
}) => {
  const title = `Commented ${Date.now()}`;
  const alice = await as("alice");
  const bob = await as("bob");
  await alice.goto("/content/new");
  const a = alice.locator(".ProseMirror");
  await a.waitFor();
  await alice.getByLabel("Title").fill(title);
  await a.click();
  await alice.keyboard.type("Check this figure");
  await alice.getByRole("button", { name: "Co-write as a draft" }).click();
  await alice.getByRole("combobox", { name: "Person to invite" }).click();
  await alice.getByRole("option", { name: /^Bob/ }).click();
  await alice.getByRole("button", { name: "Invite" }).click();
  await expect(alice.getByRole("list", { name: "Co-writers" })).toContainText(
    "Bob",
  );

  await a.click();
  await alice.keyboard.press("Control+A");
  await alice.getByRole("tab", { name: "Review" }).click();
  await alice.getByLabel("New comment").fill("Is this right?");
  await alice.getByRole("button", { name: "Comment on selection" }).click();
  await expect(a.locator("[data-comment]")).toHaveText("Check this figure");

  await bob.goto("/content");
  await bob.getByRole("link", { name: title }).click();
  const threads = bob.getByRole("list", { name: "Comments" });
  await expect(threads).toContainText("Is this right?");
  await bob.getByLabel("Reply", { exact: true }).fill("Yes, checked.");
  await bob.getByRole("button", { name: "Send reply" }).click();
  await expect(alice.getByRole("list", { name: "Comments" })).toContainText(
    "Yes, checked.",
  );
  await alice.getByRole("button", { name: "Resolve" }).click();
  await expect(threads).toContainText("Resolved");

  for (const next of ["Next: rules", "Next: people", "Next: check"])
    await alice.getByRole("button", { name: next }).click();
  await alice.getByRole("button", { name: "Continue", exact: true }).click(); // nobody added
  const made = alice.waitForRequest(
    (r) => r.url().endsWith("/api/content") && r.method() === "POST",
  );
  await alice.getByRole("button", { name: "Encrypt and create" }).click();
  expect((await made).postDataJSON().html).not.toContain("Is this right?");
  await alice.waitForURL(/\/content\/[0-9a-f-]{36}$/);
  expect(problems.filter((p) => !p.includes("404"))).toEqual([]);
});

test("P20-13 suggestions show to the other writer, block Protect until decided, and deleted words stay out", async ({
  as,
  problems,
}) => {
  const title = `Suggested ${Date.now()}`;
  const alice = await as("alice");
  const bob = await as("bob");
  await alice.goto("/content/new");
  const a = alice.locator(".ProseMirror");
  await a.waitFor();
  await alice.getByLabel("Title").fill(title);
  await a.click();
  await alice.keyboard.type("Keep this. secretword");
  await alice.getByRole("button", { name: "Co-write as a draft" }).click();
  await alice.getByRole("combobox", { name: "Person to invite" }).click();
  await alice.getByRole("option", { name: /^Bob/ }).click();
  await alice.getByRole("button", { name: "Invite" }).click();
  await expect(alice.getByRole("list", { name: "Co-writers" })).toContainText(
    "Bob",
  );

  await bob.goto("/content");
  await bob.getByRole("link", { name: title }).click();
  const b = bob.locator(".ProseMirror");
  await expect(b).toContainText("secretword");
  await bob.getByRole("tab", { name: "Review" }).click();
  await bob.getByRole("button", { name: "Suggest changes" }).click();
  await b.click();
  await bob.keyboard.press("Control+End");
  await bob.waitForTimeout(300);
  for (let i = 0; i < "secretword".length; i++)
    await bob.keyboard.press("Backspace");
  await bob.keyboard.type("public");

  // nothing is gone or plain until someone decides
  await expect
    .poll(async () => (await marked(a, "del")).join(""))
    .toBe("secretword");
  await expect
    .poll(async () => (await marked(a, "ins")).join(""))
    .toBe("public");
  const list = alice.getByRole("list", { name: "Suggested changes" });
  await expect(list).toContainText("Bob");
  await expect(
    list.getByRole("listitem"),
    "one deletion and one insertion, not one per key",
  ).toHaveCount(2);
  await expect(
    alice.getByRole("button", { name: "Next: rules" }),
  ).toBeDisabled();

  await alice.getByRole("tab", { name: "Review" }).click();
  await alice.getByRole("button", { name: "Accept all" }).click();
  await expect(b.locator("[data-change-id]")).toHaveCount(0);
  await expect(b).toContainText("Keep this. public");
  await expect(b).not.toContainText("secretword");
  await expect(
    alice.getByRole("button", { name: "Next: rules" }),
  ).toBeEnabled();
  expect(problems.filter((p) => !p.includes("404"))).toEqual([]);
});

test("P20-14 a suggestion on a diagram is not lost when diagrams become pictures", async ({
  as,
}) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  const editor = alice.locator(".ProseMirror");
  await editor.waitFor();
  await alice.getByLabel("Title").fill(`Diagram suggestion ${Date.now()}`);
  await alice.getByRole("button", { name: "Co-write as a draft" }).click();
  await alice.getByRole("button", { name: "Delete draft" }).waitFor();
  await editor.click();
  // as a paste would bring it: a code block that still carries a suggestion
  await editor.evaluate((el) => {
    const data = new DataTransfer();
    data.setData(
      "text/html",
      '<pre data-tracked="[{&quot;id&quot;:&quot;1&quot;}]"><code class="language-mermaid">flowchart LR\n A--&gt;B</code></pre>',
    );
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(editor).toContainText("flowchart LR");
  await expect(
    alice.getByRole("button", { name: "Next: rules" }),
  ).toBeDisabled();
});

test("P20-15 a double click on Co-write as a draft makes one draft", async ({
  as,
}) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  await alice.locator(".ProseMirror").waitFor();
  let made = 0;
  alice.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/drafts")) made++;
  });
  await alice.getByRole("button", { name: "Co-write as a draft" }).dblclick();
  await alice.getByRole("combobox", { name: "Person to invite" }).waitFor();
  expect(made).toBe(1);
});

test("P20-16 an invitation shows on My content until the draft is opened", async ({
  as,
  problems,
}) => {
  const title = `Invited ${Date.now()}`;
  const alice = await as("alice");
  const bob = await as("bob");
  await bob.goto("/content");
  const waiting = async () =>
    (await api(bob, "/api/drafts/unopened-count")).data.count as number;
  const before = await waiting();
  await alice.goto("/content/new");
  await alice.locator(".ProseMirror").waitFor();
  await alice.getByLabel("Title").fill(title);
  await alice.getByRole("button", { name: "Co-write as a draft" }).click();
  await alice.getByRole("combobox", { name: "Person to invite" }).click();
  await alice.getByRole("option", { name: /^Bob/ }).click();
  await alice.getByRole("button", { name: "Invite" }).click();

  await expect(bob.getByTestId("drafts-badge")).toHaveText(String(before + 1));
  const row = bob.getByRole("listitem").filter({ hasText: title });
  await expect(row.getByTestId("new-tag")).toBeVisible();
  await row.getByRole("link", { name: title }).click();
  await bob.locator(".ProseMirror").waitFor();
  await expect.poll(waiting).toBe(before);
  if (before === 0)
    await expect(bob.getByTestId("drafts-badge")).toHaveCount(0);
  expect(problems).toEqual([]);
});
