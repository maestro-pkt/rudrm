/**
 * @module tests/api/p9-cross-site.test
 * site/verify/test-plan.md P9-50 (threat model T-21, 2026-12-12): state-changing
 * requests from another site are refused. The browser presents the client
 * certificate to this origin by itself, so before this a plain HTML form on
 * any site could make a signed-in person share, clip or revoke.
 * P9-52: the Prometheus endpoint answers, counts, and carries no personal data.
 * (P9-51, the same attack from a real browser page: tests/manual/csrf-browser.mjs.)
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { http, SERVER, emails, PKI_USER_DOMAIN } from "../lib/drm.mjs";
import { createContent, expectStatus, psql, scrapeArgs } from "./util";

/** alice's item. bob has Tier E on it, which may share all of it. */
let item: Awaited<ReturnType<typeof createContent>>;
/** The app's own origin, as a browser sends it. */
const ORIGIN = `https://${SERVER.host}`;
/**
 * The metrics port isn't published to the host (deploy/docker-compose.yml);
 * read it from inside the server container. DRM_METRICS (a URL) overrides,
 * e.g. a local server without METRICS_TLS_DIR: http://127.0.0.1:9464/metrics.
 */
const METRICS = process.env.DRM_METRICS;
/**
 * GET from the metrics port, from a container on the metrics network with a scraper's certificate.
 * Called by: get().
 */
function inContainer(path: string): { status: number; text: string } {
  const out = execFileSync("docker", scrapeArgs(path), {
    encoding: "utf8",
    env: { ...process.env, MSYS_NO_PATHCONV: "1" },
    maxBuffer: 1 << 24,
  });
  const nl = out.lastIndexOf("\n");
  return { status: Number(out.slice(nl + 1)), text: out.slice(0, nl) };
}
/**
 * GET from the metrics port, directly when DRM_METRICS says where.
 * Called by: scrape() and P9-52.
 */
async function get(path: string) {
  if (!METRICS) return inContainer(path);
  const res = await fetch(new URL(path, METRICS));
  return { status: res.status, text: await res.text() };
}

/**
 * The share that the attack tries to make.
 * Called by: P9-50 and P9-52.
 */
const shareBody = () => ({
  contentId: item.id,
  sharedToEmail: emails.carol(),
  tier: "E",
  contextNote: "P9-50",
});
/**
 * How many shares the item has.
 * Called by: P9-50.
 */
const shares = () =>
  Number(psql(`select count(*) from shares where content_id = '${item.id}'`));

/**
 * The metrics, in Prometheus' text format.
 * Called by: P9-52.
 */
async function scrape(): Promise<string> {
  const res = await get("/metrics");
  expect(res.status).toBe(200);
  return res.text;
}
/**
 * The value of one series, or 0 when it hasn't counted yet.
 * Called by: P9-52.
 *
 * @param line - its name and labels, exactly as written.
 */
const counter = (text: string, line: string) => {
  const hit = text.split("\n").find((l) => l.startsWith(line + " "));
  return hit ? Number(hit.slice(line.length + 1)) : 0;
};

describe("P9 cross-site requests (T-21)", () => {
  beforeAll(async () => {
    // bob on E and D; E allows sharing the whole item - the case the attack used.
    item = await createContent("alice", "text-basic.json", {
      title: `P9-50 cross-site ${Date.now()}`,
      recipients: [{ email: emails.bob(), allowedTiers: ["E", "D"] }],
    });
  });

  it("P9-50 a form post from another site is refused, whatever its encoding, and nothing is created", async () => {
    const form = new URLSearchParams(shareBody()).toString();
    expectStatus(
      await http("bob", "POST", "/api/share", form, {
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "http://evil.example",
          "sec-fetch-site": "cross-site",
        },
      }),
      403,
      "cross-site request refused",
    );
    // A browser that sends only Origin (older engines, some redirects).
    expectStatus(
      await http("bob", "POST", "/api/share", shareBody(), {
        headers: { origin: "http://evil.example" },
      }),
      403,
      "Origin doesn't match",
    );
    // Sandboxed frames and data: pages send Origin: null.
    expectStatus(
      await http("bob", "POST", "/api/share", shareBody(), {
        headers: { origin: "null" },
      }),
      403,
    );
    // A sibling subdomain is same-site but not same-origin.
    expectStatus(
      await http("bob", "POST", "/api/share", shareBody(), {
        headers: { "sec-fetch-site": "same-site" },
      }),
      403,
    );
    // Without any browser header, a form body still isn't accepted.
    expectStatus(
      await http("bob", "POST", "/api/share", form, {
        headers: { "content-type": "application/x-www-form-urlencoded" },
      }),
      415,
    );
    expectStatus(
      await http("bob", "POST", "/api/share", JSON.stringify(shareBody()), {
        headers: { "content-type": "text/plain" },
      }),
      415,
    );
    expect(shares()).toBe(0);
  });

  it("P9-134 a percent-encoded path is checked like the plain one (T-60)", async () => {
    const res = await http("bob", "POST", "/%61pi/share", shareBody(), {
      headers: { origin: "https://evil.example" },
    });
    expectStatus(res, 403);
    expect(shares()).toBe(0);
  });

  it("P9-50 the app's own pages, rudrm-agent and reads still work", async () => {
    // Read-only requests aren't affected by a cross-site header.
    expectStatus(
      await http("bob", "GET", `/api/content/${item.id}`, undefined, {
        headers: { "sec-fetch-site": "cross-site" },
      }),
      200,
    );
    // The browser's same-origin fetch.
    expectStatus(
      await http(
        "bob",
        "POST",
        "/api/share",
        { ...shareBody(), sharedToEmail: emails.carol() },
        {
          headers: { origin: ORIGIN, "sec-fetch-site": "same-origin" },
        },
      ),
      200,
    );
    // rudrm-agent / scripts: JSON with no browser headers.
    expectStatus(
      await http("alice", "POST", "/api/license", {
        contentId: item.id,
        tier: "D",
      }),
      200,
    );
    // A typed URL ("none") isn't a page acting for someone.
    expectStatus(
      await http(
        "alice",
        "POST",
        "/api/license",
        { contentId: item.id, tier: "D" },
        { headers: { "sec-fetch-site": "none" } },
      ),
      200,
    );
    expect(shares()).toBe(1);
  });

  it("P9-52 /metrics counts requests and refusals, and holds no people or content ids", async () => {
    const before = await scrape();
    const blockedBefore = counter(before, "rudrm_cross_site_blocked_total");
    const sharesBefore = counter(
      before,
      'rudrm_http_requests_total{route="/api/share",method="POST",status="403"}',
    );
    expectStatus(
      await http("bob", "POST", "/api/share", shareBody(), {
        headers: { "sec-fetch-site": "cross-site" },
      }),
      403,
    );
    expectStatus(await http("none", "GET", "/api/content/received"), 401);

    const after = await scrape();
    expect(counter(after, "rudrm_cross_site_blocked_total")).toBe(
      blockedBefore + 1,
    );
    expect(
      counter(
        after,
        'rudrm_http_requests_total{route="/api/share",method="POST",status="403"}',
      ),
    ).toBe(sharesBefore + 1);
    expect(after).toMatch(
      /rudrm_mtls_rejections_total\{reason="client certificate required"\} \d+/,
    );
    expect(after).toMatch(
      /rudrm_op_duration_seconds_count\{op="mldsa_sign"\} \d+/,
    );
    expect(after).toMatch(
      /rudrm_audit_events_total\{type="license.granted"\} \d+/,
    );
    expect(after).toMatch(/rudrm_nodejs_eventloop_lag_p99_seconds/);
    // Ids become ":id" in route labels; no emails, fingerprints or titles anywhere.
    expect(after).toContain('route="/api/content/:id"');
    expect(after).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
    expect(after).not.toContain(`@${PKI_USER_DOMAIN}`);
    expect(after).not.toContain("P9-50");
    // Only /metrics, only GET.
    expect((await get("/")).status).toBe(404);
  });
});
