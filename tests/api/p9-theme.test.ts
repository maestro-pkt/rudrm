/**
 * @module tests/api/p9-theme.test
 * Brand and light/dark mode: what the server-rendered page carries. The toggle
 * itself and the colors are checked in a browser by
 * tests/manual/theme-browser.mjs.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { http } from "../lib/drm.mjs";

/**
 * The landing page, asked for without a certificate, and its CSP.
 * Called by: P9-100 and P9-101.
 */
const landing = async () => {
  const res = await http("none", "GET", "/");
  expect(res.status).toBe(200);
  return {
    html: String(res.data),
    csp: String(res.headers["content-security-policy"]),
  };
};

describe("brand and theme", () => {
  it("P9-100 the theme script runs before first paint and the CSP allows exactly it", async () => {
    const { html, csp } = await landing();
    const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
      .map((m) => m[1])
      .find((s) => s.includes("rudrm-theme"));
    expect(script).toBeDefined();
    expect(html.indexOf("rudrm-theme")).toBeLessThan(html.indexOf("</head>"));
    expect(csp).toContain(
      `'sha256-${createHash("sha256").update(script!, "utf8").digest("base64")}'`,
    );
    expect(csp.match(/script-src[^;]*/)![0]).not.toContain("unsafe-inline");
  });

  it("P9-101 logo, favicon and toggle need no certificate and no extra request", async () => {
    const { html } = await landing();
    expect(html).toContain('class="brand-logo');
    expect(html).toMatch(
      /<link[^>]+rel="icon"[^>]+href="data:image\/svg\+xml,/,
    );
    expect(html).toContain('data-testid="theme-toggle"');
  });
});
