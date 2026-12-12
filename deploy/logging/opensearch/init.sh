#!/bin/sh
# One-shot setup for the log store: index templates, the two indices, Vector's write-only
# user, the Alerting monitors
# (monitors/*.json) and the OpenSearch Dashboards saved objects (index patterns,
# visualizations, dashboard).
# Runs in curlimages/curl; safe to re-run (everything is put or imported with overwrite).
set -eu
OS=https://opensearch:9200
OSD=http://opensearch-dashboards:5601
AUTH="admin:${OPENSEARCH_ADMIN_PASSWORD}"
# Prints the response even on failure (set -e would otherwise end the job silently).
c() { curl -sk --fail-with-body -u "$AUTH" "$@" && echo || { s=$?; echo; exit $s; }; }

echo "waiting for OpenSearch"
until curl -sk -u "$AUTH" "$OS/_cluster/health" | grep -q '"status":"\(green\|yellow\)"'; do sleep 3; done
c -X PUT "$OS/_index_template/pqdrm-audit" -H 'Content-Type: application/json' --data-binary @/init/template-audit.json
c -X PUT "$OS/_index_template/pqdrm-logs" -H 'Content-Type: application/json' --data-binary @/init/template-logs.json
# Create the indices now so the index patterns find their fields before the first event.
curl -sk -u "$AUTH" -X PUT "$OS/pqdrm-audit" >/dev/null || true
curl -sk -u "$AUTH" -X PUT "$OS/pqdrm-logs-$(date -u +%Y.%m.%d)" >/dev/null || true

# Vector's own login: it may create pqdrm-* indices and index documents into them, nothing
# else (no delete, no search, no cluster admin), so Vector never holds the admin password.
# PUT replaces, so a re-run also applies a changed password.
c -X PUT "$OS/_plugins/_security/api/roles/pqdrm_shipper" -H 'Content-Type: application/json' -d '{
  "cluster_permissions": ["indices:data/write/bulk"],
  "index_permissions": [{ "index_patterns": ["pqdrm-*"],
    "allowed_actions": ["indices:admin/create", "indices:admin/mapping/put",
                        "indices:data/write/index", "indices:data/write/bulk*"] }] }'
c -X PUT "$OS/_plugins/_security/api/internalusers/vector" -H 'Content-Type: application/json' \
  -d "{\"password\": \"${VECTOR_OPENSEARCH_PASSWORD}\", \"description\": \"Vector log shipper\"}"
c -X PUT "$OS/_plugins/_security/api/rolesmapping/pqdrm_shipper" -H 'Content-Type: application/json' \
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
  -d '{"changes":{"defaultIndex":"pqdrm-audit","theme:darkMode":true}}'
echo "opensearch-init: done"
