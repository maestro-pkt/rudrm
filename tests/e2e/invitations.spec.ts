/**
 * @module tests/e2e/invitations.spec
 *
 * Inviting from an item's page, and cancelling from the admin's list (P23-66). The test stack mails
 * to a sink.
 *
 * Runs with `npm run test:e2e` in tests/.
 */
import { fixture, http } from "../lib/drm.mjs";
import { expect, test } from "./fixtures";

test("P23-66 invite from an item's page, and cancel as an administrator", async ({
  as,
}) => {
  const res = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title: `Invite check ${Date.now()}`,
      recipients: [],
    }),
  );
  expect(res.status, JSON.stringify(res.data)).toBe(200);
  const email = `ui-${Date.now()}@invite.rudrm.test`;

  const alice = await as("alice");
  await alice.goto(`/content/${res.data.id}`);
  await alice.getByLabel("Address to invite").fill(email);
  await alice.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(alice.getByText("Invitation sent")).toBeVisible();
  await expect(
    alice.getByRole("row", { name: new RegExp(email) }),
  ).toContainText("waiting");

  await alice.goto("/admin");
  await alice.getByRole("tab", { name: "Invitations" }).click();
  await alice
    .getByRole("button", { name: `Cancel the invitation to ${email}` })
    .click();
  await expect(
    alice.getByRole("row", { name: new RegExp(email) }),
  ).toContainText("cancelled");
});
