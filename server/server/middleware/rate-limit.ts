/**
 * @module middleware/rate-limit
 * Token-bucket rate limits (threat model T-16/T-31/T-32) on rights-issuing
 * routes and the expensive authenticated GETs (segment/font). Keyed by the
 * client cert fingerprint (mtls.ts runs first, file-name order) or, for
 * device-signed routes without a cert, the real client address
 * (utils/client-address.ts). Over-limit: 429 with Retry-After. In-memory per
 * process, like utils/events.ts; buckets are capped and refilled ones dropped.
 */
import {
  createError,
  defineEventHandler,
  getRequestHeader,
  setResponseHeader,
} from "h3";
import { requestPath } from "../utils/request-path.ts";
import type { MtlsContext } from "./mtls";
import { clientAddress } from "../utils/client-address";

// Rate limits on the routes that issue rights or keys (threat model T-16),
// plus the expensive authenticated GETs and content creation (T-31/T-32).
// A token bucket per caller and route group: burst requests at once,
// refilled per minute. The caller is the client cert's fingerprint
// (mtls.ts sets it; Nitro runs middleware in file-name order, so "mtls"
// runs before "rate-limit"), or the remote address on the device-signed
// routes, which have no TLS client cert. Over the limit: 429 with
// Retry-After. In memory, per process, like events.ts (T-12).
//
// Groups and defaults (env-overridable, 0 disables a group):
//   rights groups (license/lease/share/me-certs/clip/attest/enroll/revoke/print/
//     extension/annotation): RATE_LIMIT_BURST=60, RATE_LIMIT_PER_MIN=120 (unchanged).
//   content (POST /api/content): CONTENT_RATE_BURST=10, _PER_MIN=20.
//   segment (GET /api/segment/:id): SEGMENT_RATE_BURST=600, _PER_MIN=6000.
//   font    (GET /api/lease/:id/font): FONT_RATE_BURST=10, _PER_MIN=60.
//   trace   (POST /api/admin/leaks/trace): 10, 6 per minute, fixed.
//   invite  (POST /api/invitations): INVITE_RATE_BURST=10, _PER_MIN=6.
//   oauth   (POST /oauth/token, /oauth/revoke): a rights group.
// A service's calls are counted by grant instead of by certificate, so that one
// person's traffic doesn't throttle another's, and all of them also come out of
// the service's own total: SERVICE_RATE_BURST=600, _PER_MIN=600.
const BURST = Number(process.env.RATE_LIMIT_BURST ?? 60);
const PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN ?? 120);
const CONTENT_BURST = Number(process.env.CONTENT_RATE_BURST ?? 10);
const CONTENT_PER_MIN = Number(process.env.CONTENT_RATE_PER_MIN ?? 20);
const SEGMENT_BURST = Number(process.env.SEGMENT_RATE_BURST ?? 600);
const SEGMENT_PER_MIN = Number(process.env.SEGMENT_RATE_PER_MIN ?? 6000);
const FONT_BURST = Number(process.env.FONT_RATE_BURST ?? 10);
const FONT_PER_MIN = Number(process.env.FONT_RATE_PER_MIN ?? 60);
/** Most buckets kept in memory, so made-up callers can't grow the map without end. */
const MAX_BUCKETS = 50_000;

/** One route group's bucket limits: burst size and refill per minute (0 disables the group). */
interface GroupLimits {
  burst: number;
  perMin: number;
}

const RIGHTS: GroupLimits = { burst: BURST, perMin: PER_MIN };
const CONTENT: GroupLimits = { burst: CONTENT_BURST, perMin: CONTENT_PER_MIN };
const SEGMENT: GroupLimits = { burst: SEGMENT_BURST, perMin: SEGMENT_PER_MIN };
const FONT: GroupLimits = { burst: FONT_BURST, perMin: FONT_PER_MIN };
// Typing in a draft sends about three updates a second.
const DRAFT: GroupLimits = { burst: 120, perMin: 600 };
// Each trace is up to a minute of image work (api/admin/leaks/trace.post.ts).
const TRACE: GroupLimits = { burst: 10, perMin: 6 };
// Everything one service does, for everybody.
const SERVICE: GroupLimits = {
  burst: Number(process.env.SERVICE_RATE_BURST ?? 600),
  perMin: Number(process.env.SERVICE_RATE_PER_MIN ?? 600),
};
// Each one can send a mail.
const INVITE: GroupLimits = {
  burst: Number(process.env.INVITE_RATE_BURST ?? 10),
  perMin: Number(process.env.INVITE_RATE_PER_MIN ?? 6),
};

/**
 * Route group + limits for a request, or undefined when not limited.
 * Called by: the middleware below, and tests/unit/rate-content-sse.test.ts.
 * @param method - HTTP method.
 * @param path - request path (query already stripped by the caller).
 * @param bytes - the declared body size, which decides the group of a draft update.
 */
export function limitsFor(
  method: string,
  path: string,
  bytes?: number,
): { group: string; limits: GroupLimits } | undefined {
  const p = path.replace(/\/+$/, "");
  if (method === "POST") {
    if (p === "/oauth/token" || p === "/oauth/revoke")
      return { group: "oauth", limits: RIGHTS };
    if (p === "/api/license") return { group: "license", limits: RIGHTS };
    if (p === "/api/lease") return { group: "lease", limits: RIGHTS };
    if (p === "/api/share") return { group: "share", limits: RIGHTS };
    if (p === "/api/me/certs") return { group: "me-certs", limits: RIGHTS };
    if (p === "/api/content") return { group: "content", limits: CONTENT };
    if (p === "/api/admin/leaks/trace")
      return { group: "trace", limits: TRACE };
    if (p === "/api/drafts") return { group: "content", limits: CONTENT };
    if (p.startsWith("/api/drafts/")) {
      // Typing is cheap; a body with a picture in it (or of no declared size) is not.
      const big = p.endsWith("/updates") && !(bytes! <= 256 * 1024);
      return big
        ? { group: "content", limits: CONTENT }
        : { group: "draft", limits: DRAFT };
    }
    if (p === "/api/clip" || p.startsWith("/api/clip/"))
      return { group: "clip", limits: RIGHTS };
    if (
      p === "/api/attest" ||
      p === "/api/attest/nonce" ||
      p === "/api/attest/boot"
    )
      return { group: "attest", limits: RIGHTS };
    if (
      p === "/api/enroll" ||
      p === "/api/enroll/nonce" ||
      p === "/api/enroll/challenge"
    )
      return { group: "enroll", limits: RIGHTS };
    if (/^\/api\/(license|share)\/[^/]+\/revoke$/.test(p))
      return { group: "revoke", limits: RIGHTS };
    if (p === "/api/annotations")
      return { group: "annotation", limits: RIGHTS };
    if (p === "/api/invitations") return { group: "invite", limits: INVITE };
    if (p === "/api/groups") return { group: "groups", limits: RIGHTS };
    if (p === "/api/recipients/check")
      return { group: "recipients", limits: RIGHTS };
    if (/^\/api\/content\/[^/]+\/reading$/.test(p))
      return { group: "reading", limits: RIGHTS };
    if (p === "/api/print-requests" || p.startsWith("/api/print-requests/"))
      return { group: "print", limits: RIGHTS };
    if (
      p === "/api/extension-requests" ||
      p.startsWith("/api/extension-requests/")
    )
      return { group: "extension", limits: RIGHTS };
    return undefined;
  }
  if (method === "PUT" && /^\/api\/content\/[^/]+\/body$/.test(p))
    return { group: "content", limits: CONTENT };
  if (method === "PATCH" && /^\/api\/groups\/[^/]+$/.test(p))
    return { group: "groups", limits: RIGHTS };
  if (method === "DELETE") {
    // Deleting an item revokes its licenses and shares, like the revoke routes.
    if (/^\/api\/content\/[^/]+$/.test(p))
      return { group: "revoke", limits: RIGHTS };
    if (/^\/api\/annotations\/[^/]+$/.test(p))
      return { group: "annotation", limits: RIGHTS };
    return undefined;
  }
  if (method === "GET") {
    if (p === "/api/annotations")
      return { group: "annotation", limits: RIGHTS };
    // Expensive per-request work (T-32): segment fetch unwraps + watermarks,
    // font regenerates. Cert-keyed only (handled by caller identity below).
    if (/^\/api\/segment\/[^/]+$/.test(p))
      return { group: "segment", limits: SEGMENT };
    if (/^\/api\/lease\/[^/]+\/font$/.test(p))
      return { group: "font", limits: FONT };
  }
  return undefined;
}

/** One caller's bucket: tokens left and when it was last touched. */
type Bucket = { tokens: number; at: number };
/** Every live bucket, by `group|caller`. */
const buckets = new Map<string, Bucket>();

/**
 * Takes one token; returns 0 if allowed, else the seconds until one is free.
 * Called by: the middleware below, and tests/unit/rate-content-sse.test.ts.
 * @param key - bucket key (group|caller).
 * @param limits - the group's burst/per-minute limits.
 * @param now - current time in ms (injectable for tests).
 */
export function take(
  key: string,
  limits: GroupLimits = RIGHTS,
  now = Date.now(),
): number {
  const { burst, perMin } = limits;
  if (!(burst > 0 && perMin > 0)) return 0;
  const rate = perMin / 60_000; // tokens per ms
  let b = buckets.get(key);
  if (!b) {
    if (buckets.size >= MAX_BUCKETS) {
      // Drop buckets that have refilled completely: they carry no state.
      for (const [k, v] of buckets)
        if (v.tokens + (now - v.at) * rate >= burst) buckets.delete(k);
      // All still in use: forgetting everyone's count is better than growing without limit.
      if (buckets.size >= MAX_BUCKETS) buckets.clear();
    }
    b = { tokens: burst, at: now };
    buckets.set(key, b);
  }
  b.tokens = Math.min(burst, b.tokens + (now - b.at) * rate);
  b.at = now;
  if (b.tokens >= 1) {
    b.tokens -= 1;
    return 0;
  }
  return Math.max(1, Math.ceil((1 - b.tokens) / rate / 1000));
}

/**
 * Middleware: 429 + Retry-After when the caller's bucket for this route group is empty (see module
 * note for keying).
 * Called by: Nitro, for each request, after mtls.ts.
 */
export default defineEventHandler((event) => {
  const method = event.node.req.method ?? "GET";
  const path = requestPath(event);
  const declared = getRequestHeader(event, "content-length");
  const hit = limitsFor(
    method,
    path,
    declared === undefined ? undefined : Number(declared),
  );
  const mtls = event.context.mtls as MtlsContext | undefined;
  const via = mtls?.ownerType === "user" ? mtls.viaService : undefined;
  const service =
    via?.serviceId ??
    (mtls?.ownerType === "service" ? mtls.serviceId : undefined);
  /** Takes from one bucket, or refuses. */
  const spend = (group: string, who: string, limits: GroupLimits) => {
    const wait = take(`${group}|${who}`, limits);
    if (wait === 0) return;
    event.context.rateLimitGroup = group; // counted by plugins/metrics.ts
    setResponseHeader(event, "Retry-After", String(wait));
    throw createError({
      statusCode: 429,
      statusMessage: `too many ${group} requests; retry in ${wait} s`,
    });
  };
  if (hit) {
    const who = via
      ? `grant:${via.grantId}`
      : mtls
        ? `cert:${mtls.fingerprint}`
        : `addr:${clientAddress(event)}`;
    spend(hit.group, who, hit.limits);
  }
  if (service) spend("service", service, SERVICE);
});
