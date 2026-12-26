#!/usr/bin/env python3
"""Writes the Grafana dashboards in grafana/dashboards/ (site/monitor/metrics.md).

Edit this file, not the JSON: `python deploy/monitoring/build-dashboards.py`. If Grafana
doesn't pick the files up (Windows bind mounts), POST /api/admin/provisioning/dashboards/reload.
Metric names come from server/utils/metrics.ts, postgres_exporter and Vector. The audit and log
dashboard lives in OpenSearch Dashboards (deploy/logging/opensearch/build-saved-objects.py).

Run by: a developer, by hand; the JSON files it writes are committed, and Grafana loads them at start.

The expressions are PromQL, Prometheus's query language: rate(x[5m]) is a counter's rise per second over
5 minutes, increase() its whole rise, `sum by (label)` adds up per value of a label, and `or vector(0)`
shows 0 instead of "no data". In a legend, {{name}} is filled in with that label's value. In this
file's f-strings, {{ and }} stand for one brace each.
"""
import json
from pathlib import Path

OUT = Path(__file__).parent / "grafana" / "dashboards"
# The data source, by the uid in grafana/provisioning/datasources/prometheus.yml.
DS = {"type": "prometheus", "uid": "rudrm-prom"}


class Board:
    """One dashboard being put together: add rows and panels in order, then write() it.

    Grafana's page is a grid 24 units wide. Panels go left to right and wrap onto a new line, so the
    caller only gives sizes. Used by: this script, below, once per dashboard.
    """

    def __init__(self, uid, title, description, ds=DS, time_from="now-6h"):
        """Start an empty dashboard. uid: its id and file name. time_from: the period first shown."""
        self.uid, self.title, self.description = uid, title, description
        self.ds, self.time_from = ds, time_from
        self.panels, self.y, self.x, self.row_h, self.next_id = [], 0, 0, 0, 1

    def _place(self, w, h):
        """The grid position for the next panel, w wide and h high. Called by: _panel()."""
        if self.x + w > 24:
            self.x, self.y, self.row_h = 0, self.y + self.row_h, 0
        pos = {"x": self.x, "y": self.y, "w": w, "h": h}
        self.x += w
        self.row_h = max(self.row_h, h)
        return pos

    def row(self, title):
        """Start a titled section on a new line. Called by: this script, below."""
        if self.x:
            self.x, self.y, self.row_h = 0, self.y + self.row_h, 0
        self.panels.append({"type": "row", "title": title, "id": self.next_id, "collapsed": False,
                            "gridPos": {"x": 0, "y": self.y, "w": 24, "h": 1}, "panels": []})
        self.next_id += 1
        self.y += 1

    def _panel(self, kind, title, targets, w, h, unit, description, extra=None):
        """Add one panel. Called by: stat(), ts() and table().

        kind: Grafana's panel type. targets: (query, legend) pairs. unit: Grafana's name for the unit.
        extra: more panel settings; a dictionary is merged into the setting of that name (one level
        deep), anything else replaces it.
        """
        p = {
            "type": kind, "title": title, "id": self.next_id, "datasource": self.ds,
            "description": description, "gridPos": self._place(w, h),
            # refId names the queries A, B, C...: 65 is the letter A.
            "targets": [{"datasource": self.ds, "expr": e, "legendFormat": l, "refId": chr(65 + i)}
                        for i, (e, l) in enumerate(targets)],
            "fieldConfig": {"defaults": {"unit": unit}, "overrides": []},
            "options": {},
        }
        self.next_id += 1
        if extra:
            for k, v in extra.items():
                if isinstance(v, dict) and k in p:
                    p[k].update(v)
                else:
                    p[k] = v
        self.panels.append(p)

    def _instant(self, expr, fmt=None):
        """A query for the present value only, not a series over time. Called by: stat() and table()."""
        t = {"datasource": self.ds, "expr": expr, "refId": "A", "instant": True}
        if fmt:
            t["format"] = fmt
        return t

    def stat(self, title, expr, unit="short", description="", w=4, h=4, thresholds=None, instant=False):
        """Add a panel with one big number. Called by: this script, below.

        thresholds: (value, color) pairs, lowest first; the number is green below the first.
        """
        steps = [{"color": "green", "value": None}] + [
            {"color": c, "value": v} for v, c in (thresholds or [])]
        self._panel("stat", title, [(expr, "")], w, h, unit, description, {
            "fieldConfig": {"defaults": {"unit": unit, "thresholds": {"mode": "absolute", "steps": steps},
                                         "color": {"mode": "thresholds"}}, "overrides": []},
            "options": {"reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False},
                        "colorMode": "value", "graphMode": "none" if instant else "area", "textMode": "auto"},
            **({"targets": [self._instant(expr)]} if instant else {}),
        })

    def ts(self, title, targets, unit="short", description="", w=12, h=8, stack=False, bars=False, step=None):
        """Add a chart over time. Called by: this script, below.

        targets: (query, legend) pairs. stack: draw the series on top of each other. step: the time
        between points, such as "1m"; Grafana chooses when it is None.
        """
        self._panel("timeseries", title, targets, w, h, unit, description, {
            "fieldConfig": {"defaults": {"unit": unit, "custom": {
                "drawStyle": "bars" if bars else "line", "lineWidth": 1,
                "fillOpacity": 80 if bars else (10 if stack else 0),
                "stacking": {"mode": "normal" if stack else "none", "group": "A"},
                "showPoints": "never", "spanNulls": True}}, "overrides": []},
            "options": {"legend": {"displayMode": "table", "placement": "bottom", "calcs": ["mean", "max"]},
                        "tooltip": {"mode": "multi", "sort": "desc"}},
        })
        if step:
            for t in self.panels[-1]["targets"]:
                t["step"] = step
            self.panels[-1]["interval"] = step

    def table(self, title, expr, description="", w=12, h=8, unit="short", rename=None):
        """Add a table with a row per result, highest count first. Called by: this script, below.

        rename: new titles for columns, by their present name.
        """
        value = "Value"
        self._panel("table", title, [(expr, "")], w, h, unit, description, {
            "targets": [self._instant(expr, "table")],
            "transformations": [{"id": "organize", "options": {
                "excludeByName": {"Time": True}, "renameByName": {value: "Count", **(rename or {})}}}],
            "options": {"showHeader": True, "sortBy": [{"displayName": "Count", "desc": True}]},
        })

    def write(self):
        """Save the dashboard as <uid>.json. Called by: this script, after each dashboard's panels."""
        board = {
            "uid": self.uid, "title": self.title, "description": self.description,
            "tags": ["rudrm"], "timezone": "browser", "schemaVersion": 39, "version": 1,
            "refresh": "30s", "time": {"from": self.time_from, "to": "now"},
            "panels": self.panels, "templating": {"list": []}, "annotations": {"list": []},
            "editable": False,
        }
        OUT.mkdir(parents=True, exist_ok=True)
        (OUT / f"{self.uid}.json").write_text(json.dumps(board, indent=2) + "\n", encoding="utf-8")


# The period rate() looks back over; Grafana picks one that suits the zoom and the scrape interval.
R = "[$__rate_interval]"


def q(quantile, metric, by="", where=""):
    """The PromQL for a percentile of a histogram metric; quantile 0.95 is the 95th.

    Prometheus stores a histogram as counts of values up to each limit, labelled `le`.
    by: a label to split by. where: a filter inside the braces.
    Called by: this script, below.
    """
    sel = f"{{{where}}}" if where else ""
    group = f"le{', ' + by if by else ''}"
    return f"histogram_quantile({quantile}, sum by ({group}) (rate({metric}_bucket{sel}{R})))"


# --- Overview --------------------------------------------------------------
b = Board("rudrm-overview", "RUDRM - Overview", "Traffic, errors, latency and the health of the single server process.")
b.row("Now")
b.stat("Requests / s", f"sum(rate(rudrm_http_requests_total{R}))", "reqps")
b.stat("Server errors (5xx) / s", f'sum(rate(rudrm_http_requests_total{{status=~"5.."}}{R})) or vector(0)', "reqps",
       thresholds=[(0.01, "orange"), (0.05, "red")])
b.stat("Lease p95", q(0.95, "rudrm_http_request_duration_seconds", where='route="/api/lease"'), "s",
       "95th percentile time of POST /api/lease (license checks, KMS unwrap, ML-KEM, audit).", thresholds=[(0.5, "orange"), (1, "red")])
b.stat("Open viewers (SSE)", "sum(rudrm_sse_connections)", "short", "Open /api/events streams: viewers and console pages.")
b.stat("Event loop p99 lag", "max(rudrm_nodejs_eventloop_lag_p99_seconds)", "s",
       "One process does everything (threat model T-12). Lag means it is saturated.", thresholds=[(0.05, "orange"), (0.2, "red")])
b.stat("Leases granted (1 h)", 'sum(increase(rudrm_audit_events_total{type="lease.granted"}[1h])) or vector(0)', "short")
b.row("Traffic")
b.ts("Requests by status class", [(f'sum by (class) (label_replace(sum by (status) (rate(rudrm_http_requests_total{R})), "class", "${{1}}xx", "status", "(.).."))', "{{class}}")],
     "reqps", stack=True)
b.ts("Latency by route (p95)", [(q(0.95, "rudrm_http_request_duration_seconds", "route", 'route=~"/api/.*"'), "{{route}}")], "s")
b.ts("Refusals: 401 / 403 / 429 by route", [(f'sum by (route, status) (rate(rudrm_http_requests_total{{status=~"401|403|429"}}{R}))', "{{status}} {{route}}")], "reqps")
b.table("Busiest routes (last hour)", 'topk(15, sum by (route, method) (increase(rudrm_http_requests_total{route=~"/api/.*"}[1h])))')
b.row("Process")
b.ts("CPU", [(f"rate(rudrm_process_cpu_user_seconds_total{R})", "user"), (f"rate(rudrm_process_cpu_system_seconds_total{R})", "system")], "percentunit")
b.ts("Memory", [("rudrm_process_resident_memory_bytes", "resident"), ("rudrm_nodejs_heap_size_used_bytes", "heap used"),
                ("rudrm_nodejs_external_memory_bytes", "external (buffers, sharp)")], "bytes")
b.ts("Event loop lag", [("rudrm_nodejs_eventloop_lag_p50_seconds", "p50"), ("rudrm_nodejs_eventloop_lag_p99_seconds", "p99")], "s")
b.ts("Garbage collection time", [(f"sum by (kind) (rate(rudrm_nodejs_gc_duration_seconds_sum{R}))", "{{kind}}")], "percentunit")
b.row("Audit and log shipping to OpenSearch")
b.ts("Audit events: audited vs shipped vs stored", [
    (f"sum(rate(rudrm_audit_events_total{R})) * 60", "audited (server)"),
    (f'sum(rate(vector_component_received_events_total{{component_id="audit_in"}}{R})) * 60', "received by Vector"),
    (f'sum(rate(vector_component_sent_events_total{{component_id="opensearch_audit"}}{R})) * 60', "written to OpenSearch")],
     "short", "Per minute. The three lines should overlap; the shipper polls every 2 s. "
              "Empty when the opensearch profile isn't running.", w=12)
b.ts("Shipping errors and drops", [
    (f'sum by (component_id) (increase(vector_component_errors_total{R})) or vector(0)', "errors {{component_id}}"),
    (f'sum by (component_id) (increase(vector_buffer_discarded_events_total{R})) or vector(0)', "dropped {{component_id}}"),
    ('sum by (component_id) (vector_buffer_size_events{component_id=~"opensearch_.*"})', "waiting {{component_id}}")],
     "short", "Waiting events pile up while OpenSearch is down; past 20,000 per sink they're dropped (Postgres keeps the audit log).", w=12)
b.write()

# --- Crypto & pipeline -----------------------------------------------------
b = Board("rudrm-pipeline", "RUDRM - Crypto & content pipeline",
          "Time spent in each expensive step: post-quantum crypto, the KMS, watermarking, the per-session font, the object store and the audit chain.")
b.row("Latency per operation")
b.ts("p95 by operation", [(q(0.95, "rudrm_op_duration_seconds", "op"), "{{op}}")], "s", w=24, h=9,
     description="mldsa_sign: licenses, clip grants, attestation tokens. mlkem_encapsulate + kms_unwrap: every lease. "
                 "watermark: every image tile served. font_generate: every viewer session. audit_append includes the chain-lock wait.")
b.ts("p50 by operation", [(q(0.5, "rudrm_op_duration_seconds", "op"), "{{op}}")], "s")
b.ts("Operations / s", [(f"sum by (op) (rate(rudrm_op_duration_seconds_count{R}))", "{{op}}")], "ops")
b.row("Hot spots")
b.ts("Session font generation", [(q(0.5, "rudrm_op_duration_seconds", where='op="font_generate"'), "p50"),
                                  (q(0.95, "rudrm_op_duration_seconds", where='op="font_generate"'), "p95")], "s",
     "opentype.js + WOFF2 on the event loop, once per lease. The likeliest CPU hot spot under load.", w=8)
b.ts("Image watermarking", [(q(0.5, "rudrm_op_duration_seconds", where='op="watermark"'), "p50"),
                            (q(0.95, "rudrm_op_duration_seconds", where='op="watermark"'), "p95")], "s", w=8)
b.ts("Audit chain lock wait", [(q(0.5, "rudrm_op_duration_seconds", where='op="audit_lock_wait"'), "p50"),
                               (q(0.95, "rudrm_op_duration_seconds", where='op="audit_lock_wait"'), "p95")], "s",
     "Every audited action takes one Postgres advisory lock, so appends are serial. Rising waits mean contention.", w=8)
b.ts("Object store", [(q(0.95, "rudrm_op_duration_seconds", where='op="s3_get"'), "get p95"),
                      (q(0.95, "rudrm_op_duration_seconds", where='op="s3_put"'), "put p95")], "s", w=8)
b.ts("Post-quantum crypto", [(q(0.95, "rudrm_op_duration_seconds", where='op="mldsa_sign"'), "ML-DSA sign p95"),
                             (q(0.95, "rudrm_op_duration_seconds", where='op="mldsa_verify"'), "ML-DSA verify p95"),
                             (q(0.95, "rudrm_op_duration_seconds", where='op="mlkem_encapsulate"'), "ML-KEM encapsulate p95")], "s", w=8)
b.ts("Operation errors", [(f"sum by (op) (increase(rudrm_op_errors_total[5m]))", "{{op}}")], "short", w=8)
b.row("What the system is doing")
b.ts("Audited events / min", [(f"sum by (type) (rate(rudrm_audit_events_total{R})) * 60", "{{type}}")], "short", w=24, h=9, stack=True)
b.write()

# --- Security signals ------------------------------------------------------
b = Board("rudrm-security", "RUDRM - Security signals",
          "Refused requests and access changes. Counts only: who did what is in the audit log (Admin -> Audit log).")
b.row("Now (last hour)")
b.stat("Cross-site requests refused", "sum(increase(rudrm_cross_site_blocked_total[1h])) or vector(0)", "short",
       "Threat model T-21. Any value here means a page on another site tried to act as a signed-in person.", thresholds=[(1, "red")])
b.stat("Certificate refusals", "sum(increase(rudrm_mtls_rejections_total[1h])) or vector(0)", "short", thresholds=[(10, "orange")])
b.stat("Rate limited", "sum(increase(rudrm_rate_limited_total[1h])) or vector(0)", "short", thresholds=[(1, "orange")])
b.stat("Licenses revoked", 'sum(increase(rudrm_audit_events_total{type="license.revoked"}[1h])) or vector(0)', "short")
b.stat("Shares revoked", 'sum(increase(rudrm_audit_events_total{type="share.revoked"}[1h])) or vector(0)', "short")
b.stat("403 refusals", 'sum(increase(rudrm_http_requests_total{status="403"}[1h])) or vector(0)', "short",
       "Requests for content, tiers or ranges the caller doesn't have. A burst from one person can be probing.")
b.row("Refusals over time")
b.ts("Certificate refusals by reason", [(f"sum by (reason) (rate(rudrm_mtls_rejections_total{R}))", "{{reason}}")], "reqps")
b.ts("Rate limited by route group", [(f"sum by (group) (rate(rudrm_rate_limited_total{R}))", "{{group}}")], "reqps")
b.ts("403 by route", [(f'sum by (route) (rate(rudrm_http_requests_total{{status="403"}}{R}))', "{{route}}")], "reqps")
b.ts("Cross-site requests refused", [(f"sum(rate(rudrm_cross_site_blocked_total{R}))", "refused")], "reqps")
b.row("Access changes")
b.ts("Grants", [(f'sum by (type) (rate(rudrm_audit_events_total{{type=~"license.granted|share.created|clip.granted|clip.redeemed|device.attested"}}{R})) * 60', "{{type}}")],
     "short", "Per minute.")
b.ts("Revocations and extensions", [(f'sum by (type) (rate(rudrm_audit_events_total{{type=~".*revoked|extension.*|user.removed"}}{R})) * 60', "{{type}}")],
     "short", "Per minute.")
b.ts("Events pushed to open viewers", [(f"sum by (type) (rate(rudrm_sse_events_total{R})) * 60", "{{type}}")], "short",
     "revoke wipes open viewers; extension-* refreshes the console.")
b.ts("People and certificates", [(f'sum by (type) (increase(rudrm_audit_events_total{{type=~"user.*"}}[1h]))', "{{type}}")], "short")
b.write()

# --- Postgres ---------------------------------------------------------------
b = Board("rudrm-postgres", "RUDRM - Postgres", "From postgres_exporter.")
b.stat("Up", 'max(pg_up)', "short", thresholds=[])
b.stat("Connections", 'sum(pg_stat_database_numbackends{datname="drm"})', "short")
b.stat("Database size", 'max(pg_database_size_bytes{datname="drm"})', "bytes")
b.stat("Deadlocks (1 h)", 'sum(increase(pg_stat_database_deadlocks{datname="drm"}[1h])) or vector(0)', "short", thresholds=[(1, "red")])
b.stat("Cache hit ratio", 'sum(rate(pg_stat_database_blks_hit{datname="drm"}[5m])) / (sum(rate(pg_stat_database_blks_hit{datname="drm"}[5m])) + sum(rate(pg_stat_database_blks_read{datname="drm"}[5m])))',
       "percentunit")
b.stat("Rollbacks / s", f'sum(rate(pg_stat_database_xact_rollback{{datname="drm"}}{R}))', "ops",
       "Audited actions that fail roll back their whole transaction (T-13).")
b.ts("Transactions / s", [(f'sum(rate(pg_stat_database_xact_commit{{datname="drm"}}{R}))', "commit"),
                          (f'sum(rate(pg_stat_database_xact_rollback{{datname="drm"}}{R}))', "rollback")], "ops")
b.ts("Locks by mode", [('sum by (mode) (pg_locks_count{datname="drm"})', "{{mode}}")], "short",
     "Advisory locks are the audit chain's serialization (utils/audit.ts).")
b.ts("Rows touched / s", [(f'sum(rate(pg_stat_database_tup_inserted{{datname="drm"}}{R}))', "inserted"),
                          (f'sum(rate(pg_stat_database_tup_updated{{datname="drm"}}{R}))', "updated"),
                          (f'sum(rate(pg_stat_database_tup_fetched{{datname="drm"}}{R}))', "fetched")], "ops")
b.ts("Connections by state", [('sum by (state) (pg_stat_activity_count{datname="drm"})', "{{state}}")], "short")
b.write()


print(f"wrote {len(list(OUT.glob('*.json')))} dashboards to {OUT}")
