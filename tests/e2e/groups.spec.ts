/**
 * @module tests/e2e/groups.spec
 *
 * Groups in a real browser: alice makes one on /groups and adds it to a new item's people (P23-46).
 *
 * Runs with `npm run test:e2e` in tests/.
 */
import { expect, test } from "./fixtures";

test("P23-46 make a group and add it to a new item", async ({ as }) => {
  const name = `Editors ${Date.now()}`;
  const alice = await as("alice");
  await alice.goto("/groups");
  await alice.getByRole("button", { name: "New group" }).click();
  const dialog = alice.getByRole("dialog", { name: "New group" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByText("Choose people").click();
  await alice.getByRole("option", { name: /bob/i }).click();
  await alice.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(alice.getByRole("heading", { name })).toBeVisible();

  await alice.goto("/content/new");
  await alice.getByLabel("Title").fill("For a group");
  await alice.locator(".ProseMirror").first().click();
  await alice.keyboard.type("A line to protect.");
  await alice.getByRole("button", { name: "Next: rules" }).click();
  await alice.getByRole("button", { name: "Next: people" }).click();
  await alice.getByRole("combobox", { name: "Group to send to" }).click();
  await alice.getByRole("option", { name: new RegExp(name) }).click();
  await alice.getByRole("button", { name: "Add group" }).click();
  await expect(alice.getByRole("row", { name: /bob@/ })).toBeVisible();

  await alice.goto("/groups");
  await alice.getByRole("button", { name: `Delete ${name}` }).click();
  await alice
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(alice.getByRole("heading", { name })).toHaveCount(0);
});
