/**
 * @module tests/e2e/create-flow.spec
 * The create flow on /content/new and the new-content notice in a real Chrome/Edge
 * (site/verify/test-plan.md P8-65 to P8-68).
 */
import { emails } from "../lib/drm.mjs";
import { expect, test } from "./fixtures";

test("P8-65 to P8-68 step URLs, rights by device, nobody-added warning, new-item notice", async ({ as, problems }) => {
  const title = `Flow check ${Date.now()}`;
  const alice = await as("alice");
  const step = () => new URL(alice.url()).searchParams.get("step");

  // A step that isn't reachable yet goes back to the first one.
  await alice.goto("/content/new?step=check");
  await expect.poll(step).toBe("content");

  const editor = alice.locator(".ProseMirror");
  await editor.waitFor(); // hydrated: typing before that is lost
  await alice.getByLabel("Title").fill(title);
  await editor.click();
  await alice.keyboard.type("A line to protect.");
  await alice.getByRole("button", { name: "Next: rules" }).click();
  await expect.poll(step).toBe("rules");

  // Devices are columns, rights are rows.
  const head = alice.locator("table.rights thead");
  await expect(head.getByRole("columnheader")).toContainText(["Action", "Tier E", "Tier D"]);
  const column = alice.locator('table.rights input[type="checkbox"][aria-label$="(Tier D)"]');
  await alice.getByRole("button", { name: /^Select all, Any browser/ }).click();
  for (const box of await column.all()) await expect(box).toBeChecked();
  await alice.getByRole("button", { name: /^Clear all, Any browser/ }).click();
  for (const box of await column.all()) await expect(box).not.toBeChecked();

  // Back keeps the draft.
  await alice.goBack();
  await expect.poll(step).toBe("content");
  await expect(alice.getByLabel("Title")).toHaveValue(title);
  await alice.goForward();
  await expect.poll(step).toBe("rules");

  await alice.getByRole("button", { name: "Next: people" }).click();
  await expect.poll(step).toBe("people");
  await alice.getByRole("button", { name: "Next: check" }).click();
  await expect.poll(step).toBe("check");
  await alice.getByRole("button", { name: "Encrypt and create" }).click();
  await expect(alice.getByText("Only you will be able to open this. Create it anyway?")).toBeVisible();
  await alice.getByRole("button", { name: "Go back" }).click();

  // Bob has the site open when the item is sent to them.
  const bob = await as("bob");
  await bob.goto("/inbox");
  await expect(bob.getByRole("heading", { name: "Shared with me" })).toBeVisible();
  await bob.waitForTimeout(1000); // let the event stream connect
  await alice.getByRole("button", { name: "Back" }).click();
  await alice.getByRole("combobox", { name: "Person to send to" }).click();
  await alice.getByRole("option", { name: /Bob/ }).click();
  await alice.getByRole("button", { name: "Add", exact: true }).click();
  await expect(alice.getByRole("cell", { name: new RegExp(emails.bob().replaceAll(".", "\\.")) })).toBeVisible();
  await alice.getByRole("button", { name: "Next: check" }).click();
  await alice.getByRole("button", { name: "Encrypt and create" }).click();
  await alice.waitForURL(/\/content\/[0-9a-f-]{36}$/, { timeout: 30_000 });

  await expect(bob.getByText("New item shared with you")).toBeVisible();
  await expect(bob.getByTestId("inbox-badge")).toBeVisible();
  await expect(bob.getByRole("row", { name: new RegExp(title) }).getByTestId("new-tag")).toBeVisible();
  expect(problems).toEqual([]);
});

test("P8-69 the step circles are numbered", async ({ as }) => {
  const alice = await as("alice");
  await alice.goto("/content/new");
  await expect(alice.locator(".p-step-number")).toHaveText(["1", "2", "3", "4"]);
});
