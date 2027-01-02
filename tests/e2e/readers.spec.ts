/**
 * @module tests/e2e/readers.spec
 *
 * "Who has read it" in a real browser: bob opens alice's item and is told she can see it, the
 * viewer reports what is on screen, and alice's item page shows it (P23-20). A held item shows a
 * Release button (P23-21).
 *
 * Runs with `npm run test:e2e` in tests/.
 */
import { fixture, http } from "../lib/drm.mjs";
import { expect, test } from "./fixtures";

/** alice's item from the text fixture (addressed to bob). */
async function item(overrides: Record<string, unknown>) {
  const res = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", overrides),
  );
  expect(res.status, JSON.stringify(res.data)).toBe(200);
  return res.data.id as string;
}

test("P23-20 what a reader has on screen reaches the creator's item page", async ({
  as,
}) => {
  const id = await item({ title: `Readers check ${Date.now()}` });
  const bob = await as("bob");
  await bob.goto(`/viewer/${id}`);
  await expect(
    bob.getByText("The sender can see when you open this"),
  ).toBeVisible();
  // Three samples of 5 s make one report.
  const report = await bob.waitForResponse(
    (r) => r.url().endsWith(`/api/content/${id}/reading`),
    { timeout: 30_000 },
  );
  expect(report.status()).toBe(200);

  const alice = await as("alice");
  await alice.goto(`/content/${id}`);
  const row = alice.getByRole("row", { name: /bob@.*parts/ });
  await expect(row).toContainText("4 of 4 parts");
  await expect(row).toContainText("viewer");
});

test("P23-21 the creator releases a held item", async ({ as }) => {
  const id = await item({ title: `Held check ${Date.now()}`, hold: true });
  const alice = await as("alice");
  await alice.goto(`/content/${id}`);
  await alice.getByRole("button", { name: "Release", exact: true }).click();
  await expect(alice.getByText("Item released")).toBeVisible();
  const bob = await as("bob");
  await bob.goto(`/viewer/${id}`);
  await expect(
    bob.getByText("The sender can see when you open this"),
  ).toBeVisible();
});

test("P23-31 the API description renders, and Try it out works under the CSP", async ({
  as,
}) => {
  const alice = await as("alice");
  const problems: string[] = [];
  alice.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  await alice.goto("/api-docs");
  const operation = alice.locator("#operations-default-checkRecipients");
  await operation
    .getByRole("button", { name: /recipients\/check/ })
    .first()
    .click();
  await operation.getByRole("button", { name: "Try it out" }).click();
  await operation.locator("textarea").fill('{"emails": ["nobody@rudrm.test"]}');
  await operation.getByRole("button", { name: "Execute" }).click();
  await expect(operation.getByText('"unknown"')).toBeVisible();
  expect(problems).toEqual([]);
});
