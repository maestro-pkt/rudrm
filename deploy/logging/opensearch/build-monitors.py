#!/usr/bin/env python3
"""Writes monitors/metrics-*.json: the server and log-shipping alerts, as OpenSearch Alerting
query monitors over the rudrm-metrics-* indices (Vector scrapes the server's Prometheus
endpoint every 30 s; deploy/logging/vector.yaml). They replace the Prometheus rules the
monitoring profile used to hold. Run it after editing, then re-run opensearch-init:

    python deploy/logging/opensearch/build-monitors.py

Counters arrive cumulative, so "how many in the window" is last - first per series (or just
last if the counter went down: the server restarted). Histograms carry only count and sum, so
the latency monitors compare an average, where the Prometheus rules used a 95th percentile.

Inputs: none at runtime - every monitor is defined in code below. Outputs:
one monitors/metrics-<slug>.json per monitor (written by monitor()), which
opensearch/init.sh creates in Alerting. Run with `python` (not python3) on
Windows. Caveat: write_text() is used without newline="\\n", so a Windows
run writes CRLF line endings into the JSON - OpenSearch parses that fine,
but the diff will show every line changed; regenerate on Linux if a clean
diff matters. (build-saved-objects.py pins newline="\\n" because its ndjson
is imported line-by-line.)

Run by: a developer, by hand; the JSON files it writes are committed. Terms: a monitor is a search
that OpenSearch repeats on a schedule, with a trigger, a condition that raises the alert. Painless is
OpenSearch's small script language for such conditions. An aggregation is a figure computed over the
documents found, such as a count per group (a "bucket"). A series is one metric with one set of labels.
"""
import json
from pathlib import Path

OUT = Path(__file__).parent / "monitors"
# Alerting numbers its severities, 1 being the worst.
SEVERITY = {"critical": "1", "warning": "2", "info": "3"}

# Painless: the increase of every series in an aggregation, summed. `field` is value, count or sum.
INC = """
double inc(def buckets, String field) {
  double t = 0;
  for (def b : buckets) {
    double first = b.first.hits.hits[0]._source[field];
    double last = b.last.hits.hits[0]._source[field];
    t += last >= first ? last - first : last;
  }
  return t;
}
"""


def window(minutes):
    """Time-range filter clause: the last `minutes` before {{period_end}} (Alerting's placeholder).

    Called by: counter(), average() and the monitors below.
    """
    return {"range": {"timestamp": {"gte": "{{period_end}}||-%dm" % minutes, "lte": "{{period_end}}",
                                    "format": "epoch_millis"}}}


def by_series(fields):
    """Per-series first/last top_hits aggregation over the `series` keyword.

    The INC Painless script reads ctx...aggregations.s.buckets, whose first
    and last hits give each series' earliest and latest sample in the window
    - that pair is what makes an increase computable from cumulative counters.
    `fields` are the document fields the script needs.
    Called by: counter(), average() and the monitors below.
    """
    # The first (asc) or last (desc) document of a series in the window.
    edge = lambda order: {"top_hits": {"size": 1, "sort": [{"timestamp": {"order": order}}],
                                       "_source": {"includes": fields}}}
    return {"terms": {"field": "series", "size": 1000},
            "aggs": {"first": edge("asc"), "last": edge("desc")}}


def terms(**kv):
    """One match clause per label filter (e.g. name="rudrm_http_requests_total"), as a filter list.

    `**kv` collects the named arguments into a dictionary.
    Called by: counter() and average().
    """
    return [{"term": {k: v}} for k, v in kv.items()]


def monitor(slug, name, every, filters, aggs, condition, trigger, severity):
    """Write one query-level monitor JSON: schedule, search input, one trigger.

    `condition` is Painless run against the search result; severity maps to
    Alerting's "1".."3". Actions are empty - firing is recorded by Alerting,
    notification wiring lives outside these generated files.

    slug: the file name's ending. name: the title. every: minutes between runs. filters: which
    documents to look at. aggs: what to compute. trigger: the alert's text.
    Called by: counter(), average() and the monitors below.
    """
    doc = {
        "type": "monitor", "monitor_type": "query_level_monitor", "name": f"RUDRM - {name}",
        "enabled": True, "schedule": {"period": {"interval": every, "unit": "MINUTES"}},
        "inputs": [{"search": {"indices": ["rudrm-metrics-*"], "query": {
            "size": 0, "query": {"bool": {"filter": filters}}, "aggs": aggs}}}],
        "triggers": [{"name": trigger, "severity": SEVERITY[severity],
                      "condition": {"script": {"lang": "painless", "source": condition.strip()}},
                      "actions": []}],
    }
    (OUT / f"metrics-{slug}.json").write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")


def counter(slug, title, minutes, threshold, trigger, severity, **labels):
    """Fires when a counter (summed over its series) rose by more than `threshold` in the window.

    `labels` choose the series, as in terms(). Called by: this script, below.
    """
    monitor(slug, title, 5, [*terms(**labels), window(minutes)], {"s": by_series(["value"])},
            INC + "return inc(ctx.results[0].aggregations.s.buckets, 'value') > %s;" % threshold,
            trigger, severity)


def average(slug, title, minutes, threshold, trigger, severity, **labels):
    """Fires when a histogram's average over the window (increase of sum / increase of count)
    is above `threshold` seconds.

    `labels` choose the series, as in terms(). Called by: this script, below.
    """
    monitor(slug, title, 5, [*terms(**labels), window(minutes)], {"s": by_series(["count", "sum"])},
            INC + """
def b = ctx.results[0].aggregations.s.buckets;
double n = inc(b, 'count');
return n > 0 && inc(b, 'sum') / n > %s;""" % threshold, trigger, severity)


# Start clean, so that a monitor removed from this script doesn't live on as a file. The audit-based
# monitors (other names) are written by hand and stay.
OUT.mkdir(exist_ok=True)
for old in OUT.glob("metrics-*.json"):
    old.unlink()

# No sample from the server for 3 minutes: it's down, or Vector can't reach it. Fires all the
# time if you run only the plain-HTTP `nuxt` dev server, as the Prometheus rule did.
monitor("server-down", "server not answering", 1,
        [{"prefix": {"name": "rudrm_"}}, window(3)], {},
        "return ctx.results[0].hits.total.value == 0;",
        "No metrics from the RUDRM server for 3 minutes", "critical")

monitor("server-errors", "server errors", 5,
        [{"term": {"name": "rudrm_http_requests_total"}}, {"prefix": {"status": "5"}}, window(5)],
        {"s": by_series(["value"])},
        INC + "return inc(ctx.results[0].aggregations.s.buckets, 'value') > 15;",
        "More than 15 server errors (5xx) in 5 minutes", "warning")

average("slow-leases", "slow leases", 10, 1, "Leases took over 1 s on average for 10 minutes",
        "warning", name="rudrm_http_request_duration_seconds", route="/api/lease")

monitor("event-loop-lag", "event loop lag", 5,
        [{"term": {"name": "rudrm_nodejs_eventloop_lag_p99_seconds"}}, window(5)],
        {"low": {"min": {"field": "value"}}, "n": {"value_count": {"field": "value"}}},
        "def a = ctx.results[0].aggregations; return a.n.value > 0 && a.low.value > 0.2;",
        "Event loop p99 lag over 200 ms for 5 minutes: the single server process is saturated (T-12)",
        "warning")

average("audit-lock", "audit lock contention", 10, 0.25,
        "Audit appends waited over 250 ms on average for the chain lock", "warning",
        name="rudrm_op_duration_seconds", op="audit_lock_wait")

counter("cross-site", "cross-site attempts", 15, 0,
        "Cross-site requests were refused (T-21): someone may be trying CSRF against RUDRM users",
        "warning", name="rudrm_cross_site_blocked_total")

counter("revoked-cert", "revoked certificate in use", 15, 5,
        "A revoked client certificate keeps being presented", "warning",
        name="rudrm_mtls_rejections_total", reason="client certificate revoked")

monitor("rate-limiting", "rate limiting", 5,
        [{"term": {"name": "rudrm_rate_limited_total"}}, window(10)],
        {"g": {"terms": {"field": "group", "size": 50}, "aggs": {"s": by_series(["value"])}}},
        INC + """
for (def g : ctx.results[0].aggregations.g.buckets) {
  if (inc(g.s.buckets, 'value') > 20) { return true; }
}
return false;""",
        "Callers were rate limited more than 20 times in 10 minutes in one route group", "info")

counter("audit-failing", "audit appends failing", 10, 0,
        "Audit appends are failing: audited actions are being refused (T-13)", "critical",
        name="rudrm_op_errors_total", op="audit_append")

# Audit events the server counted vs events Vector delivered to rudrm-audit. Postgres still has
# them; audit-shipper resends from its cursor once the path works again.
monitor("audit-not-shipped", "audit not shipped", 5,
        [{"terms": {"name": ["rudrm_audit_events_total", "vector_component_sent_events_total"]}}, window(15)],
        {"made": {"filter": {"term": {"name": "rudrm_audit_events_total"}}, "aggs": {"s": by_series(["value"])}},
         "sent": {"filter": {"term": {"component_id": "opensearch_audit"}}, "aggs": {"s": by_series(["value"])}}},
        INC + """
def a = ctx.results[0].aggregations;
return inc(a.made.s.buckets, 'value') - inc(a.sent.s.buckets, 'value') > 10;""",
        "Audit events are not reaching OpenSearch (audit-shipper, Vector or OpenSearch is failing)",
        "warning")

monitor("shipping-errors", "log shipping errors", 5,
        [{"term": {"name": "vector_component_errors_total"}},
         {"terms": {"component_id": ["opensearch_audit", "opensearch_logs", "opensearch_metrics", "audit_in"]}},
         window(10)],
        {"s": by_series(["value"])},
        INC + "return inc(ctx.results[0].aggregations.s.buckets, 'value') > 0;",
        "Vector is failing to write to OpenSearch or to accept audit events", "warning")

print(f"wrote {len(list(OUT.glob('metrics-*.json')))} monitors to {OUT}")
