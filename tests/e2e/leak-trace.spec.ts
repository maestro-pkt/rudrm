/**
 * @module tests/e2e/leak-trace.spec
 *
 * Admin -> Trace a leak with real screenshots of bob's viewer (site/verify/test-plan.md phase 22,
 * P22-20 to P22-22). Runs with `npm run test:e2e` in tests/.
 */
import { api, expect, shot, test } from "./fixtures";

const PASSAGE = [
  "The harbour office keeps two ledgers for every vessel that ties up along the northern quay, and the clerk signs both before noon.",
  "Quarterly figures show that freight moved faster through Westgate, while Kingsport lost nearly a fifth of its grain traffic to the new railway.",
  "Nobody expected the committee to publish its findings early; however, a draft was already circulating among junior staff by Thursday evening.",
  "Please keep this summary inside the project group until the board has voted, because the jury and the exchange must hear of it together.",
];

test("P22-20 to P22-22 a screenshot of the viewer names bob", async ({
  as,
}, testInfo) => {
  test.setTimeout(240_000);
  const alice = await as("alice");
  await alice.goto("/content");
  await expect(
    alice.getByRole("heading", { name: "My content" }),
  ).toBeVisible();
  // For P22-22. Taken now: later the console shows the leak itself, which would rightly name bob.
  const other = await alice.screenshot();
  const now = Date.now();
  const title = `P22 leak ${now}`;
  const created = await api(alice, "/api/content", {
    method: "POST",
    body: {
      title,
      contentType: "text",
      text: PASSAGE.join("\n\n"),
      notBefore: new Date(now - 3_600_000).toISOString(),
      notAfter: new Date(now + 86_400_000).toISOString(),
      allowedTiers: ["D"],
      policies: [{ tier: "D", canView: true }],
      recipients: [
        { email: "bob@rudrm.test", allowedTiers: ["D"] },
        { email: "carol@rudrm.test", allowedTiers: ["D"] },
      ],
    },
  });
  expect(created.status, JSON.stringify(created.data)).toBe(200);

  const bob = await as("bob");
  await bob.goto(`/viewer/${created.data.id}`);
  await expect(bob.locator(".viewer-toolbar")).toBeVisible({ timeout: 30_000 });
  await bob.waitForTimeout(1500);
  const leak = await bob.screenshot({ path: testInfo.outputPath("leak.png") });

  await alice.goto("/admin");
  await alice.getByRole("tab", { name: "Trace a leak" }).click();
  const result = alice.getByTestId("leak-result");
  const trace = async () => {
    await alice.getByRole("button", { name: "Trace", exact: true }).click();
    await expect(result).toBeVisible({ timeout: 100_000 });
  };

  await test.step("P22-20 the whole screenshot, without saying which item", async () => {
    await alice
      .getByLabel("Picture")
      .setInputFiles({ name: "leak.png", mimeType: "image/png", buffer: leak });
    await trace();
    await shot(alice, testInfo, "leak-whole");
    await expect(result).toContainText("Shown to: ");
    await expect(result).toContainText("bob@rudrm.test");
    await expect(result).toContainText("Strong evidence");
    await expect(result).toContainText(title);
    await expect(result).toContainText(/Morse code\s*\d{7}-\d{6}: issued to/);
    await expect(result).toContainText(/Side numbers\s*\d{7}-\d{6}: issued to/);
  });

  await test.step("P22-21 a part too narrow for the visible marks, with the item", async () => {
    // Half the text column: a Morse number is wider than that.
    const box = (await bob
      .locator(".viewer-surface > div")
      .first()
      .boundingBox())!;
    const part = await bob.screenshot({
      clip: {
        x: box.x + box.width / 2 - 170,
        y: box.y,
        width: 340,
        height: Math.min(box.height, 900 - box.y),
      },
    });
    await alice
      .getByLabel("Picture")
      .setInputFiles({ name: "part.png", mimeType: "image/png", buffer: part });
    await alice.getByLabel("Item (optional)").fill(title);
    await alice.getByRole("option", { name: title }).click();
    await trace();
    await shot(alice, testInfo, "leak-part");
    await expect(result).toContainText(/Morse code\s*Not found/);
    await expect(result).toContainText("Strong evidence");
    await expect(result).toContainText("bob@rudrm.test");
  });

  await test.step("P22-22 a picture of something else names nobody", async () => {
    await alice.getByLabel("Picture").setInputFiles({
      name: "other.png",
      mimeType: "image/png",
      buffer: other,
    });
    await trace();
    await expect(result).toContainText("Nobody can be named");
  });
});
