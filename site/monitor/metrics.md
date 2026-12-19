# Metrics and alerts

Metrics, logs, the audit log and alerts all live in **OpenSearch** (the `opensearch` profile; see
[Logs and audit events](#logs-and-audit-events) for the store itself). Vector scrapes the
server's metrics endpoint every 30 s and writes each sample to `rudrm-metrics-YYYY.MM.DD`; the
alerts are OpenSearch Alerting monitors over those samples. Prometheus, Grafana and
postgres-exporter were removed on 2026-12-12 so there is one place to look.

## Start it (dev)

```powershell
cd deploy
docker compose --profile pki --profile opensearch up -d
# http://127.0.0.1:5601  admin / $env:OPENSEARCH_ADMIN_PASSWORD (default Rudrm-Dev-2026)
# Dashboards -> "RUDRM - Server metrics"; Alerting -> the "RUDRM - ..." monitors
```

**RUDRM - Server metrics** (dashboard) shows:

- requests per second by route, method and status, and 5xx per second by route;
- average time per route and per expensive step: ML-DSA sign and verify, ML-KEM encapsulation,
  KMS wrap/unwrap, watermarking, session-font generation, object store, audit append and
  audit-lock wait;
- audited events per second by type;
- security signals: certificate refusals by reason, cross-site refusals (T-21), rate limiting by
  route group;
- event-loop lag, heap and resident memory, open viewers and pushes;
- log shipping: Vector's sent events and errors per component.

Durations are **averages**: Vector keeps a histogram's count and sum, not its buckets, so there
are no percentiles. Postgres internals (connections, locks, cache hits) aren't collected any
more; use `pg_stat_*` views directly if you need them.

**Alerting monitors** (`logging/opensearch/build-monitors.py` writes them; every 1 to 5 minutes):

| Monitor | Fires when |
|---|---|
| server not answering | no sample from the server for 3 minutes |
| server errors | more than 15 5xx responses in 5 minutes |
| slow leases | `/api/lease` averages over 1 s for 10 minutes |
| event loop lag | p99 lag over 200 ms throughout 5 minutes (T-12) |
| audit lock contention | audit appends wait over 250 ms on average for the chain lock |
| cross-site attempts | any cross-site refusal in 15 minutes (T-21) |
| revoked certificate in use | more than 5 revoked-certificate refusals in 15 minutes |
| rate limiting | more than 20 rate-limited requests in one route group in 10 minutes |
| audit appends failing | any failed audit append in 10 minutes (T-13) |
| audit not shipped | more than 10 audited events not delivered to `rudrm-audit` in 15 minutes |
| log shipping errors | any Vector error writing to OpenSearch or accepting audit events |
| lease burst, audit chain link break | (audit-based, [Logs and audit events](#logs-and-audit-events)) |

Counters arrive cumulative, so a monitor takes last minus first per series over its window (just
the last value if the server restarted in between). The monitors have **no actions** yet: add an
email, Slack or webhook channel under Notifications and attach it to the triggers.

To change the dashboard, edit `logging/opensearch/build-saved-objects.py`; for the monitors,
`build-monitors.py`. Run the script, then
`docker compose --profile opensearch run --rm opensearch-init`. Metrics are kept 7 days (ISM
policy `rudrm-metrics-7d`).

## What the server exposes

- `server.mjs` serves `GET /metrics` on its own plain-HTTP port, `METRICS_PORT` (default 9464;
  `0` turns it off), never on the mTLS port.
- In compose it isn't published. Vector scrapes `nuxt-mtls:9464` over the compose network.
- Metric names start with `rudrm_`:

  | Metric | What it is |
  |---|---|
  | `http_requests_total` / `http_request_duration_seconds` | Requests by route, method and status |
  | `op_duration_seconds{op}` | Timings of the expensive steps |
  | `audit_events_total{type}` | Audit appends by event type |
  | `mtls_rejections_total{reason}`, `rate_limited_total{group}`, `cross_site_blocked_total` | Refusals |
  | `sse_connections`, `sse_events_total` | Live streams |
  | `nodejs_*`, `process_*` | Node runtime |

**Labels never identify people or content**: no user ids, emails, fingerprints, content ids or
titles. Route ids are replaced by `:id`. Who did what stays in the audit log (Admin → Audit log),
where access is controlled. Keep it that way if you add metrics: monitoring systems are usually
read by more people than the audit log.

## Production

- **Keep it self-hosted.** Metrics describe how the system is used.
- **Vector** scrapes `server:9464` over a private network. In the hardware setup, add more
  `prometheus_scrape` endpoints (or Vector's `host_metrics` source) for:
  - the HSM vendor's exporter, if there is one;
  - the host itself;
  - your object store's metrics.
- **OpenSearch Dashboards** sits behind the organization's SSO (OpenID Connect or SAML in the
  security plugin), not the built-in admin password, and the monitors get a notification channel.
- If you already run Prometheus, scrape `:9464` with it as well; the endpoint is standard.
- **Logs and the audit log** go to OpenSearch ([Logs and audit events](#logs-and-audit-events)).
  The audit log in Postgres stays the source of truth: check the hash chain
  (`/api/admin/audit/verify`) before trusting a copy.
- **Not yet instrumented:**
  - `rudrm-agent`: no metrics endpoint. Use the Windows event log and Windows Performance Recorder
    for now.
  - The Office add-ins: watch Office's own add-in load-time and resiliency reports.
  - The browser viewer.

---
