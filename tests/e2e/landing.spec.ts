/**
 * @module tests/e2e/landing.spec
 *
 * The landing page: no certificate -> a sign-in page; with one -> the console
 * home, with the product pitch on /about. Ported from tests/manual/landing-browser.mjs, plus the accessibility
 * checks for the page language, the table's scroll region and the content ID
 * error. Needs the stack up and seeded.
 *
 * Runs with `npm run test:e2e` in tests/. Also covers /certificate (P16-04).
 */
import { expect, shot, test } from "./fixtures";

/** Headline of the product pitch on /about. */
const HEADLINE = "Sharing that keeps both sides in control.";
/** Heading that a visitor without a certificate gets on `/`. */
const SIGN_IN = "Sign in to open a protected document";

test.describe("landing page", () => {
  test("a visitor without a certificate sees the sign-in page", async ({
    as,
  }, testInfo) => {
    const errors: string[] = [];
    const page = await as(null, { quiet: true });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on(
      "response",
      (r) =>
        r.status() >= 400 &&
        r.url().includes("/_nuxt/") &&
        errors.push(`${r.status()} ${r.url()}`),
    );
    await page.goto("/");

    await expect(page.getByRole("heading", { name: SIGN_IN })).toBeVisible();
    await expect(page.getByRole("status")).toContainText(
      "Sign in with your certificate",
    );
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect(
      await page.getByRole("table").count(),
      "no sales pitch for a recipient",
    ).toBe(0);
    expect(errors, "no console errors").toEqual([]);
    await shot(page, testInfo, "anonymous");
  });

  test("the About page's comparison table scrolls by keyboard", async ({
    as,
  }) => {
    const page = await as("bob");
    await page.goto("/about");
    const region = page.getByRole("region", { name: "Comparison table" });
    await expect(region).toHaveAttribute("tabindex", "0");
    await region.focus();
    await expect(region).toBeFocused();
  });

  test("no horizontal scroll at 390px", async ({ as }, testInfo) => {
    const page = await as(null, { width: 390 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: SIGN_IN })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await shot(page, testInfo, "mobile");
  });

  test("a signed-in user sees the console home, and About shows the landing page", async ({
    as,
  }, testInfo) => {
    const page = await as("bob");
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Protected text and images" }),
    ).toBeVisible();
    expect(
      await page.getByText("Why it is different").count(),
      "not the landing page",
    ).toBe(0);

    await page.getByRole("link", { name: "About RUDRM" }).click();
    await expect(
      page.getByRole("heading", { name: "How it compares" }),
    ).toBeVisible();
    expect(
      await page.getByText("Sign in with your certificate").count(),
      "no sign-in notice when signed in",
    ).toBe(0);
    await expect(page.getByRole("heading", { name: HEADLINE })).toBeVisible();

    // The screenshots load lazily: scroll each into view.
    const images = page.locator("main img[width='1280']");
    expect(await images.count()).toBe(4);
    for (const img of await images.all()) {
      await img.scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          img.evaluate(
            (i: HTMLImageElement) => i.complete && i.naturalWidth > 0,
          ),
        )
        .toBe(true);
    }
    await shot(page, testInfo, "about");
  });

  test("a bad content ID is announced and tied to the input", async ({
    as,
  }) => {
    const page = await as("bob");
    await page.goto("/");
    const input = page.getByLabel("Content ID");
    await input.fill("not-a-content-id");
    await page.getByRole("button", { name: "Open", exact: true }).click();
    const alert = page
      .getByRole("alert")
      .filter({ hasText: "isn't a content ID" });
    await expect(alert).toBeVisible();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAttribute(
      "aria-describedby",
      (await alert.getAttribute("id")) ?? "",
    );
  });
});

test("P16-04 My certificate shows your own, and says why one is refused", async ({
  as,
  problems,
}, testInfo) => {
  const page = await as("bob", { allow: [/400/] });
  await page.goto("/certificate");
  await expect(
    page.getByRole("list", { name: "Your certificates" }),
  ).toContainText("in use now");
  await page
    .getByRole("textbox", { name: "Certificate PEM" })
    .fill("not a certificate");
  await page.getByRole("button", { name: "Add certificate" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "exactly one PEM certificate",
  );
  await shot(page, testInfo, "certificate");
  expect(problems, "console errors").toEqual([]);
});
