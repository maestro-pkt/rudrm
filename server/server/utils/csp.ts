import { createHash } from "node:crypto";

/**
 * @module utils/csp
 * Strict Content-Security-Policy construction (plan.md §5). middleware/csp.ts
 * sets the default on every response; server/plugins/csp-hashes.ts replaces it
 * on rendered pages with per-page sha256 hashes of exactly their inline
 * scripts - no 'unsafe-inline'. Without them the browser refuses Nuxt's inline
 * bootstrap script and the app never hydrates. Inline style and data: fonts/blobs are allowed
 * because the viewer injects a scoped style for the per-lease session font.
 */

/**
 * Builds the CSP header value, allowing exactly `scriptHashes` as inline scripts.
 * Called by: middleware/csp.ts (no hashes) and plugins/csp-hashes.ts (with them).
 * @param scriptHashes - base64 sha256 hashes of the page's executable inline scripts (default: none).
 * @returns the `Content-Security-Policy` header value.
 */
export function contentSecurityPolicy(scriptHashes: string[] = []): string {
  // Origins of an optional analytics script (plugins/analytics.ts), separated by spaces. Unset: none.
  const extra = (process.env.ANALYTICS_ORIGINS ?? "")
    .split(/\s+/)
    .filter((origin) => /^(https|wss):\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin))
    .map((origin) => ` ${origin}`)
    .join("");
  return [
    "default-src 'self'",
    ["script-src 'self'", ...scriptHashes.map((h) => `'sha256-${h}'`)].join(
      " ",
    ) + extra,
    "style-src 'self' 'unsafe-inline'", // the viewer injects scoped <style> for the session font
    "img-src 'self' blob: data:",
    "font-src 'self' data:", // the per-lease scrambled font is loaded from a data: URL
    `connect-src 'self'${extra}`,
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
 * Called by: plugins/csp-hashes.ts, for each rendered page.
 * @param html - a rendered page's HTML.
 * @returns the distinct hashes, for contentSecurityPolicy.
 */
export function inlineScriptHashes(html: string): string[] {
  const hashes = new Set<string>();
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    // Data blocks (e.g. __NUXT_DATA__ as application/json) are never executed.
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i
      .exec(attrs)?.[1]
      ?.toLowerCase();
    // Import maps count as inline script for CSP; JSON data blocks don't.
    const executable =
      !type ||
      [
        "module",
        "importmap",
        "text/javascript",
        "application/javascript",
      ].includes(type);
    if (!executable) continue;
    if (m[2].length === 0) continue;
    hashes.add(createHash("sha256").update(m[2], "utf8").digest("base64"));
  }
  return [...hashes];
}
