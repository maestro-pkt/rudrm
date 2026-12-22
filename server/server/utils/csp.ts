import { createHash } from "node:crypto";

/**
 * @module utils/csp
 * Strict Content-Security-Policy construction (plan.md §5). middleware/csp.ts
 * sets the default on every response; server/plugins/csp-hashes.ts replaces it
 * on rendered pages with per-page sha256 hashes of exactly their inline
 * scripts - no 'unsafe-inline'. Inline style and data: fonts/blobs are allowed
 * because the viewer injects a scoped style for the per-lease session font.
 */
// Strict CSP (plan.md §5: "strict CSP, with no third-party scripts").
// `scriptHashes` are the sha256 hashes of the inline scripts one rendered
// page actually contains (server/plugins/csp-hashes.ts). Nuxt's SSR output
// has an inline bootstrap script (`window.__NUXT__...config`); with plain
// `script-src 'self'` the browser refused it and the app never hydrated -
// found in the first real browser run (2026-12-08). Hashing allows exactly
// those scripts and nothing injected, unlike 'unsafe-inline'.
/**
 * Builds the CSP header value, allowing exactly `scriptHashes` as inline scripts.
 * @param scriptHashes - base64 sha256 hashes of the page's executable inline scripts (default: none).
 * @returns the `Content-Security-Policy` header value.
 */
export function contentSecurityPolicy(scriptHashes: string[] = []): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...scriptHashes.map((h) => `'sha256-${h}'`)].join(" "),
    "style-src 'self' 'unsafe-inline'", // the viewer injects scoped <style> for the session font
    "img-src 'self' blob: data:",
    "font-src 'self' data:", // the per-lease scrambled font is loaded from a data: URL
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/**
 * base64 sha256 of each executable inline <script> in `html` (external-src
 * scripts and non-executable data blocks such as JSON payloads are skipped).
 * @param html - a rendered page's HTML.
 * @returns the distinct hashes, for contentSecurityPolicy.
 */
export function inlineScriptHashes(html: string): string[] {
  const hashes = new Set<string>();
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    // Data blocks (e.g. __NUXT_DATA__ as application/json) are never executed.
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
    // Import maps count as inline script for CSP; JSON data blocks don't.
    const executable = !type || ["module", "importmap", "text/javascript", "application/javascript"].includes(type);
    if (!executable) continue;
    if (m[2].length === 0) continue;
    hashes.add(createHash("sha256").update(m[2], "utf8").digest("base64"));
  }
  return [...hashes];
}
