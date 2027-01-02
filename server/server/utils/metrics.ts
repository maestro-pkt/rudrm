/**
 * @module utils/metrics
 * Prometheus metrics (2026-12-12; site/monitor/metrics.md).
 *
 * One registry per process, kept on globalThis so server.mjs - which lives
 * outside the Nitro bundle - can serve it on its own plain-HTTP port
 * (METRICS_PORT, default 9464; never the mTLS port, and not published beyond
 * the compose network / 127.0.0.1). Labels are bounded and carry nothing
 * about people or content: no user ids, emails, fingerprints, content ids or
 * titles. Route labels have ids replaced by ":id". Scraped by Vector into
 * OpenSearch and, when the `monitoring` compose profile runs, directly by
 * Prometheus (deploy/monitoring/); recorded by server/plugins/metrics.ts and
 * timed() here, served by server.mjs.
 */
import client from "prom-client";

/** The metric set type (ReturnType of the factory below). */
type Metrics = ReturnType<typeof create>;
const KEY = "__rudrmMetrics";

/**
 * Creates the full registry: HTTP counters/histograms, op timings/errors, audit events, and
 * security counters.
 * Called by: metrics(), once.
 */
function create() {
  const registry = new client.Registry();
  client.collectDefaultMetrics({ register: registry, prefix: "rudrm_" });

  const httpRequests = new client.Counter({
    name: "rudrm_http_requests_total",
    help: "HTTP requests by route group, method and status",
    labelNames: ["route", "method", "status"] as const,
    registers: [registry],
  });
  const httpDuration = new client.Histogram({
    name: "rudrm_http_request_duration_seconds",
    help: "HTTP request duration by route group and method",
    labelNames: ["route", "method"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const opDuration = new client.Histogram({
    name: "rudrm_op_duration_seconds",
    help: "Duration of expensive server operations (crypto, watermark, font, object store, audit)",
    labelNames: ["op"] as const,
    buckets: [
      0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5,
    ],
    registers: [registry],
  });
  const opErrors = new client.Counter({
    name: "rudrm_op_errors_total",
    help: "Expensive operations that threw",
    labelNames: ["op"] as const,
    registers: [registry],
  });
  const auditEvents = new client.Counter({
    name: "rudrm_audit_events_total",
    help: "Audit log appends by event type (licenses, leases, shares, revocations, extensions, ...)",
    labelNames: ["type"] as const,
    registers: [registry],
  });
  const mtlsRejections = new client.Counter({
    name: "rudrm_mtls_rejections_total",
    help: "Requests refused by mtls.ts, by reason",
    labelNames: ["reason"] as const,
    registers: [registry],
  });
  const rateLimited = new client.Counter({
    name: "rudrm_rate_limited_total",
    help: "Requests refused with 429, by route group",
    labelNames: ["group"] as const,
    registers: [registry],
  });
  const crossSiteBlocked = new client.Counter({
    name: "rudrm_cross_site_blocked_total",
    help: "State-changing requests refused as cross-site (threat model T-21)",
    registers: [registry],
  });
  const sseConnections = new client.Gauge({
    name: "rudrm_sse_connections",
    help: "Open /api/events streams",
    registers: [registry],
  });
  const ssePushes = new client.Counter({
    name: "rudrm_sse_events_total",
    help: "Events pushed to open /api/events streams, by type",
    labelNames: ["type"] as const,
    registers: [registry],
  });
  return {
    registry,
    httpRequests,
    httpDuration,
    opDuration,
    opErrors,
    auditEvents,
    mtlsRejections,
    rateLimited,
    crossSiteBlocked,
    sseConnections,
    ssePushes,
  };
}

/**
 * The process-wide registry (created on first use; shared with server.mjs via globalThis).
 * Called by: timed() here, appendAudit() in utils/audit.ts, api/events.get.ts and
 * plugins/metrics.ts.
 * @returns the registry and each metric.
 */
export function metrics(): Metrics {
  const g = globalThis as unknown as Record<string, Metrics | undefined>;
  return (g[KEY] ??= create());
}

/**
 * Time a synchronous or async operation under rudrm_op_duration_seconds{op}.
 * Called by: the crypto, KMS, object store, font, watermark and audit utilities.
 * @param op - bounded operation name (no ids/labels with personal data).
 * @param fn - the operation; sync throws and async rejections also count as op errors.
 * @returns whatever `fn` returns; a promise settles the same way, after the timer has stopped.
 */
export function timed<T>(op: string, fn: () => T): T {
  const m = metrics();
  const end = m.opDuration.startTimer({ op });
  let result: T;
  try {
    result = fn();
  } catch (e) {
    end();
    m.opErrors.inc({ op });
    throw e;
  }
  if (result instanceof Promise) {
    return result.then(
      (v) => (end(), v),
      (e) => {
        end();
        m.opErrors.inc({ op });
        throw e;
      },
    ) as T;
  }
  end();
  return result;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * A bounded route label: ids become ":id", pages and assets are grouped.
 * Called by: plugins/metrics.ts, for each finished request.
 * @param url - the request URL (query dropped).
 * @param status - the response status (404s collapse to "unmatched" so probes can't mint labels).
 */
export function routeLabel(url: string, status: number): string {
  const path = url.split("?")[0].replace(/\/+$/, "") || "/";
  if (path.startsWith("/_nuxt/")) return "asset";
  if (!path.startsWith("/api/")) return "page";
  if (status === 404) return "unmatched"; // probes would otherwise mint labels
  return path.replace(UUID, ":id").replace(/\/\d+(?=\/|$)/g, "/:n");
}

/**
 * mtls.ts reasons, with the variable tail dropped.
 * Called by: plugins/metrics.ts.
 * @param reason - a rejection reason from middleware/mtls.ts.
 */
export function mtlsReasonLabel(reason: string): string {
  return reason.startsWith("client certificate not trusted")
    ? "client certificate not trusted"
    : reason;
}
