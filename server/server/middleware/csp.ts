import { defineEventHandler, setResponseHeader } from "h3";
import { contentSecurityPolicy } from "../utils/csp";

// Default CSP on every response (API routes, assets). Rendered HTML pages get
// a per-page version with their inline-script hashes from
// server/plugins/csp-hashes.ts, which runs after this and replaces it.
export default defineEventHandler((event) => {
  setResponseHeader(event, "Content-Security-Policy", contentSecurityPolicy());
});
