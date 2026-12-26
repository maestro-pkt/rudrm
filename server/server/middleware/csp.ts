/**
 * @module middleware/csp
 * Default strict CSP (utils/csp.ts contentSecurityPolicy) on every response.
 * Rendered HTML pages get a per-page version with their inline-script hashes
 * from server/plugins/csp-hashes.ts, which runs after this and replaces it.
 */
import { defineEventHandler, setResponseHeader } from "h3";
import { contentSecurityPolicy } from "../utils/csp";

// Default CSP on every response (API routes, assets). Rendered HTML pages get
// a per-page version with their inline-script hashes from
// server/plugins/csp-hashes.ts, which runs after this and replaces it.
/**
 * Middleware: sets the default (hash-less) CSP; rendered pages are upgraded later by
 * plugins/csp-hashes.ts.
 * Called by: Nitro, for each request.
 */
export default defineEventHandler((event) => {
  setResponseHeader(event, "Content-Security-Policy", contentSecurityPolicy());
});
