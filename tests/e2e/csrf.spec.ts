/**
 * @module tests/e2e/csrf.spec
 *
 * Cross-site request forgery check (threat model T-21, site/verify/test-plan.md
 * P9-50/P9-51), in real Chrome/Edge through Playwright's clientCertificates.
 * The browser presents the client certificate to the RUDRM origin on its
 * own, like a cookie, so a page on another origin can make it send requests.
 * This serves a hostile page on http://127.0.0.1:<port> that auto-submits an
 * ordinary form (form-encoded, a "simple" request with no CORS preflight) to
 * POST /api/share as bob. Passing means the server refused it (403) and no
 * share was created. Needs the stack up and seeded, and docker on PATH.
 *
 * Runs with `npm run test:e2e` in tests/.
 */
import { createServer, type Server } from "node:http";
import { fixture, http, emails } from "../lib/drm.mjs";
import { expect, ORIGIN, psql, test } from "./fixtures";

/** The hostile site's server; module scope so that afterEach can close it even if the test fails. */
let site: Server | undefined;
test.afterEach(
  () => new Promise<void>((done) => (site ? site.close(() => done()) : done())),
);

test("P9-51 a cross-site form POST to /api/share is refused", async ({
  as,
}) => {
  // An item addressed to bob on E and D; its E policy allows sharing the whole item.
  const made = await http(
    "alice",
    "POST",
    "/api/content",
    fixture("text-basic.json", {
      title: `CSRF check ${Date.now()}`,
      recipients: [{ email: emails.bob(), allowedTiers: ["E", "D"] }],
    }),
  );
  expect(made.status, `create: ${JSON.stringify(made.data)}`).toBe(200);
  const contentId: string = made.data.id;

  // application/x-www-form-urlencoded is a "simple" request (no CORS preflight),
  // and h3's readBody turns it into an object. range is left out, so the share
  // is the whole item.
  const fields = {
    contentId,
    sharedToEmail: emails.carol(),
    tier: "E",
    contextNote: "forged",
  };
  /** Escape a value for a double-quoted HTML attribute. Called by: the hostile page's template below. */
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const html = `<!doctype html><title>Nothing to see</title>
<iframe name="sink" id="sink"></iframe>
<form id="f" method="POST" action="${ORIGIN}/api/share" target="sink">
${Object.entries(fields)
  .map(([k, v]) => `  <input type="hidden" name="${k}" value="${esc(v)}">`)
  .join("\n")}
</form>
<script>document.getElementById("f").submit()</script>`;
  site = createServer((_, res) =>
    res.writeHead(200, { "content-type": "text/html" }).end(html),
  );
  await new Promise<void>((r) => site!.listen(0, "127.0.0.1", r));
  const evil = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;

  const tab = await as("bob", { quiet: true });
  const response = tab.waitForResponse((r) => r.url().endsWith("/api/share"), {
    timeout: 15_000,
  });
  await tab.goto(evil);
  expect((await response).status(), `POST /api/share from ${evil}`).toBe(403);

  const forged = Number(
    psql(
      `select count(*) from shares where content_id = '${contentId}' and context_note = 'forged'`,
    ),
  );
  expect(forged, "forged shares created").toBe(0);
});
