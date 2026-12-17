import { createError, defineEventHandler, setResponseHeader } from "h3";
import type { MtlsContext } from "./mtls";
import { clientAddress } from "../utils/client-address";

// Rate limits on the routes that issue rights or keys (threat model T-16).
// A token bucket per caller and route group: RATE_LIMIT_BURST requests at
// once, refilled at RATE_LIMIT_PER_MIN. The caller is the client cert's
// fingerprint (mtls.ts sets it; Nitro runs middleware in file-name order, so
// "mtls" runs before "rate-limit"), or the remote address on the
// device-signed routes, which have no TLS client cert. Over the limit: 429
// with Retry-After. In memory, per process, like events.ts (T-12).
const BURST = Number(process.env.RATE_LIMIT_BURST ?? 60);
const PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN ?? 120);
const MAX_BUCKETS = 50_000;

/** Route group for a request, or undefined when the route isn't limited. */
function groupFor(method: string, path: string): string | undefined {
  if (method !== "POST") return undefined;
  if (path === "/api/license") return "license";
  if (path === "/api/lease") return "lease";
  if (path === "/api/share") return "share";
  if (path === "/api/clip" || path.startsWith("/api/clip/")) return "clip";
  if (path === "/api/attest" || path === "/api/attest/nonce") return "attest";
  if (path === "/api/enrol" || path === "/api/enrol/nonce") return "enrol";
  if (/^\/api\/(license|share)\/[^/]+\/revoke$/.test(path)) return "revoke";
  if (path === "/api/print-requests" || path.startsWith("/api/print-requests/")) return "print";
  if (path === "/api/extension-requests" || path.startsWith("/api/extension-requests/")) return "extension";
  return undefined;
}

type Bucket = { tokens: number; at: number };
const buckets = new Map<string, Bucket>();

/** Takes one token; returns 0 if allowed, else the seconds until one is free. */
export function take(key: string, now = Date.now()): number {
  const rate = PER_MIN / 60_000; // tokens per ms
  let b = buckets.get(key);
  if (!b) {
    if (buckets.size >= MAX_BUCKETS) {
      // Drop buckets that have refilled completely: they carry no state.
      for (const [k, v] of buckets) if (v.tokens + (now - v.at) * rate >= BURST) buckets.delete(k);
      if (buckets.size >= MAX_BUCKETS) buckets.clear();
    }
    b = { tokens: BURST, at: now };
    buckets.set(key, b);
  }
  b.tokens = Math.min(BURST, b.tokens + (now - b.at) * rate);
  b.at = now;
  if (b.tokens >= 1) {
    b.tokens -= 1;
    return 0;
  }
  return Math.max(1, Math.ceil((1 - b.tokens) / rate / 1000));
}

export default defineEventHandler((event) => {
  if (!(BURST > 0 && PER_MIN > 0)) return; // RATE_LIMIT_BURST=0 turns it off
  const method = event.node.req.method ?? "GET";
  const path = (event.node.req.url ?? "").split("?")[0].replace(/\/+$/, "");
  const group = groupFor(method, path);
  if (!group) return;
  const mtls = event.context.mtls as MtlsContext | undefined;
  const who = mtls ? `cert:${mtls.fingerprint}` : `addr:${clientAddress(event)}`;
  const wait = take(`${group}|${who}`);
  if (wait > 0) {
    event.context.rateLimitGroup = group; // counted by plugins/metrics.ts
    setResponseHeader(event, "Retry-After", String(wait));
    throw createError({ statusCode: 429, statusMessage: `too many ${group} requests; retry in ${wait} s` });
  }
});
