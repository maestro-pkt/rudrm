/**
 * @module tests/e2e/extension-requests.spec
 *
 * Extension requests in a real Chrome/Edge (test plan P5-29 to P5-31). alice
 * makes an item for bob and closes its window; bob asks for more time from
 * Shared with me; alice's Requests badge appears without a reload (SSE); she
 * approves on the Requests page; bob's inbox shows the item open again without
 * a reload, and the viewer renders it. Ported from tests/manual/extension-browser.mjs.
 *
 * Runs with `npm run test:e2e` in tests/. Needs docker on PATH.
 */
import { fixture, http, emails } from "../lib/drm.mjs";
import { expect, psql, shot, test } from "./fixtures";

test("P5-29 to P5-31 ask for more time, approve it, and the item opens again", async ({
  as,
  problems,
}, testInfo) => {
  const title = `Extension check ${Date.now()}`;
  const now = Date.now();
  const made = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title,
      text: "First paragraph, for the extension check.\n\nSecond paragraph.",
      notBefore: new Date(now - 3600e3).toISOString(),
      notAfter: new Date(now + 7 * 864e5).toISOString(),
      leaseTtlDefaultSeconds: 600,
    }),
  );
  expect(made.status, JSON.stringify(made.data)).toBe(200);
  const id: string = made.data.id;

  // Close the window (the dates move in Postgres), and clear alice's pending
  // requests from earlier runs so the badge starts at a known baseline. The
  // badge counts extension *and* print pendings on alice's items
  // (pending-count.get.ts), so decline both tables - and still assert a
  // delta below rather than an absolute zero, which earlier runs' rows broke.
  psql(
    `update content set not_before = now() - interval '2 hours', not_after = now() - interval '1 minute' where id = '${id}'`,
  );
  psql(
    `update extension_requests set status = 'declined' where status = 'pending' and content_id in (select id from content where created_by = (select id from users where email = '${emails.alice()}'))`,
  );
  psql(
    `update print_requests set status = 'declined' where status = 'pending' and content_id in (select id from content where created_by = (select id from users where email = '${emails.alice()}'))`,
  );

  // A closed window makes the viewer's license and lease calls answer 403; that's expected here.
  const allow = [/403/];
  const alice = await as("alice", { allow });
  await alice.goto("/content");
  await alice.waitForLoadState("networkidle");
  const badge = alice.getByTestId("requests-badge");
  const badgeText = badge.first();
  const baseline =
    (await badge.count()) === 0
      ? 0
      : Number((await badgeText.innerText()).trim() || 0);
  expect(
    baseline,
    "the badge starts empty after clearing earlier pendings",
  ).toBe(0);

  const bob = await as("bob", { allow });
  const row = bob.locator("tr", { hasText: title });
  await test.step("P5-29 bob can request an extension on a closed item from Shared with me", async () => {
    await bob.goto("/inbox");
    await row.getByTestId("request-extension").click();
    await bob.locator("#ext-msg").fill("Please, one more hour.");
    await shot(bob, testInfo, "1-bob-request-dialog");
    await bob.getByTestId("send-extension").click();
    await expect(bob.getByTestId("ext-notice")).toBeVisible();
    await expect(row.getByText("Extension requested")).toBeVisible();
    await shot(bob, testInfo, "2-bob-requested");
  });

  await test.step("P5-30 alice's Requests badge appears without a reload", async () => {
    await expect(badge).toHaveText(String(baseline + 1), { timeout: 10_000 });
    await shot(alice, testInfo, "3-alice-badge");
  });

  await test.step("P5-31 alice approves on Requests; bob's inbox reopens live and the viewer opens", async () => {
    await alice.getByRole("link", { name: /Requests/ }).click();
    const waiting = alice
      .getByTestId("waiting")
      .locator("tr", { hasText: title });
    await expect(waiting.getByText("Please, one more hour.")).toBeVisible();
    await shot(alice, testInfo, "4-alice-requests");
    await waiting.getByTestId("approve").click();
    await alice.getByTestId("confirm-approve").click();
    await expect(alice.getByTestId("requests-notice")).toBeVisible();
    await expect(
      alice
        .getByTestId("answered")
        .locator("tr", { hasText: title })
        .getByText("approved"),
    ).toBeVisible();
    if (baseline === 0) await expect(badge).toHaveCount(0);
    else await expect(badge).toHaveText(String(baseline), { timeout: 10_000 });
    await shot(alice, testInfo, "5-alice-approved");

    // bob's inbox flips to active on the pushed decision (no reload) ...
    await expect(row.getByRole("button", { name: "Open" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(row.getByText("extended for you")).toBeVisible();
    await shot(bob, testInfo, "6-bob-extended");

    // ... and the viewer renders it.
    const viewer = await bob.context().newPage();
    await viewer.goto(`/viewer/${id}`);
    await expect(viewer.locator(".viewer-toolbar")).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      viewer.getByText(/outside its access window|isn't available/i),
    ).toHaveCount(0);
    await shot(viewer, testInfo, "7-bob-viewer");
  });

  // 403s are allowed above; anything else (console errors, page errors, other HTTP errors) is a failure.
  expect(problems, "no console errors").toEqual([]);
});
