/**
 * @module tests/e2e/viewer-lifecycle.spec
 *
 * The viewer's lease life in a real Chrome/Edge (threat model T-07, test plan
 * P9-20 to P9-24): a pushed revoke blanks the page at once; the lease renews
 * itself while the item is open; when the window closes, or the server refuses
 * a renewal, the page blanks and the Worker drops its keys. Ported from
 * tests/manual/viewer-lifecycle.mjs. Slow (about 4 minutes in all): the expiry
 * and refusal checks wait out real leases, so they run with `npm run test:e2e:slow`.
 */
import type { Page } from "@playwright/test";
import { fixture, http } from "../lib/drm.mjs";
import { expect, psql, shot, test } from "./fixtures";

/**
 * Create a text item as alice, from the text-basic fixture.
 * Called by: each test in this file.
 * @param overrides - fields that replace the fixture's
 * @returns the item's id
 */
async function create(overrides: Record<string, unknown>) {
  const r = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", overrides),
  );
  expect(r.status, `create: HTTP ${r.status} ${JSON.stringify(r.data)}`).toBe(
    200,
  );
  return r.data.id as string;
}

/**
 * What's left on the page: the rendered paragraphs sit in a closed shadow root, so look at the notice and the surface.
 * Called by: each test in this file, after the view should have ended (or not).
 */
const pageState = (page: Page) =>
  page.evaluate(() => ({
    ended: !!document
      .querySelector("[role=alert] h1")
      ?.textContent?.match(
        /This item is closed|lease for this content has expired/,
      ),
    reason: document.querySelector("[role=alert] p")?.textContent ?? "",
    surfaceVisible:
      !!document.querySelector(".viewer-surface") &&
      getComputedStyle(document.querySelector(".viewer-surface")!).display !==
        "none",
  }));

/**
 * Wait for the notice that replaces the content when a view ends.
 * Called by: each test in this file.
 */
const closed = (page: Page, timeout: number, heading = "This item is closed") =>
  expect(page.getByRole("heading", { name: heading })).toBeVisible({ timeout });

/**
 * Open the viewer and wait for the toolbar, which shows once the item is decrypted.
 * Called by: each test in this file.
 */
async function open(page: Page, id: string) {
  await page.goto(`/viewer/${id}`);
  await expect(page.locator(".viewer-toolbar")).toBeVisible({
    timeout: 30_000,
  });
}

test.describe("viewer lease lifecycle", { tag: "@slow" }, () => {
  test("P9-20, P9-21 a pushed revoke blanks the open page, and nothing comes back", async ({
    as,
  }, testInfo) => {
    const id = await create({ title: "Lifecycle: revoke" });
    const page = await as("bob", { quiet: true });
    await open(page, id);
    await shot(page, testInfo, "20-open");

    const lic = psql(
      `select id from licenses where content_id = '${id}' and revoked_at is null order by issued_at desc limit 1`,
    );
    const t0 = Date.now();
    const r = await http("alice", "POST", `/api/license/${lic}/revoke`, {});
    expect(r.status, "revoke").toBe(200);
    await closed(page, 10_000);
    const ms = Date.now() - t0;
    const s = await pageState(page);
    await shot(page, testInfo, "20-revoked");
    expect(s.ended, `P9-20 ended after ${ms} ms`).toBe(true);
    expect(s.surfaceVisible).toBe(false);
    expect(s.reason).toMatch(/revoked/);

    // P9-21: nothing comes back: no re-render on refocus, and no more requests
    const requests: string[] = [];
    page.on("request", (q) => requests.push(q.url()));
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    await page.waitForTimeout(1500);
    const s2 = await pageState(page);
    expect(s2.ended, "P9-21 still ended").toBe(true);
    expect(s2.surfaceVisible).toBe(false);
    // The menu recounts its "Shared with me" badge on focus (layouts/default.vue); that is no content.
    const others = requests.filter(
      (u) => new URL(u).pathname !== "/api/content/unopened-count",
    );
    expect(others, "P9-21 no more requests").toEqual([]);
  });

  test("P9-22, P9-23 the lease renews while open, and the end of the window ends the view", async ({
    as,
  }, testInfo) => {
    test.setTimeout(150_000);
    const now = Date.now();
    const id = await create({
      title: "Lifecycle: window closes",
      notBefore: new Date(now - 60_000).toISOString(),
      notAfter: new Date(now + 75_000).toISOString(),
      leaseTtlDefaultSeconds: 60,
    });
    const page = await as("bob", { quiet: true });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await open(page, id);
    const lic = psql(
      `select id from licenses where content_id = '${id}' order by issued_at desc limit 1`,
    );

    // A 60 s lease renews at 48 s.
    await page.waitForTimeout(55_000);
    const [count, maxRenewal] = psql(
      `select count(*) || ' ' || coalesce(max(renewal_count), 0) from leases where license_id = '${lic}'`,
    )
      .split(" ")
      .map(Number);
    const s = await pageState(page);
    expect(
      count,
      `P9-22 ${count} leases, renewal count ${maxRenewal}`,
    ).toBeGreaterThanOrEqual(2);
    expect(maxRenewal).toBeGreaterThanOrEqual(1);
    expect(s.ended, "P9-22 still open").toBe(false);

    await closed(page, 45_000, "The lease for this content has expired");
    const s2 = await pageState(page);
    await shot(page, testInfo, "23-expired");
    expect(
      s2.ended,
      `P9-23 when the window closes the page blanks ("${s2.reason}")`,
    ).toBe(true);
    expect(s2.surfaceVisible).toBe(false);
    expect(errors, "P9-23 no page errors").toEqual([]);
  });

  test("P9-24 a refused renewal ends the view", async ({ as }) => {
    test.setTimeout(120_000);
    // Editing the item would push a revoke (P9-111). A push can be missed, so View is turned off
    // behind the server's back here: only the next lease can tell the page (T-02).
    const id = await create({
      title: "Lifecycle: View turned off",
      leaseTtlDefaultSeconds: 60,
    });
    const page = await as("bob", { quiet: true });
    await open(page, id);
    psql(
      `update policies set can_view = false where content_id = '${id}' and tier = 'D'`,
    );
    await closed(page, 70_000);
    const s = await pageState(page);
    expect(s.ended).toBe(true);
    expect(s.surfaceVisible).toBe(false);
    expect(s.reason, "P9-24").toMatch(/viewing isn't allowed/);
  });
});
