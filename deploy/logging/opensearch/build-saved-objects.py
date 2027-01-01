#!/usr/bin/env python3
"""Writes saved-objects.ndjson: the OpenSearch Dashboards index patterns, visualizations,
saved searches and three dashboards, "RUDRM - Audit & logs", "RUDRM - Usage" and "RUDRM - Server metrics".
init.sh imports it.

Edit this file, not the ndjson: `python deploy/logging/opensearch/build-saved-objects.py`, then
re-run the init container (`docker compose --profile opensearch up opensearch-init`).
Fields come from deploy/logging/audit-shipper.sh, vector.yaml and template-*.json. The metrics
dashboard replaces the Grafana dashboards removed on 2026-12-12; Postgres internals are not
collected any more (no postgres-exporter).

Inputs: none at runtime - index names, field names and panels are defined
in code below (fields must match audit-shipper.sh, vector.yaml and the
template-*.json mappings). Output: saved-objects.ndjson beside this file,
one JSON object per line, imported by init.sh with overwrite.
Caveats: (1) the file is written with newline="\\n" - without it, Python on
Windows writes CRLF and the ndjson import/diff both suffer (the same trap
that breaks a CRLF shell script with "set: illegal option -"); (2) every
index pattern MUST carry "fields": "[]" (see index_pattern) or TSVB and
Timeline fail to parse it; (3) `visState`, `panelsJSON` etc. are JSON strings
inside JSON - json.dumps handles the nesting, hand-editing the ndjson does not.
Run with `python`:  python deploy/logging/opensearch/build-saved-objects.py
"""
import json
from pathlib import Path

OUT = Path(__file__).parent / "saved-objects.ndjson"
AUDIT, LOGS, METRICS = "rudrm-audit", "rudrm-logs", "rudrm-metrics"
objects = []


def index_pattern(oid, title):
    """Append an index-pattern object. "fields": "[]" is mandatory (see module docstring)."""
    objects.append({"type": "index-pattern", "id": oid,
                    # "fields" must be present (TSVB and Timeline JSON.parse it, and fail on a missing
                    # one); Dashboards fills the real list in when the pattern is first used.
                    "attributes": {"title": title, "timeFieldName": "timestamp", "fields": "[]"}, "references": []})


index_pattern(AUDIT, "rudrm-audit*")
index_pattern(LOGS, "rudrm-logs-*")
index_pattern(METRICS, "rudrm-metrics-*")


def search_source(index, query=""):
    """kibanaSavedObjectMeta block pointing a visualization/search at an index pattern."""
    return {"searchSourceJSON": json.dumps({
        "query": {"query": query, "language": "kuery"}, "filter": [],
        "indexRefName": "kibanaSavedObjectMeta.searchSourceJSON.index"})}


def ref(index):
    """The single index-pattern reference every vis/search object carries."""
    return [{"name": "kibanaSavedObjectMeta.searchSourceJSON.index", "type": "index-pattern", "id": index}]


def count(label=None):
    """Aggregation id "1": a plain count metric, optionally labelled."""
    return {"id": "1", "enabled": True, "type": "count", "schema": "metric",
            "params": {"customLabel": label} if label else {}}


def terms(aid, field, schema, size=10, label=None, order="desc"):
    """Terms bucket aggregation (group/split schema); orderBy "1" sorts by the count metric."""
    return {"id": aid, "enabled": True, "type": "terms", "schema": schema,
            "params": {"field": field, "size": size, "order": order, "orderBy": "1",
                       "otherBucket": False, "missingBucket": False, "customLabel": label or field}}


def date_hist(aid="2"):
    """Date-histogram segment aggregation over timestamp with auto interval."""
    return {"id": aid, "enabled": True, "type": "date_histogram", "schema": "segment",
            "params": {"field": "timestamp", "interval": "auto", "min_doc_count": 1, "extended_bounds": {}}}


def vis(oid, title, vtype, aggs, params=None, index=AUDIT, query="", description=""):
    """Append a visualization object; visState is JSON-in-JSON (json.dumps). Returns its id."""
    objects.append({
        "type": "visualization", "id": oid,
        "attributes": {
            "title": title, "description": description, "version": 1, "uiStateJSON": "{}",
            "visState": json.dumps({"title": title, "type": vtype, "aggs": aggs,
                                    "params": {"type": vtype, **(params or {})}}),
            "kibanaSavedObjectMeta": search_source(index, query),
        },
        "references": ref(index),
    })
    return oid


def metric(oid, title, query="", index=AUDIT, label="Count", agg=None):
    """Big-number visualization over one aggregation (count by default)."""
    return vis(oid, title, "metric", [agg or count(label)], {
        "addTooltip": True, "addLegend": False,
        "metric": {"percentageMode": False, "useRanges": False, "colorSchema": "Green to Red",
                   "metricColorMode": "None", "colorsRange": [{"from": 0, "to": 10000}],
                   "labels": {"show": True}, "invertColors": False,
                   "style": {"bgFill": "#000", "bgColor": False, "labelColor": False, "subText": "", "fontSize": 48}},
    }, index, query)


def table(oid, title, buckets, query="", per_page=10, description=""):
    """Table visualization: count metric plus the given bucket aggregations as columns."""
    return vis(oid, title, "table", [count("Count"), *buckets],
               {"perPage": per_page, "showPartialRows": False, "showMetricsAtAllLevels": False,
                "sort": {"columnIndex": None, "direction": None}, "showTotal": False, "totalFunc": "sum",
                "percentageCol": ""}, query=query, description=description)


def bars(oid, title, aggs, index=AUDIT, query="", stacked=True, legend=True, description=""):
    """Stacked (or grouped) histogram visualization over the given aggregations."""
    return vis(oid, title, "histogram", aggs, {
        "addTooltip": True, "addLegend": legend, "legendPosition": "right", "times": [], "addTimeMarker": False,
        "seriesParams": [{"show": True, "type": "histogram", "mode": "stacked" if stacked else "normal",
                          "data": {"label": "Count", "id": "1"}, "valueAxis": "ValueAxis-1",
                          "drawLinesBetweenPoints": True, "lineWidth": 2, "showCircles": True}],
    }, index, query, description)


def saved_search(oid, title, index, columns, query=""):
    """Append a Discover saved search over `index`, newest timestamp first."""
    objects.append({
        "type": "search", "id": oid,
        "attributes": {"title": title, "description": "", "hits": 0, "version": 1,
                       "columns": columns, "sort": [["timestamp", "desc"]],
                       "kibanaSavedObjectMeta": search_source(index, query)},
        "references": ref(index),
    })
    return oid


# --- audit and logs ---------------------------------------------------------------
panels = [  # (object id, type, width, height) on a 48-column grid, laid out left to right
    (metric("rudrm-m-events", "Audited events"), "visualization", 8, 7),
    (metric("rudrm-m-people", "People active", agg={
        "id": "1", "enabled": True, "type": "cardinality", "schema": "metric",
        "params": {"field": "actor_email", "customLabel": "People"}}), "visualization", 8, 7),
    (metric("rudrm-m-shares", "Shares created", 'event_type:"share.created"', label="Shares"), "visualization", 8, 7),
    (metric("rudrm-m-revoked", "Licenses revoked", 'event_type:"license.revoked"', label="Revoked"), "visualization", 8, 7),
    (metric("rudrm-m-chain", "Chain link breaks", "chain_ok:false", label="Breaks"), "visualization", 8, 7),
    (metric("rudrm-m-errors", "Server error lines", "level:error", LOGS, label="Error lines"), "visualization", 8, 7),

    (bars("rudrm-v-by-type", "Audited events by type", [count(), date_hist(), terms("3", "event_type", "group", 20, "Event")]),
     "visualization", 32, 14),
    (vis("rudrm-v-hour", "Activity by hour of day (UTC)", "histogram", [count(), {
        "id": "2", "enabled": True, "type": "histogram", "schema": "segment",
        "params": {"field": "hour_utc", "interval": 1, "min_doc_count": False, "has_extended_bounds": True,
                   "extended_bounds": {"min": 0, "max": 23}, "customLabel": "Hour (UTC)"}}],
         {"addLegend": False, "addTooltip": True}, description="Out-of-hours work stands out here."),
     "visualization", 16, 14),
    (vis("rudrm-v-heatmap", "Activity per person and hour of day (UTC)", "heatmap", [count(),
        # People first: nested under the hours, each hour picks its own 15 and the 50-series limit breaks.
        terms("3", "actor_email", "group", 15, "Person"), {
        "id": "2", "enabled": True, "type": "histogram", "schema": "segment",
        "params": {"field": "hour_utc", "interval": 1, "min_doc_count": False, "has_extended_bounds": True,
                   "extended_bounds": {"min": 0, "max": 23}, "customLabel": "Hour (UTC)"}}],
        {"addTooltip": True, "addLegend": True, "legendPosition": "right", "colorsNumber": 5,
         "colorSchema": "Reds", "setColorRange": False, "invertColors": False, "percentageMode": False,
         "valueAxes": [{"show": False, "id": "ValueAxis-1", "type": "value", "scale": {"type": "linear", "defaultYExtents": False},
                        "labels": {"show": False, "rotate": 0, "overwriteColor": False, "color": "black"}}]}),
     "visualization", 24, 14),
    (bars("rudrm-v-lease-burst", "Leases per person over time",
          [count(), date_hist(), terms("3", "actor_email", "group", 10, "Person")], query='event_type:"lease.granted"',
          description="Someone pulling keys much faster than reading needs shows as a spike. OpenSearch Alerting "
                      "can turn this into a monitor (e.g. more than 20 in 10 minutes)."),
     "visualization", 24, 14),

    (table("rudrm-t-people", "Most active people", [terms("2", "actor_email", "bucket", 15, "Person")]), "visualization", 16, 14),
    (table("rudrm-t-leases", "Leases per person and channel",
           [terms("2", "actor_email", "bucket", 15, "Person"), terms("3", "channel", "bucket", 5, "Channel")],
           'event_type:"lease.granted"'), "visualization", 16, 14),
    (table("rudrm-t-shares", "Who shares with whom",
           [terms("2", "actor_email", "bucket", 15, "Sharer"), terms("3", "target_email", "bucket", 15, "Recipient"),
            terms("4", "tier", "bucket", 3, "Tier")], 'event_type:"share.created"'), "visualization", 16, 14),
    (table("rudrm-t-clips", "Clips to Office",
           [terms("2", "actor_email", "bucket", 15, "Person"), terms("3", "target_app", "bucket", 3, "App")],
           'event_type:"clip.granted"'), "visualization", 16, 14),
    (table("rudrm-t-revoked", "Licenses revoked, by holder and reason",
           [terms("2", "target_email", "bucket", 15, "Holder"), terms("3", "reason", "bucket", 10, "Reason")],
           'event_type:"license.revoked"'), "visualization", 16, 14),
    (table("rudrm-t-refused", "Refused access, by person",
           [terms("2", "actor_email", "bucket", 15, "Person"), terms("3", "action", "bucket", 5, "Tried to"),
            terms("4", "reason", "bucket", 10, "Reason")], 'event_type:"access.refused"'), "visualization", 24, 14),
    (table("rudrm-t-security", "Devices, certificates and leak traces",
           [terms("2", "event_type", "bucket", 15, "Event"), terms("3", "actor_email", "bucket", 10, "Person")],
           "event_type:(device.* or user.cert_* or leak.traced)",
           description="Events a device sent itself name no person and aren't split by one."), "visualization", 24, 14),
    (table("rudrm-t-extensions", "Extension requests",
           [terms("2", "event_type", "bucket", 5, "Event"), terms("3", "actor_email", "bucket", 15, "Person")],
           'event_type:extension.*'), "visualization", 16, 14),

    (bars("rudrm-v-errors", "Error and warning lines by service",
          [count(), date_hist(), terms("3", "service", "group", 10, "Service")], LOGS, "level:(error or warn)"),
     "visualization", 48, 12),
    (saved_search("rudrm-s-audit", "Recent audit events", AUDIT,
                  ["event_type", "actor_email", "content_id", "target_email", "tier", "chain_ok"]), "search", 48, 16),
    (saved_search("rudrm-s-errors", "Server errors and warnings", LOGS, ["service", "level", "message"],
                  "level:(error or warn)"), "search", 48, 16),
]

def dashboard(oid, title, description, panels, time_from="now-24h"):
    """Append a dashboard laying panels left-to-right on a 48-column grid, wrapping rows.

    panels entries are (object id, type, width, height); a panel wider than
    the remaining columns starts a new row whose height is the row's tallest.
    """
    panels_json, refs, x, y, row_h = [], [], 0, 0, 0
    for i, (pid, otype, w, h) in enumerate(panels):
        if x + w > 48:
            x, y, row_h = 0, y + row_h, 0
        panels_json.append({"version": "3.10.0", "gridData": {"x": x, "y": y, "w": w, "h": h, "i": str(i + 1)},
                            "panelIndex": str(i + 1), "embeddableConfig": {}, "panelRefName": f"panel_{i}"})
        refs.append({"name": f"panel_{i}", "type": otype, "id": pid})
        x += w
        row_h = max(row_h, h)
    objects.append({
        "type": "dashboard", "id": oid,
        "attributes": {
            "title": title, "description": description,
            "hits": 0, "version": 1, "timeRestore": True, "timeFrom": time_from, "timeTo": "now",
            "refreshInterval": {"pause": False, "value": 30000},
            "optionsJSON": json.dumps({"useMargins": True, "hidePanelTitles": False}),
            "panelsJSON": json.dumps(panels_json),
            "kibanaSavedObjectMeta": {"searchSourceJSON": json.dumps({"query": {"query": "", "language": "kuery"}, "filter": []})},
        },
        "references": refs,
    })


dashboard("rudrm-audit-opensearch", "RUDRM - Audit & logs (OpenSearch)",
          "Audit events (audit-shipper) and server logs, through Vector into OpenSearch. Names people: treat access like the audit log.",
          panels)


# --- usage ------------------------------------------------------------------------
# What people do with protected items, from the same audit events.
USAGE = ("event_type:(content.created or license.granted or share.created or clip.redeemed or clip.read "
         "or print.used or annotations.created)")
usage_tiles = [  # (id suffix, title, query)
    ("items", "Items protected", 'event_type:"content.created"'),
    ("openings", "Openings", 'event_type:"license.granted"'),
    ("shares", "Shares", 'event_type:"share.created"'),
    ("word", "Clips inserted in Word", 'event_type:"clip.redeemed" and target_app:word'),
    ("ppt", "Clips inserted in PowerPoint", 'event_type:"clip.redeemed" and target_app:ppt'),
    ("outlook", "Email clips opened", 'event_type:"clip.read"'),
    ("prints", "Prints", 'event_type:"print.used"'),
    ("notes", "Annotation saves", 'event_type:"annotations.created"'),
    ("clean", "Prints without visible watermarks", 'event_type:"print.used" and clean:true'),
    ("refused", "Refused attempts", 'event_type:"access.refused"'),
]
usage_panels = [(metric(f"rudrm-u-n-{key}", title, query), "visualization", 8, 7) for key, title, query in usage_tiles]
per_day = date_hist()
per_day["params"]["interval"] = "d"
usage_panels += [
    (bars("rudrm-u-per-day", "Usage per day", [count(), per_day, terms("3", "event_type", "group", 10, "Event")],
          query=USAGE, description="Annotation saves count saves that made new notes, not notes."),
     "visualization", 48, 14),
    (table("rudrm-u-openings", "Openings by tier and access",
           [terms("2", "tier", "bucket", 3, "Tier"), terms("3", "via", "bucket", 5, "Access via")],
           'event_type:"license.granted"'), "visualization", 16, 14),
    (table("rudrm-u-clips", "Office and email clips: asked, inserted, opened",
           [terms("2", "target_app", "bucket", 3, "App"), terms("3", "event_type", "bucket", 3, "Event")],
           "event_type:(clip.granted or clip.redeemed or clip.read)",
           description="Another copy of a clip already in a document records nothing."), "visualization", 16, 14),
    (table("rudrm-u-prints", "Print requests by step", [terms("2", "event_type", "bucket", 5, "Event")],
           "event_type:print.*"), "visualization", 16, 14),
    (table("rudrm-u-items", "Most used items (content id)", [terms("2", "content_id", "bucket", 15, "Item")], USAGE),
     "visualization", 24, 14),
    (table("rudrm-u-extensions", "Extension requests by step", [terms("2", "event_type", "bucket", 5, "Event")],
           "event_type:extension.*"), "visualization", 24, 14),
    (table("rudrm-u-response", "Time the owner took to answer (seconds)",
           [terms("2", "event_type", "bucket", 6, "Answer"),
            {"id": "3", "enabled": True, "type": "avg", "schema": "metric",
             "params": {"field": "waited_seconds", "customLabel": "Average"}},
            {"id": "4", "enabled": True, "type": "max", "schema": "metric",
             "params": {"field": "waited_seconds", "customLabel": "Longest"}}],
           "waited_seconds:*"), "visualization", 48, 10),
]

dashboard("rudrm-usage", "RUDRM - Usage",
          "What people do with protected items: openings, shares, clips, prints, annotations. From the audit events.",
          usage_panels, time_from="now-30d")


# --- server metrics (TSVB) ------------------------------------------------------
# Vector scrapes the server every 30 s (vector.yaml). Counters are cumulative: positive_rate
# turns them into per-second rates and ignores the drop when the server restarts. Histograms
# carry only count and sum, so durations are averages. No people or content in any label.
COLORS = ["#54B399", "#6092C0", "#D36086", "#9170B8", "#CA8EAE", "#D6BF57", "#B9A888", "#DA8B45", "#AA6556", "#E7664C"]


def series(sid, label, query, metrics, split=None, size=10, fmt="number", value_template="{{value}}", chart="line",
           stacked="none"):
    """One TSVB series: a kuery filter + metrics, optionally split by a terms field."""
    return {"id": sid, "label": label, "color": COLORS[int(sid[1:]) % len(COLORS)],
            "split_mode": "terms" if split else "everything", "terms_field": split, "terms_size": str(size),
            "terms_order_by": "_count", "split_color_mode": "rainbow",
            "metrics": metrics, "filter": {"query": query, "language": "kuery"},
            "chart_type": chart, "line_width": 2, "point_size": 0, "fill": 0.2 if chart == "line" else 0.5,
            "stacked": stacked, "formatter": fmt, "value_template": value_template,
            "axis_position": "right", "separate_axis": 0, "override_index_pattern": 0, "series_drop_last_bucket": 1}


def rate(mid="m1", field="value"):
    """Cumulative counter -> per-second rate; positive_rate ignores the drop at a server restart."""
    return [{"id": mid, "type": "positive_rate", "field": field, "unit": "1s"}]


def gauge(mid="m1"):
    """Current-value metric (max of the cumulative `value` in each bucket)."""
    return [{"id": mid, "type": "max", "field": "value"}]


def mean():
    """Histogram average: rate(sum) / rate(count) - the only duration Vector's flattening keeps."""
    return [{"id": "m1", "type": "positive_rate", "field": "sum", "unit": "1s"},
            {"id": "m2", "type": "positive_rate", "field": "count", "unit": "1s"},
            {"id": "m3", "type": "math", "script": "params.n > 0 ? params.s / params.n : 0",
             "variables": [{"id": "v1", "name": "s", "field": "m1"}, {"id": "v2", "name": "n", "field": "m2"}]}]


def tsvb(oid, title, all_series, description="", interval=">=1m"):
    """Append a TSVB timeseries visualization over rudrm-metrics-*; drop_last_bucket avoids partial buckets."""
    params = {"id": oid, "type": "timeseries", "index_pattern": "rudrm-metrics-*", "time_field": "timestamp",
              "interval": interval, "axis_position": "left", "axis_formatter": "number", "axis_scale": "normal",
              "show_legend": 1, "show_grid": 1, "tooltip_mode": "show_all", "legend_position": "bottom",
              "drop_last_bucket": 1, "isModelInvalid": False, "series": all_series}
    objects.append({
        "type": "visualization", "id": oid,
        "attributes": {"title": title, "description": description, "version": 1, "uiStateJSON": "{}",
                       "visState": json.dumps({"title": title, "type": "metrics", "aggs": [], "params": params}),
                       "kibanaSavedObjectMeta": {"searchSourceJSON": json.dumps({"query": {"query": "", "language": "kuery"}, "filter": []})}},
        "references": [],
    })
    return oid


metrics_panels = [
    (tsvb("rudrm-x-requests", "Requests per second, by route and status",
          [series("s1", "", "name:rudrm_http_requests_total", rate(), "label", 12)]), "visualization", 24, 14),
    (tsvb("rudrm-x-5xx", "Server errors (5xx) per second",
          [series("s2", "", "name:rudrm_http_requests_total and status:5*", rate(), "route", 10, chart="bar", stacked="stacked")],
          "The 'server errors' monitor fires above 15 in 5 minutes."), "visualization", 24, 14),
    (tsvb("rudrm-x-route-time", "Average request time, by route (s)",
          [series("s3", "", "name:rudrm_http_request_duration_seconds", mean(), "route", 10, value_template="{{value}} s")],
          "Averages, not percentiles: Vector keeps only count and sum."), "visualization", 24, 14),
    (tsvb("rudrm-x-ops", "Average time per crypto and pipeline step (s)",
          [series("s4", "", "name:rudrm_op_duration_seconds", mean(), "op", 15, value_template="{{value}} s")],
          "mldsa_sign/verify, mlkem_encapsulate, kms_wrap/unwrap, watermark, font_generate, s3_get/put, audit_append, audit_lock_wait."),
     "visualization", 24, 14),
    (tsvb("rudrm-x-audit", "Audited events per second, by type",
          [series("s5", "", "name:rudrm_audit_events_total", rate(), "type", 15, chart="bar", stacked="stacked")],
          "Licenses, leases, shares, revocations and extensions are counted here, not per route."), "visualization", 24, 14),
    (tsvb("rudrm-x-security", "Security signals per second",
          [series("s6", "mTLS refusals", "name:rudrm_mtls_rejections_total", rate(), "reason", 8, chart="bar", stacked="stacked"),
           series("s7", "Cross-site refusals (T-21)", "name:rudrm_cross_site_blocked_total", rate(), chart="bar", stacked="stacked"),
           series("s8", "Rate limited", "name:rudrm_rate_limited_total", rate(), "group", 8, chart="bar", stacked="stacked")]),
     "visualization", 24, 14),
    (tsvb("rudrm-x-loop", "Event loop lag, p99 (s)",
          [series("s9", "p99 lag", "name:rudrm_nodejs_eventloop_lag_p99_seconds", gauge(), value_template="{{value}} s")],
          "Over 0.2 s for 5 minutes fires the 'event loop lag' monitor (T-12: one server process)."), "visualization", 16, 12),
    (tsvb("rudrm-x-memory", "Server memory (bytes)",
          [series("s10", "", "name:rudrm_nodejs_heap_size_used_bytes or name:rudrm_process_resident_memory_bytes", gauge(),
                  "name", 2, fmt="bytes")]), "visualization", 16, 12),
    (tsvb("rudrm-x-live", "Live connections and pushes",
          [series("s11", "Open /api/events streams", "name:rudrm_sse_connections", gauge()),
           series("s12", "Pushes per second", "name:rudrm_sse_events_total", rate(), "type", 5)]), "visualization", 16, 12),
    (tsvb("rudrm-x-shipping", "Log shipping: Vector sent and errors per second, by component",
          [series("s13", "", "name:vector_component_sent_events_total and component_id:(opensearch_audit or opensearch_logs or opensearch_metrics)",
                  rate(), "component_id", 5),
           series("s14", "errors", "name:vector_component_errors_total", rate(), "component_id", 5, chart="bar")],
          "Audit events made vs shipped is the 'audit not shipped' monitor."), "visualization", 48, 12),
]

dashboard("rudrm-metrics", "RUDRM - Server metrics",
          "The server's own metrics (server/server/utils/metrics.ts), scraped by Vector every 30 s. "
          "Alerts are the 'RUDRM - ...' monitors in Alerting. No people or content ids in any label.",
          metrics_panels, time_from="now-6h")

OUT.write_text("".join(json.dumps(o) + "\n" for o in objects), encoding="utf-8", newline="\n")
print(f"wrote {len(objects)} saved objects to {OUT}")
