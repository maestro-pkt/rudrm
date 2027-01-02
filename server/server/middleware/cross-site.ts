/**
 * @module middleware/cross-site
 * Cross-site request forgery defense (threat model T-21): the client cert is
 * an ambient credential like a cookie, so every state-changing /api request
 * must be same-origin (Sec-Fetch-Site/Origin) with a JSON body. Runs before
 * mtls.ts (file-name order), so refused requests cost no cert lookup.
 * rudrm-agent/scripts send neither browser header and always JSON, so they pass.
 */
import { createError, defineEventHandler, getRequestHeader } from "h3";
import { requestPath } from "../utils/request-path.ts";

// Cross-site request forgery (threat model T-21, 2026-12-12). The client
// certificate is an ambient credential: the browser presents it to this
// origin by itself, like a cookie - silently once AutoSelectCertificateForUrls
// is set - so a page on any other site could make a signed-in person's
// browser POST here. A plain HTML form needs no CORS preflight, and h3's
// readBody turns a form-encoded body into an object, so a hostile page made
// bob share a whole Tier E item with someone else (tests/manual/csrf-browser.mjs).
//
// For every state-changing /api request (anything but GET/HEAD/OPTIONS):
//   1. Sec-Fetch-Site, when the browser sends it, must be same-origin (or
//      "none": typed by the user, never a page).
//   2. Origin, when sent, must be this server's own origin ("null" too is
//      refused: sandboxed frames and data: pages send it).
//   3. A body must be JSON. Forms can only send form-encoded, multipart or
//      text/plain without a preflight; application/json from another origin
//      needs one, and this server answers no CORS preflight.
// rudrm-agent (reqwest) and the test client send neither Origin nor
// Sec-Fetch-Site, and always JSON, so they pass; the protected viewer is
// same-origin. Runs before mtls.ts (Nitro orders middleware by file name),
// so a refused request costs no lookup.
/** Methods that never change state and skip the cross-site checks. */
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Why a request is refused as cross-site, or undefined if it passes (see module note).
 * Called by: the middleware below.
 * @param method - HTTP method.
 * @param path - request path (query already stripped by the caller).
 * @param headers - secFetchSite/origin/host/contentType/contentLength, as sent.
 * @returns the refusal's text; the middleware answers 415 for the body-type one, else 403.
 */
export function crossSiteReason(
  method: string,
  path: string,
  headers: {
    secFetchSite?: string;
    origin?: string;
    host?: string;
    contentType?: string;
    contentLength?: string;
  },
): string | undefined {
  if (SAFE.has(method) || !path.startsWith("/api/")) return undefined;
  const site = headers.secFetchSite?.toLowerCase();
  if (site && site !== "same-origin" && site !== "none")
    return `cross-site request refused (Sec-Fetch-Site: ${site})`;
  if (headers.origin !== undefined) {
    let host: string | undefined;
    try {
      host =
        headers.origin === "null" ? undefined : new URL(headers.origin).host;
    } catch {}
    if (!host || host !== headers.host)
      return "cross-site request refused (Origin doesn't match)";
  }
  const length = Number(headers.contentLength ?? 0);
  if (length > 0) {
    const type = (headers.contentType ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json")
      return "request bodies must be application/json";
  }
  return undefined;
}

/**
 * Middleware: refuses a state-changing /api request that crossSiteReason() objects to (403, or 415 for
 * a non-JSON body). Runs before mtls.ts.
 * Called by: Nitro, for each request.
 */
export default defineEventHandler((event) => {
  const method = event.node.req.method ?? "GET";
  const path = requestPath(event);
  const reason = crossSiteReason(method, path, {
    secFetchSite: getRequestHeader(event, "sec-fetch-site"),
    origin: getRequestHeader(event, "origin"),
    host: getRequestHeader(event, "host"),
    contentType: getRequestHeader(event, "content-type"),
    contentLength: getRequestHeader(event, "content-length"),
  });
  if (!reason) return;
  // Counted by plugins/metrics.ts.
  event.context.crossSiteBlocked = true;
  throw createError({
    statusCode: reason.startsWith("request bodies") ? 415 : 403,
    statusMessage: reason,
  });
});
