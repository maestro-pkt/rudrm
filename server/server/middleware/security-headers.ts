/**
 * @module middleware/security-headers
 * Response hardening headers (threat model T-09): HSTS, X-Frame-Options, nosniff, referrer,
 * permissions and cross-origin policies; the CSP is set separately (middleware/csp.ts). API
 * responses also get no-store (T-34). The plugin security-headers.ts also applies them on the
 * request/error hooks so responses refused by earlier middleware carry them too.
 */
import { defineEventHandler, setResponseHeaders } from "h3";
import { securityHeaders } from "../utils/security-headers";

/**
 * Middleware: sets the hardening headers on every response (see utils/security-headers.ts).
 * Called by: Nitro, for each request.
 */
export default defineEventHandler((event) => {
  const path = event.node.req.url?.split("?")[0] ?? "";
  setResponseHeaders(event, securityHeaders(path));
});
