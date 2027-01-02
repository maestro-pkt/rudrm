/**
 * @module utils/security-headers
 * Response hardening headers applied to every response (threat model T-09). The CSP is built
 * separately (utils/csp.ts). HSTS includes subdomains: the mTLS server only ever speaks HTTPS.
 */
export function securityHeaders(path: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  // T-34: API responses carry key material (lease/font/license) scoped to a lease's lifetime -
  // never let a shared machine's disk cache retain them past expiry. Scoped to /api so build
  // assets/pages are unaffected.
  if (path === "/api" || path.startsWith("/api/")) {
    headers["Cache-Control"] = "no-store";
  }
  return headers;
}
