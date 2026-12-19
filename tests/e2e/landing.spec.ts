// The landing page: no certificate -> the sales page; with one -> the console
// home. Ported from tests/manual/landing-browser.mjs, plus the accessibility
// checks for the page language, the table's scroll region and the content ID
// error. Needs the stack up and seeded.
import { expect, shot, test } from "./fixtures";

const HEADLINE = "Send it. Keep control of it.";

test.describe("landing page", () => {
  test("a visitor without a certificate sees the sales page", async ({ as }, testInfo) => {
    const errors: string[] = [];
    const page = await as(null, { quiet: true });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("response", (r) => r.status() >= 400 && r.url().includes("/_nuxt/") && errors.push(`${r.status()} ${r.url()}`));
    await page.goto("/");

    await expect(page.getByRole("heading", { name: HEADLINE })).toBeVisible();
    expect(await page.getByRole("heading", { name: /Your ID on every line|Where it fits|Into Word/ }).count(), "new sections present").toBeGreaterThanOrEqual(3);
    expect(await page.getByRole("row").count(), "comparison table present").toBeGreaterThan(10);

    // The screenshots load lazily and without a certificate: scroll each into view.
    const images = page.locator("img");
    expect(await images.count()).toBe(4);
    for (const img of await images.all()) {
      await img.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
    }
    await expect
      .poll(() => page.$$eval("img", (is) => is.filter((i) => !i.complete || !i.naturalWidth).length), { message: "every screenshot loads without a cert" })
      .toBe(0);
    expect(errors, "no console errors").toEqual([]);
    await shot(page, testInfo, "anonymous");
  });

  test("the page declares its language, and the table scrolls by keyboard", async ({ as }) => {
    const page = await as(null);
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    const region = page.getByRole("region", { name: "Comparison table" });
    await expect(region).toHaveAttribute("tabindex", "0");
    await region.focus();
    await expect(region).toBeFocused();
  });

  test("no horizontal scroll at 390px", async ({ as }, testInfo) => {
    const page = await as(null, { width: 390 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: HEADLINE })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(page, testInfo, "mobile");
  });

  test("a signed-in user sees the console home, and About shows the landing page", async ({ as }) => {
    const page = await as("bob");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Protected text and images" })).toBeVisible();
    expect(await page.getByText("Why it is different").count(), "not the landing page").toBe(0);

    await page.getByRole("link", { name: "About RUDRM" }).click();
    await expect(page.getByRole("heading", { name: "How it compares" })).toBeVisible();
    expect(await page.getByText("Sign in with your certificate").count(), "no sign-in notice when signed in").toBe(0);
  });

  test("a bad content ID is announced and tied to the input", async ({ as }) => {
    const page = await as("bob");
    await page.goto("/");
    const input = page.getByLabel("Content ID");
    await input.fill("not-a-content-id");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    const alert = page.getByRole("alert").filter({ hasText: "isn't a content ID" });
    await expect(alert).toBeVisible();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAttribute("aria-describedby", await alert.getAttribute("id") ?? "");
  });
});
