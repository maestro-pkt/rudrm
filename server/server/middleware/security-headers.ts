import { defineEventHandler, setResponseHeaders } from "h3";

// Response hardening headers (threat model T-09). The CSP is set separately
// (csp.ts, plus per-page script hashes). HSTS is safe here: the mTLS server
// only ever speaks HTTPS.
export default defineEventHandler((event) => {
  setResponseHeaders(event, {
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
});
