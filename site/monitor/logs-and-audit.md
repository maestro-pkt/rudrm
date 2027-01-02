# Logs and audit events

Metrics say how much; the audit log and the server's logs say who and what. Both go to
**OpenSearch**, searched and charted in OpenSearch Dashboards. Everything is in
`deploy/logging/`.

```text
Postgres audit_log --> audit-shipper --HTTP--> Vector --+--> OpenSearch --> OpenSearch Dashboards
container logs ---------- Docker API ------->  Vector --+     (rudrm-audit, rudrm-logs-*,
server :9464 metrics ---- scrape, 30 s ----->  Vector --+      rudrm-metrics-*)
```

## Start it

```powershell
cd deploy
docker compose --profile opensearch up -d
# http://127.0.0.1:5601  admin / the password in opensearch_admin_password (RUDRM_SECRETS_DIR)
# Dashboards -> "RUDRM - Audit & logs (OpenSearch)", "RUDRM - Usage" and "RUDRM - Server metrics"; Alerting -> the monitors
```

It needs about 1.1 GB of the Docker VM's memory: OpenSearch with a 512 MB heap, plus about
250 MB for Dashboards. The first start downloads about 5.5 GB of images.

## The parts

| Part                                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audit-shipper.sh`                    | Reads new `audit_log` rows every 2 s and POSTs them to Vector as JSON lines. Records a batch as sent only after Vector answers 200, which it does once OpenSearch has stored it, and keeps its place in the `audit_shipper_state` directory under `DRM_DATA_DIR`. Adds the actor's and target's emails, the hour of day, and `chain_ok` (does `prev_hash` match the row before; `/api/admin/audit/verify` remains the real check). Reads the database, never writes it.                                                                                                                                       |
| `vector.yaml`, `vector-entrypoint.sh` | The collector. Inputs: the shipper's posts (basic auth, `AUDIT_SHIP_TOKEN`) and the RUDRM containers' logs (Docker API, with multi-line Node errors joined into one event). Also scrapes the server's metrics and its own counters. Writes `rudrm-audit` (the audit id is the document id, so a replay overwrites; end-to-end acknowledgements, so the shipper's 200 means stored), `rudrm-logs-YYYY.MM.DD` and `rudrm-metrics-YYYY.MM.DD`. Signs in to OpenSearch as its own `vector` user, which can only create `rudrm-*` indices and add documents to them: it can't read, delete or administer anything. |
| `opensearch/template-*.json`          | Index mappings. `detail` is a `flat_object`, so new keys can't explode the mapping; the fields worth aggregating are lifted to the top level by the shipper.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `opensearch/monitors/*.json`          | Alerting monitors: **lease burst** (one person, more than 20 leases in 10 minutes) and **audit chain link break** on the audit index, and the metric monitors (`metrics-*.json`, from `build-monitors.py`, [Monitoring](/monitor/metrics)). They have no actions yet; add a channel under Notifications.                                                                                                                                                                                                                                                                                                      |
| `opensearch/build-saved-objects.py`   | Writes the three dashboards (`saved-objects.ndjson`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `opensearch/init.sh`                  | The `opensearch-init` job: templates, indices, the 7-day metrics retention policy, Vector's write-only user and role (`rudrm_shipper`), monitors (replaced by name), saved objects. Safe to re-run; Vector starts only after it has finished.                                                                                                                                                                                                                                                                                                                                                                 |

**The usage dashboard shows**, over the last 30 days:

- counts: items protected, openings, shares, clips inserted in Word and in PowerPoint, email clips
  opened, prints, annotation saves;
- usage per day by event type;
- openings by tier and access, clips asked, inserted and opened by app, print and extension requests
  by step, and the most used items (by id, since titles aren't shipped).

It also counts prints without visible watermarks and refused attempts, and shows how long owners
took to answer print and extension requests (`waited_seconds`).

An annotation save is counted once when it makes new notes, however many. Inserting another copy of a
clip already in a document records nothing.

**Refused access.** `access.refused` records a signed-in person being told no (401 or 403) when
opening, sharing, clipping or printing, with the reason. The same person, action, item and reason is
recorded once in 10 minutes, and one person adds at most 100 in that time,
then one row with the reason "refusal limit reached"; nothing more of theirs is recorded until the
window ends. Requests with no accepted
certificate aren't recorded here; the server metrics count them. The audit dashboard lists refusals,
and device, certificate and leak-trace events.

**The audit dashboard shows:**

- counts: events, people, shares, revocations, chain-link breaks, server error lines;
- events by type over time, activity by hour of day, and a per-person, hour-of-day heatmap;
- leases per person over time;
- who did what: most active people, leases per person and channel, who shares with whom,
  Office clips, revocations by holder and reason, extension requests;
- error and warning lines by service, recent audit events and recent errors.

**Change it** in `build-saved-objects.py`, then
`docker compose --profile opensearch up opensearch-init`. Search anything else in Discover
(DQL, e.g. `event_type:share.created and target_email:carol*`).

**Shipping alerts** are two of the metric monitors ([Monitoring](/monitor/metrics)): **audit not
shipped** and **log shipping errors**.

**The audit and log indices name people**, unlike the metrics. Give access to them as you would to Admin →
Audit log. In production, use the security plugin's roles: a read-only analyst role on
`rudrm-*`, and field-level security if some readers shouldn't see emails.

**Postgres stays the record.** OpenSearch is a searchable copy. If it is lost, clear the
`audit_shipper_state` directory under `DRM_DATA_DIR` and restart `audit-shipper` to rebuild it. The replay is
idempotent.

## Why OpenSearch, not Loki (trial, 2026-12-12)

Both ran side by side with the same 2,248 audit events and the same logs.

|                         | Loki                                                                                                                                                       | OpenSearch                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Memory, images          | about 190 MB plus Grafana; 220 MB image                                                                                                                    | about 1.1 GB; 5.5 GB of images                                                |
| Late or replayed events | Hidden until their chunk flushes. Entries more than 1 h older than the newest in their stream are refused, and a replay of the full log had 1,635 refused. | Any order, any age; replays are idempotent by id                              |
| "Who did what"          | metric queries re-reading every line                                                                                                                       | exact aggregations, native heatmaps and tables                                |
| Access control          | Grafana logins; Loki has none                                                                                                                              | security plugin: roles, field- and document-level security                    |
| Detection               | Grafana or Loki rules                                                                                                                                      | Alerting monitors; Security Analytics (Sigma) and Anomaly Detection available |
| License                 | AGPL-3.0                                                                                                                                                   | Apache-2.0                                                                    |

The audit log is structured records that have to be complete and queryable by person, not a
log stream, so OpenSearch won despite the memory.

## Dev only, change for production

- **The Docker socket** is root on the host, so only `docker-proxy` has it. It lets Vector list
  containers and read their details and logs, and refuses everything else
  (`deploy/logging/docker-proxy.conf`). It cuts the environment variables from a container's
  details, and passwords come from files, not variables. What a service prints to its log still
  reaches Vector. In production,
  read the log files instead (Vector's `file` source) or use the platform's collector.
- **OpenSearch uses its demo certificates and demo internal users** (Dashboards signs in as
  `kibanaserver`/`kibanaserver`). Install real certificates, change every internal password,
  put Dashboards behind your SSO (OpenID Connect or SAML in the security plugin), and point
  Vector's `tls.ca_file` at your CA rather than `verify_certificate: false`.
- **Set your own secrets**: the files `opensearch_admin_password`, `vector_opensearch_password` (OpenSearch refuses one resembling the user name `vector`) and `audit_ship_token` ([Passwords](/configure/settings#passwords)).
- **One node, no replicas.** For production, run three nodes with one replica, and take
  snapshots, or accept rebuilding from Postgres.
- **Retention**: logs and metrics are one index per day. Metrics are deleted after 7 days
  (`rudrm-metrics-7d`); add an Index State Management policy for logs too. Keep `rudrm-audit` as long as Postgres keeps the audit
  log.
- **Vector buffers metrics and logs in memory**, so a Vector restart loses what it hadn't
  written yet. Audit events are safe (acknowledgements; Postgres keeps them); for the others use
  a disk buffer (`buffer.type: disk`) if gaps matter.

---
