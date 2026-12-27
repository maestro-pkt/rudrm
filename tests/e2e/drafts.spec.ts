/**
 * @module tests/e2e/drafts.spec
 * Two people co-writing a draft in a real browser, then its owner protecting it
 * (site/verify/test-plan.md phase 20). Runs with `npm run test:e2e` in tests/.
 */
import { api, expect, test } from "./fixtures";

test("P20-10 and P20-11 two people write one draft, and only its owner protects it", async ({ as, problems }) => {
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
  await expect(alice.getByRole("list", { name: "Co-writers" })).toContainText("Bob");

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
  await expect(alice.locator(".collaboration-carets__label")).toContainText("Bob");
  await a.getByText("Written before").click();
  await alice.waitForTimeout(300);
  await alice.keyboard.press("Home");
  await alice.waitForTimeout(300);
  await alice.keyboard.type("Alice: ");
  await expect(b).toContainText(/Alice: (Alice \(creator, admin\))?Written before the draft\./);

  // a late reload still has everything
  await bob.reload();
  await expect(b).toContainText(/Alice: (Alice \(creator, admin\))?Written before the draft\./);
  await expect(b).toContainText("Bob was here.");

  for (const next of ["Next: rules", "Next: people", "Next: check"]) await alice.getByRole("button", { name: next }).click();
  await alice.getByRole("button", { name: "Encrypt and create" }).click();
  await alice.getByRole("button", { name: "Create anyway" }).click();
  await alice.waitForURL(/\/content\/[0-9a-f-]{36}$/);
  await expect(bob).toHaveURL(/\/content$/);
  expect((await api(alice, "/api/drafts")).data.map((d: any) => d.title)).not.toContain(title);
  expect(problems.filter((p) => !p.includes("404"))).toEqual([]);
});

test("P20-12 a comment on selected words shows to the other writer, is resolved, and never reaches the item", async ({ as, problems }) => {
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
  await expect(alice.getByRole("list", { name: "Co-writers" })).toContainText("Bob");

  await a.click();
  await alice.keyboard.press("Control+A");
  await alice.getByLabel("New comment").fill("Is this right?");
  await alice.getByRole("button", { name: "Comment on selection" }).click();
  await expect(a.locator("[data-comment]")).toHaveText("Check this figure");

  await bob.goto("/content");
  await bob.getByRole("link", { name: title }).click();
  const threads = bob.getByRole("list", { name: "Comments" });
  await expect(threads).toContainText("Is this right?");
  await bob.getByLabel("Reply", { exact: true }).fill("Yes, checked.");
  await bob.getByRole("button", { name: "Send reply" }).click();
  await expect(alice.getByRole("list", { name: "Comments" })).toContainText("Yes, checked.");
  await alice.getByRole("button", { name: "Resolve" }).click();
  await expect(threads).toContainText("Resolved");

  for (const next of ["Next: rules", "Next: people", "Next: check"]) await alice.getByRole("button", { name: next }).click();
  const made = alice.waitForRequest((r) => r.url().endsWith("/api/content") && r.method() === "POST");
  await alice.getByRole("button", { name: "Encrypt and create" }).click();
  await alice.getByRole("button", { name: "Create anyway" }).click();
  expect((await made).postDataJSON().html).not.toContain("Is this right?");
  await alice.waitForURL(/\/content\/[0-9a-f-]{36}$/);
  expect(problems.filter((p) => !p.includes("404"))).toEqual([]);
});
