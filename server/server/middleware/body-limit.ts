/**
 * @module middleware/body-limit
 * Request size limits (threat model T-03): refuses oversize or
 * Content-Length-less (chunked) bodies before any route buffers them, since
 * h3's readBody has no cap. Default 1 MB; POST /api/content allows 48 MB
 * (documents with embedded images). Answers 413/411 with the size.
 */
import { createError, defineEventHandler, setResponseHeader } from "h3";
import { requestPath } from "../utils/request-path.ts";

// Request size limits (threat model T-03). h3's readBody buffers the whole
// body with no cap, so before this a 200 MB POST to any route sat in memory
// before the route could reject it. Every client this system has (browsers'
// fetch, the test client, rudrm-agent's reqwest) sends Content-Length, so a
// body without one (chunked) is refused rather than counted while streaming.
const MB = 1024 * 1024;
/** Limit for every route not in LIMITS. */
const DEFAULT_LIMIT = 1 * MB;
// POST /api/content carries documents with embedded images (document.ts
// allows 40 MB of HTML; base64 JSON adds a little).
// A leak trace carries one picture of up to 20 MB, as base64 (utils/leak-trace.ts).
const LIMITS: Record<string, number> = {
  "POST /api/content": 48 * MB,
  "POST /api/admin/leaks/trace": 28 * MB,
};

/**
 * Middleware: refuses a body with no Content-Length (411) or over its route limit (413). No-op for
 * GET/HEAD/OPTIONS.
 * Called by: Nitro, for each request, first of the middleware (file-name order).
 */
export default defineEventHandler((event) => {
  const method = event.node.req.method ?? "GET";
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const path = requestPath(event).replace(/\/+$/, "");
  // A draft update can carry a picture.
  const draft =
    method === "POST" && /^\/api\/drafts\/[^/]+\/updates$/.test(path);
  const limit = draft
    ? 48 * MB
    : (LIMITS[`${method} ${path}`] ?? DEFAULT_LIMIT);
  const headers = event.node.req.headers;
  if (headers["transfer-encoding"]) {
    throw createError({
      statusCode: 411,
      statusMessage: "send the body with a Content-Length",
    });
  }
  const length = Number(headers["content-length"] ?? 0);
  if (!Number.isFinite(length) || length < 0) {
    throw createError({ statusCode: 400, statusMessage: "bad Content-Length" });
  }
  if (length > limit) {
    // The body is refused unread, so the connection can't be used for another request.
    setResponseHeader(event, "Connection", "close");
    throw createError({
      statusCode: 413,
      statusMessage: `request body over ${Math.round(limit / MB)} MB`,
    });
  }
});
