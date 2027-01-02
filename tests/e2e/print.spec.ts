/**
 * @module tests/e2e/print.spec
 *
 * Print requests in a real Chrome/Edge: bob asks from the viewer
 * (justification dialog), alice approves on Requests (a clean print asks
 * "are you sure?"), bob is notified and the Print button appears.
 * Ported from tests/manual/print-browser.mjs (P12-20 to P12-24).
 *
 * Runs with `npm run test:e2e` in tests/. No page is printed here: annotations.spec.ts covers
 * window.print(), and the real print preview stays a manual check (P12-25).
 */
import { fixture, http } from "../lib/drm.mjs";
import { expect, test } from "./fixtures";

test("P12-20 to P12-24 print requests, from the viewer to the creator and back", async ({
  as,
}) => {
  const title = `Print check ${Date.now()}`;
  const res = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title,
      policies: [{ tier: "D", canView: true, canRequestPrint: true }],
    }),
  );
  expect(res.status, JSON.stringify(res.data)).toBe(200);
  const itemId: string = res.data.id;

  const bob = await as("bob");
  await test.step("P12-20 bob asks from the viewer", async () => {
    await bob.goto(`/viewer/${itemId}`);
    await bob.getByRole("button", { name: "Print…" }).click();
    await bob.getByRole("menuitem", { name: "Protected document…" }).click();
    await bob
      .getByLabel("Why do you need to print it?")
      .fill("Taking it to the Monday review.");
    await bob.getByRole("button", { name: "Send request" }).click();
    await expect(bob.getByText("Print request sent.")).toBeVisible();

    await bob.getByRole("button", { name: "Print…" }).click();
    await bob
      .getByRole("menuitem", { name: "Without visible watermark…" })
      .click();
    await bob
      .getByLabel("Why do you need to print it?")
      .fill("Needs a clean copy for the board pack.");
    await bob.getByRole("button", { name: "Send request" }).click();
    await bob.getByRole("dialog").waitFor({ state: "hidden" });
  });

  const alice = await as("alice");
  const rows = alice.locator('[data-testid="waiting"] tr', { hasText: title });
  await test.step("P12-21 alice sees the justifications", async () => {
    await alice.goto("/requests");
    await rows.first().waitFor();
    expect((await rows.allInnerTexts()).join()).toContain("Monday review");
  });

  await test.step("P12-22 bob is notified and can print", async () => {
    await rows
      .filter({ hasText: "Taking it to the Monday" })
      .getByRole("button", { name: "Approve" })
      .click();
    await expect(bob.getByText("Print approved").first()).toBeVisible();
    await bob.getByRole("button", { name: "Print…" }).click();
    await expect(
      bob.getByRole("menuitem", { name: "Protected document: print now" }),
    ).toBeVisible();
    await bob.keyboard.press("Escape");
  });

  await test.step("P12-23 a clean approval asks 'are you sure'", async () => {
    await rows
      .filter({ hasText: "clean copy" })
      .getByRole("button", { name: "Approve" })
      .click();
    const sure = alice.getByRole("dialog", {
      name: /without visible watermark/,
    });
    await expect(sure).toBeVisible();
    await expect(sure).toContainText("Are you sure?");
    await sure.getByRole("button", { name: "Yes, approve" }).click();
  });

  await test.step("P12-24 bob is notified of the clean approval", async () => {
    await expect(
      bob.getByText("Print without visible watermark approved").first(),
    ).toBeVisible();
  });
});
