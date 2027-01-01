/**
 * @module utils/request-path
 * The request path as the router matches it. h3 decodes percent-escapes before routing (an encoded
 * slash stays encoded), so a middleware reading `event.node.req.url` would miss `/%61pi/share`
 * although the /api/share handler runs for it (threat model T-60).
 * mtls.ts deliberately keeps the raw URL: it grants exemptions by path, so there the raw form fails closed.
 */
import type { H3Event } from "h3";

/** The decoded request path, without the query. */
export function requestPath(event: H3Event): string {
  return event.path.split("?")[0];
}
