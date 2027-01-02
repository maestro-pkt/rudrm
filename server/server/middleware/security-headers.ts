/**
 * @module middleware/security-headers
 * Response hardening headers (threat model T-09): HSTS, nosniff, referrer,
 * permissions and cross-origin policies; the CSP is set separately (middleware/csp.ts). API
 * responses also get no-store (T-34): they carry lease-scoped key material
 * that must not survive on a shared machine's disk cache.
 */
import { defineEventHandler, setResponseHeaders } from "h3";

// Response hardening headers (threat model T-09). The CSP is set separately
// (csp.ts, plus per-page script hashes). HSTS is safe here: the mTLS server
// only ever speaks HTTPS.
/**
 * Middleware: sets the headers below on every response, plus no-store on /api (see module note).
 * Called by: Nitro, for each request, last of the middleware (file-name order), so not for a request
 * that an earlier one refused.
 */
export default defineEventHandler((event) => {
  const headers: Record<string, string> = {
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  // T-34: API responses carry key material (lease/font/license) scoped to a
  // lease's lifetime - never let a shared machine's disk cache retain them
  // past expiry. Scoped to /api so build assets/pages are unaffected.
  const path = event.node.req.url?.split("?")[0] ?? "";
  if (path === "/api" || path.startsWith("/api/")) {
    headers["Cache-Control"] = "no-store";
  }
  setResponseHeaders(event, headers);
});
