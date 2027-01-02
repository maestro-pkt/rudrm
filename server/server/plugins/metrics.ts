/**
 * @module plugins/metrics
 * Request metrics for every request (utils/metrics.ts). Recorded when the
 * response finishes, so errors thrown by middleware (401, 403, 429, ...)
 * are counted with their real status and a bounded route label.
 */
// Request metrics for every request (utils/metrics.ts). Recorded when the
// response finishes, so errors thrown by middleware (401, 403, 429, ...)
// are counted with their real status.
import { metrics, mtlsReasonLabel, routeLabel } from "../utils/metrics";

/** Registers the per-request hook. Called by: Nitro, once at server start. */
export default defineNitroPlugin((nitroApp) => {
  metrics(); // create the registry at start-up, so /metrics answers before the first request
  nitroApp.hooks.hook("request", (event) => {
    const start = process.hrtime.bigint();
    const res = event.node.res;
    res.once("finish", () => {
      const m = metrics();
      const status = res.statusCode;
      const url = event.node.req.url ?? "/";
      if (url.startsWith("/__nuxt_error")) return; // internal render, counted as its original request
      const route = routeLabel(url, status);
      const method = event.node.req.method ?? "GET";
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      m.httpRequests.inc({ route, method, status: String(status) });
      m.httpDuration.observe({ route, method }, seconds);
      if (event.context.crossSiteBlocked) m.crossSiteBlocked.inc();
      // The context flags are set by middleware/mtls.ts, cross-site.ts and rate-limit.ts as they
      // refuse.
      if (
        status === 401 &&
        !event.context.mtls &&
        event.context.mtlsRejection
      ) {
        m.mtlsRejections.inc({
          reason: mtlsReasonLabel(event.context.mtlsRejection),
        });
      }
      if (status === 429 && event.context.rateLimitGroup)
        m.rateLimited.inc({ group: event.context.rateLimitGroup });
    });
  });
});
