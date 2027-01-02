/**
 * @module tests/e2e/device-admin.spec
 *
 * Admin -> Devices as alice (site/verify/test-plan.md P10-35): a queued machine
 * shows its code, is approved with the tick box, and moves to the enrolled
 * devices. Ported from tests/manual/device-admin-browser.mjs.
 *
 * Runs with `npm run test:e2e` in tests/.
 */
import { generateKeyPairSync } from "node:crypto";
import { enrollRequest } from "../lib/drm.mjs";
import { expect, shot, test } from "./fixtures";

test("P10-35 a queued machine is approved in the console", async ({
  as,
  problems,
}, testInfo) => {
  const name = `p10-ui-${Date.now()}`;
  // Fresh keys stand in for a real machine: the server sees a correctly signed enrollment
  // without a machine certificate, which it queues for an admin.
  const queued = await enrollRequest({
    mlDsa: generateKeyPairSync("ml-dsa-87"),
    tpm: generateKeyPairSync("ec", { namedCurve: "P-256" }),
    name,
  });
  expect(
    queued.data?.status,
    `not queued: ${JSON.stringify(queued.data)}`,
  ).toBe("pending");

  const page = await as("alice");
  await page.goto("/admin");
  await expect(
    page.getByTestId("admin-badge"),
    "the menu says a machine is waiting",
  ).toBeVisible();
  await expect(
    page.getByTestId("devices-badge"),
    "so does the tab",
  ).toBeVisible();
  // The tabs are server-rendered, so they can be clicked before Vue takes over, and that click does nothing.
  const tab = page.getByRole("tab", { name: "Devices" });
  await expect(async () => {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true", {
      timeout: 1000,
    });
  }).toPass();
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toBeVisible();
  await expect(row, "the row shows the enrollment code").toContainText(
    queued.data.code,
  );
  await shot(page, testInfo, "1-waiting");

  await row.getByRole("checkbox").check();
  await page.getByTestId("approve-selected").click();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: name })
      .filter({ hasText: "Approved" }),
  ).toBeVisible();
  await shot(page, testInfo, "2-approved");

  // The icons are pictures from icons.css: a missing file would leave an empty box.
  await page.goto("/content/new");
  await page.getByRole("button", { name: /^Metadata/ }).click();
  await page.getByRole("button", { name: /add/i }).last().click();
  const mask = await page
    .locator(".pi-times")
    .first()
    .evaluate((el) => getComputedStyle(el).maskImage);
  expect(mask).toContain("url(");
  await shot(page, testInfo, "3-remove-icon");

  expect(problems, "console errors").toEqual([]);
});
