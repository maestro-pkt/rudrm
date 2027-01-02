#!/bin/sh
# One-shot setup for the log store: index templates, the two indices, Vector's write-only
# user, the Alerting monitors
# (monitors/*.json) and the OpenSearch Dashboards saved objects (index patterns,
# visualizations, dashboard).
# Runs in curlimages/curl; safe to re-run (everything is put or imported with overwrite).
#
# Environment: OPENSEARCH_ADMIN_PASSWORD (admin basic auth) and
# VECTOR_OPENSEARCH_PASSWORD (the write-only vector user created below); no
# arguments. Inputs are the files under /init (templates, monitors/*.json,
# saved-objects.ndjson - build that with build-saved-objects.py, never by
# hand). Failure: c() fails the job with the response body visible; the
# waits loop until OpenSearch/Dashboards report healthy (green/yellow).
# The exception: where c's output goes through `cut`, only the start of the
# response is shown and a failure doesn't stop the job, because a pipeline's
# exit code is that of its last command.
#
# Run by: the opensearch-init service (compose profile opensearch), at every `up`.
#
# Terms: an index is OpenSearch's table. An index template gives new indices their field types. PUT
# creates or replaces something at an address, POST adds, DELETE removes.

# -e: stop at the first command that fails. -u: an unset variable is an error.
set -eu
# Compose names a file for each password (NAME_FILE); it fills NAME.
for name in OPENSEARCH_ADMIN_PASSWORD VECTOR_OPENSEARCH_PASSWORD; do
  eval "file=\${${name}_FILE:-}"
  [ -z "$file" ] || export "$name=$(cat "$file")"
done
OS=https://opensearch:9200
OSD=http://opensearch-dashboards:5601
AUTH="admin:${OPENSEARCH_ADMIN_PASSWORD}"
# Calls the API as admin. Prints the response even on failure (set -e would otherwise end the job
# silently). curl -s hides progress; -k accepts the demo certificate, which no CA vouches for.
# Called by: every step below that must succeed.
# Arguments: curl's own. Returns: curl's exit code.
c() { curl -sk --fail-with-body -u "$AUTH" "$@" && echo || { s=$?; echo; exit $s; }; }

echo "waiting for OpenSearch"
until curl -sk -u "$AUTH" "$OS/_cluster/health" | grep -q '"status":"\(green\|yellow\)"'; do sleep 3; done
# --data-binary @file sends the file as it is.
c -X PUT "$OS/_index_template/rudrm-audit" -H 'Content-Type: application/json' --data-binary @/init/template-audit.json
c -X PUT "$OS/_index_template/rudrm-logs" -H 'Content-Type: application/json' --data-binary @/init/template-logs.json
c -X PUT "$OS/_index_template/rudrm-metrics" -H 'Content-Type: application/json' --data-binary @/init/template-metrics.json
# Create the indices now so the index patterns find their fields before the first event.
curl -sk -u "$AUTH" -X PUT "$OS/rudrm-audit" >/dev/null || true
# The template only reaches new indices; an existing audit index gets the fields added here.
c -X PUT "$OS/rudrm-audit/_mapping" -H 'Content-Type: application/json' \
  -d '{"properties":{"action":{"type":"keyword"},"clean":{"type":"boolean"},"waited_seconds":{"type":"long"},"service_id":{"type":"keyword"}}}'
curl -sk -u "$AUTH" -X PUT "$OS/rudrm-logs-$(date -u +%Y.%m.%d)" >/dev/null || true
curl -sk -u "$AUTH" -X PUT "$OS/rudrm-metrics-$(date -u +%Y.%m.%d)" >/dev/null || true

# Metrics are a sample every 30 s per series: keep 7 days. (Logs and audit have no policy yet;
# site/monitor/metrics.md.) The ism_template attaches it to every new rudrm-metrics-* index.
# PUT on an existing policy needs its seq_no/primary_term, so delete it first.
curl -sk -u "$AUTH" -X DELETE "$OS/_plugins/_ism/policies/rudrm-metrics-7d" >/dev/null || true
c -X PUT "$OS/_plugins/_ism/policies/rudrm-metrics-7d" -H 'Content-Type: application/json' -d '{"policy": {
  "description": "Delete RUDRM metrics after 7 days", "default_state": "hot",
  "states": [
    { "name": "hot", "actions": [], "transitions": [{ "state_name": "delete", "conditions": { "min_index_age": "7d" } }] },
    { "name": "delete", "actions": [{ "delete": {} }], "transitions": [] } ],
  "ism_template": [{ "index_patterns": ["rudrm-metrics-*"], "priority": 100 }] } }' | cut -c1-80
# Indices created before the policy existed (today's, above) get it attached by hand.
curl -sk -u "$AUTH" -X POST "$OS/_plugins/_ism/add/rudrm-metrics-*" -H 'Content-Type: application/json' \
  -d '{"policy_id": "rudrm-metrics-7d"}' >/dev/null || true

# Vector's own login: it may create rudrm-* indices and index documents into them, nothing
# else (no delete, no search, no cluster admin), so Vector never holds the admin password.
# PUT replaces, so a re-run also applies a changed password.
c -X PUT "$OS/_plugins/_security/api/roles/rudrm_shipper" -H 'Content-Type: application/json' -d '{
  "cluster_permissions": ["indices:data/write/bulk"],
  "index_permissions": [{ "index_patterns": ["rudrm-*"],
    "allowed_actions": ["indices:admin/create", "indices:admin/mapping/put",
                        "indices:data/write/index", "indices:data/write/bulk*"] }] }'
# Password trap: OpenSearch rejects a password too similar to the username,
# so the dev default is Rudrm-Ship-2026, not anything containing "vector".
c -X PUT "$OS/_plugins/_security/api/internalusers/vector" -H 'Content-Type: application/json' \
  -d "{\"password\": \"${VECTOR_OPENSEARCH_PASSWORD}\", \"description\": \"Vector log shipper\"}"
c -X PUT "$OS/_plugins/_security/api/rolesmapping/rudrm_shipper" -H 'Content-Type: application/json' \
  -d '{"users": ["vector"]}'

# Alerting monitors: delete any with the same name, then create, so a re-run doesn't add copies.
for f in /init/monitors/*.json; do
  name=$(sed -n 's/^  "name": "\(.*\)",$/\1/p' "$f")
  for id in $(curl -sk -u "$AUTH" -X POST "$OS/_plugins/_alerting/monitors/_search" -H 'Content-Type: application/json' \
      -d "{\"query\":{\"match_phrase\":{\"monitor.name\":\"$name\"}}}" | grep -o '"_id":"[^"]*"' | cut -d'"' -f4); do
    curl -sk -u "$AUTH" -X DELETE "$OS/_plugins/_alerting/monitors/$id" >/dev/null
  done
  printf 'monitor %s: ' "$name"
  c -X POST "$OS/_plugins/_alerting/monitors" -H 'Content-Type: application/json' --data-binary @"$f" | cut -c1-80
done

echo "waiting for OpenSearch Dashboards"
until curl -s -u "$AUTH" "$OSD/api/status" | grep -q '"state":"green"'; do sleep 5; done
c -X POST "$OSD/api/saved_objects/_import?overwrite=true" -H 'osd-xsrf: true' -F file=@/init/saved-objects.ndjson
c -X POST "$OSD/api/opensearch-dashboards/settings" -H 'osd-xsrf: true' -H 'Content-Type: application/json' \
  -d '{"changes":{"defaultIndex":"rudrm-audit","theme:darkMode":true}}'
echo "opensearch-init: done"
