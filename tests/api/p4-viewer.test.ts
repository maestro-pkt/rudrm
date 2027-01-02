/**
 * @module tests/api/p4-viewer.test
 * site/verify/test-plan.md phase 4 - the server side of the Tier D viewer's page
 * protection (P4-10). The viewer's rendering itself is a browser check:
 * tests/manual/viewer-browser.mjs.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { http, lease } from "../lib/drm.mjs";
import { createContent, expectStatus, license } from "./util";

/**
 * A Content-Security-Policy as a map from directive to its values.
 * Called by: P4-10.
 */
function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...values] = d.split(/\s+/);
        return [name, values] as [string, string[]];
      }),
  );
}

/**
 * Same rule as the browser: inline scripts that execute, i.e. no src and a JS/module/importmap
 * type.
 * Called by: P4-10.
 */
function executableInlineScripts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(m[1]) || m[2].length === 0) continue;
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i
      .exec(m[1])?.[1]
      ?.toLowerCase();
    if (
      type &&
      ![
        "module",
        "importmap",
        "text/javascript",
        "application/javascript",
      ].includes(type)
    )
      continue;
    out.push(m[2]);
  }
  return out;
}

/**
 * A script's hash source, as a CSP writes it.
 * Called by: P4-10.
 */
const sha = (s: string) =>
  `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;

describe("P4 viewer page protection", () => {
  for (const [label, who, path] of [
    ["viewer page", "alice", `/viewer/${randomUUID()}`],
    ["landing page, no cert", "none", "/"],
  ] as const) {
    it(`P4-10 ${label}: CSP allows exactly the page's own inline scripts`, async () => {
      const r = await http(who, "GET", path);
      expectStatus(r, 200);
      expect(r.headers["content-type"]).toMatch(/text\/html/);
      const d = directives(String(r.headers["content-security-policy"]));
      expect(d.get("default-src")).toEqual(["'self'"]);
      expect(d.get("object-src")).toEqual(["'none'"]);
      expect(d.get("frame-ancestors")).toEqual(["'none'"]);
      expect(d.get("font-src")).toContain("data:"); // the per-lease session font

      const scriptSrc = d.get("script-src")!;
      expect(scriptSrc).not.toContain("'unsafe-inline'");
      expect(scriptSrc).not.toContain("'unsafe-eval'");
      const inline = executableInlineScripts(String(r.data));
      expect(inline.length).toBeGreaterThan(0); // Nuxt always inlines its config + import map
      const expected = new Set(["'self'", ...inline.map(sha)]);
      expect(new Set(scriptSrc)).toEqual(expected);
    });
  }

  it("P4-10 API responses get the strict CSP with no script hashes", async () => {
    const r = await http("alice", "GET", "/api/whoami");
    expectStatus(r, 200);
    expect(
      directives(String(r.headers["content-security-policy"])).get(
        "script-src",
      ),
    ).toEqual(["'self'"]);
  });
});

describe("P4 session font", () => {
  it("P4-17 the space stays U+0020 so text wraps between words; every other character is private-use", async () => {
    const content = await createContent("alice", "text-basic.json");
    const lic = await license("alice", content.id);
    expectStatus(lic, 200);
    const l: any = await lease(
      "alice",
      (lic.data as any).licenseId,
      content.segments.map((s) => s.id),
    );
    expect(l.status).toBe(200);
    const font = await http("alice", "GET", `/api/lease/${l.leaseId}/font`);
    expectStatus(font, 200);
    const map = (font.data as any).charMap as Record<string, number>;
    expect(map[" "]).toBe(0x20);
    const others = Object.entries(map).filter(([ch]) => ch !== " ");
    expect(others.length).toBe(94);
    for (const [, cp] of others)
      expect(cp >= 0xe000 && cp <= 0xf8ff).toBe(true);
    expect(new Set(others.map(([, cp]) => cp)).size).toBe(94);
  });
});
