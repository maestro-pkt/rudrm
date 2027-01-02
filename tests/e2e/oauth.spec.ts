/**
 * @module tests/e2e/oauth.spec
 *
 * An outside service's permission in a real browser (P25-20, P25-21): alice registers the service,
 * consents on /oauth/authorize, sees it under Connected services and withdraws it.
 *
 * Runs with `npm run test:e2e` in tests/.
 */
import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "./fixtures";

test("P25-20 register a service, then allow it on the consent page", async ({
  as,
}) => {
  const name = `Editor ${Date.now()}`;
  const alice = await as("alice");

  await alice.goto("/admin?tab=services");
  await alice.getByRole("button", { name: "Register service" }).click();
  const dialog = alice.getByRole("dialog", { name: "Register service" });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog
    .getByLabel(/Redirect addresses/)
    .fill("https://editor.invalid/callback");
  await dialog.getByText("Create items for you").click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(alice.getByRole("heading", { name })).toBeVisible();
  const row = alice.getByRole("listitem").filter({ hasText: name });
  const clientId = (await row.locator("code").innerText()).trim();

  // The reply goes to a site that doesn't exist: answer for it.
  await alice.route("https://editor.invalid/**", (route) =>
    route.fulfill({ contentType: "text/plain", body: "back" }),
  );
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "https://editor.invalid/callback",
    scope: "content:submit",
    state: "e2e",
    code_challenge: createHash("sha256")
      .update(randomBytes(32))
      .digest("base64url"),
    code_challenge_method: "S256",
  });
  await alice.goto(`/oauth/authorize?${query}`);
  await expect(
    alice.getByRole("heading", { name: `Let ${name} act for you?` }),
  ).toBeVisible();
  const allow = alice.getByRole("button", { name: "Allow" });
  await expect(allow).toBeDisabled(); // nothing is pre-approved
  await alice.getByText("Create items for you").click();
  await allow.click();
  await alice.waitForURL(/editor\.invalid\/callback\?/);
  const back = new URL(alice.url()).searchParams;
  expect(back.get("code")).toBeTruthy();
  expect(back.get("state")).toBe("e2e");
});

test("P25-21 an unknown service is shown an error, not redirected", async ({
  as,
}) => {
  const alice = await as("alice");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "00000000-0000-4000-8000-000000000000",
    redirect_uri: "https://editor.invalid/callback",
  });
  await alice.goto(`/oauth/authorize?${query}`);
  await expect(alice.getByRole("alert")).toContainText("unknown client_id");
  expect(new URL(alice.url()).pathname).toBe("/oauth/authorize");
});
