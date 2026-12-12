#!/usr/bin/env python3
"""Writes saved-objects.ndjson: the OpenSearch Dashboards index patterns, visualizations,
saved searches and the "PQ-DRM - Audit & logs" dashboard. init.sh imports it.

Edit this file, not the ndjson: `python deploy/logging/opensearch/build-saved-objects.py`, then
re-run the init container (`docker compose --profile opensearch up opensearch-init`).
The views match the Grafana/Loki dashboard (deploy/monitoring/build-dashboards.py,
"PQ-DRM - Audit & logs (Loki)") so the two stores can be compared side by side.
Fields come from deploy/logging/audit-shipper.sh and template-*.json.
"""
import json
from pathlib import Path

OUT = Path(__file__).parent / "saved-objects.ndjson"
AUDIT, LOGS = "pqdrm-audit", "pqdrm-logs"
objects = []


def index_pattern(oid, title):
    objects.append({"type": "index-pattern", "id": oid,
                    "attributes": {"title": title, "timeFieldName": "timestamp"}, "references": []})


index_pattern(AUDIT, "pqdrm-audit*")
index_pattern(LOGS, "pqdrm-logs-*")


def search_source(index, query=""):
    return {"searchSourceJSON": json.dumps({
        "query": {"query": query, "language": "kuery"}, "filter": [],
        "indexRefName": "kibanaSavedObjectMeta.searchSourceJSON.index"})}


def ref(index):
    return [{"name": "kibanaSavedObjectMeta.searchSourceJSON.index", "type": "index-pattern", "id": index}]


def count(label=None):
    return {"id": "1", "enabled": True, "type": "count", "schema": "metric",
            "params": {"customLabel": label} if label else {}}


def terms(aid, field, schema, size=10, label=None, order="desc"):
    return {"id": aid, "enabled": True, "type": "terms", "schema": schema,
            "params": {"field": field, "size": size, "order": order, "orderBy": "1",
                       "otherBucket": False, "missingBucket": False, "customLabel": label or field}}


def date_hist(aid="2"):
    return {"id": aid, "enabled": True, "type": "date_histogram", "schema": "segment",
            "params": {"field": "timestamp", "interval": "auto", "min_doc_count": 1, "extended_bounds": {}}}


def vis(oid, title, vtype, aggs, params=None, index=AUDIT, query="", description=""):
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
    return vis(oid, title, "metric", [agg or count(label)], {
        "addTooltip": True, "addLegend": False,
        "metric": {"percentageMode": False, "useRanges": False, "colorSchema": "Green to Red",
                   "metricColorMode": "None", "colorsRange": [{"from": 0, "to": 10000}],
                   "labels": {"show": True}, "invertColors": False,
                   "style": {"bgFill": "#000", "bgColor": False, "labelColor": False, "subText": "", "fontSize": 48}},
    }, index, query)


def table(oid, title, buckets, query="", per_page=10, description=""):
    return vis(oid, title, "table", [count("Count"), *buckets],
               {"perPage": per_page, "showPartialRows": False, "showMetricsAtAllLevels": False,
                "sort": {"columnIndex": None, "direction": None}, "showTotal": False, "totalFunc": "sum",
                "percentageCol": ""}, query=query, description=description)


def bars(oid, title, aggs, index=AUDIT, query="", stacked=True, legend=True, description=""):
    return vis(oid, title, "histogram", aggs, {
        "addTooltip": True, "addLegend": legend, "legendPosition": "right", "times": [], "addTimeMarker": False,
        "seriesParams": [{"show": True, "type": "histogram", "mode": "stacked" if stacked else "normal",
                          "data": {"label": "Count", "id": "1"}, "valueAxis": "ValueAxis-1",
                          "drawLinesBetweenPoints": True, "lineWidth": 2, "showCircles": True}],
    }, index, query, description)


def saved_search(oid, title, index, columns, query=""):
    objects.append({
        "type": "search", "id": oid,
        "attributes": {"title": title, "description": "", "hits": 0, "version": 1,
                       "columns": columns, "sort": [["timestamp", "desc"]],
                       "kibanaSavedObjectMeta": search_source(index, query)},
        "references": ref(index),
    })
    return oid


# --- visualizations (same set as the Loki dashboard) --------------------------
panels = [  # (object id, type, width, height) on a 48-column grid, laid out left to right
    (metric("pqdrm-m-events", "Audited events"), "visualization", 8, 7),
    (metric("pqdrm-m-people", "People active", agg={
        "id": "1", "enabled": True, "type": "cardinality", "schema": "metric",
        "params": {"field": "actor_email", "customLabel": "People"}}), "visualization", 8, 7),
    (metric("pqdrm-m-shares", "Shares created", 'event_type:"share.created"', label="Shares"), "visualization", 8, 7),
    (metric("pqdrm-m-revoked", "Licenses revoked", 'event_type:"license.revoked"', label="Revoked"), "visualization", 8, 7),
    (metric("pqdrm-m-chain", "Chain link breaks", "chain_ok:false", label="Breaks"), "visualization", 8, 7),
    (metric("pqdrm-m-errors", "Server error lines", "level:error", LOGS, label="Error lines"), "visualization", 8, 7),

    (bars("pqdrm-v-by-type", "Audited events by type", [count(), date_hist(), terms("3", "event_type", "group", 20, "Event")]),
     "visualization", 32, 14),
    (vis("pqdrm-v-hour", "Activity by hour of day (UTC)", "histogram", [count(), {
        "id": "2", "enabled": True, "type": "histogram", "schema": "segment",
        "params": {"field": "hour_utc", "interval": 1, "min_doc_count": False, "has_extended_bounds": True,
                   "extended_bounds": {"min": 0, "max": 23}, "customLabel": "Hour (UTC)"}}],
         {"addLegend": False, "addTooltip": True}, description="Out-of-hours work stands out here."),
     "visualization", 16, 14),
    (vis("pqdrm-v-heatmap", "Activity per person and hour of day (UTC)", "heatmap", [count(), {
        "id": "2", "enabled": True, "type": "histogram", "schema": "segment",
        "params": {"field": "hour_utc", "interval": 1, "min_doc_count": False, "has_extended_bounds": True,
                   "extended_bounds": {"min": 0, "max": 23}, "customLabel": "Hour (UTC)"}},
        terms("3", "actor_email", "group", 15, "Person")],
        {"addTooltip": True, "addLegend": True, "legendPosition": "right", "colorsNumber": 5,
         "colorSchema": "Reds", "setColorRange": False, "invertColors": False, "percentageMode": False,
         "valueAxes": [{"show": False, "id": "ValueAxis-1", "type": "value", "scale": {"type": "linear", "defaultYExtents": False},
                        "labels": {"show": False, "rotate": 0, "overwriteColor": False, "color": "black"}}]}),
     "visualization", 24, 14),
    (bars("pqdrm-v-lease-burst", "Leases per person over time",
          [count(), date_hist(), terms("3", "actor_email", "group", 10, "Person")], query='event_type:"lease.granted"',
          description="Someone pulling keys much faster than reading needs shows as a spike. OpenSearch Alerting "
                      "can turn this into a monitor (e.g. more than 20 in 10 minutes)."),
     "visualization", 24, 14),

    (table("pqdrm-t-people", "Most active people", [terms("2", "actor_email", "bucket", 15, "Person")]), "visualization", 16, 14),
    (table("pqdrm-t-leases", "Leases per person and channel",
           [terms("2", "actor_email", "bucket", 15, "Person"), terms("3", "channel", "bucket", 5, "Channel")],
           'event_type:"lease.granted"'), "visualization", 16, 14),
    (table("pqdrm-t-shares", "Who shares with whom",
           [terms("2", "actor_email", "bucket", 15, "Sharer"), terms("3", "target_email", "bucket", 15, "Recipient"),
            terms("4", "tier", "bucket", 3, "Tier")], 'event_type:"share.created"'), "visualization", 16, 14),
    (table("pqdrm-t-clips", "Clips to Office",
           [terms("2", "actor_email", "bucket", 15, "Person"), terms("3", "target_app", "bucket", 3, "App")],
           'event_type:"clip.granted"'), "visualization", 16, 14),
    (table("pqdrm-t-revoked", "Licenses revoked, by holder and reason",
           [terms("2", "target_email", "bucket", 15, "Holder"), terms("3", "reason", "bucket", 10, "Reason")],
           'event_type:"license.revoked"'), "visualization", 16, 14),
    (table("pqdrm-t-extensions", "Extension requests",
           [terms("2", "event_type", "bucket", 5, "Event"), terms("3", "actor_email", "bucket", 15, "Person")],
           'event_type:extension.*'), "visualization", 16, 14),

    (bars("pqdrm-v-errors", "Error and warning lines by service",
          [count(), date_hist(), terms("3", "service", "group", 10, "Service")], LOGS, "level:(error or warn)"),
     "visualization", 48, 12),
    (saved_search("pqdrm-s-audit", "Recent audit events", AUDIT,
                  ["event_type", "actor_email", "content_id", "target_email", "tier", "chain_ok"]), "search", 48, 16),
    (saved_search("pqdrm-s-errors", "Server errors and warnings", LOGS, ["service", "level", "message"],
                  "level:(error or warn)"), "search", 48, 16),
]

panels_json, refs, x, y, row_h = [], [], 0, 0, 0
for i, (oid, otype, w, h) in enumerate(panels):
    if x + w > 48:
        x, y, row_h = 0, y + row_h, 0
    panels_json.append({"version": "3.10.0", "gridData": {"x": x, "y": y, "w": w, "h": h, "i": str(i + 1)},
                        "panelIndex": str(i + 1), "embeddableConfig": {}, "panelRefName": f"panel_{i}"})
    refs.append({"name": f"panel_{i}", "type": otype, "id": oid})
    x += w
    row_h = max(row_h, h)

objects.append({
    "type": "dashboard", "id": "pqdrm-audit-opensearch",
    "attributes": {
        "title": "PQ-DRM - Audit & logs (OpenSearch)",
        "description": "Audit events (audit-shipper) and server logs, through Vector into OpenSearch. Names people: treat access like the audit log.",
        "hits": 0, "version": 1, "timeRestore": True, "timeFrom": "now-24h", "timeTo": "now",
        "refreshInterval": {"pause": False, "value": 30000},
        "optionsJSON": json.dumps({"useMargins": True, "hidePanelTitles": False}),
        "panelsJSON": json.dumps(panels_json),
        "kibanaSavedObjectMeta": {"searchSourceJSON": json.dumps({"query": {"query": "", "language": "kuery"}, "filter": []})},
    },
    "references": refs,
})

OUT.write_text("".join(json.dumps(o) + "\n" for o in objects), encoding="utf-8", newline="\n")
print(f"wrote {len(objects)} saved objects to {OUT}")
