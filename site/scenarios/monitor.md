# 12 · Monitoring and the audit chain

<DiagramZoom />

Nothing user-visible happens in this scenario — that is the point. Every request is counted (anonymously), every audited change is hash-chained, and all of it ships to OpenSearch, where an admin can verify the chain still holds and watch the alerts.

## What happens (no one acts)

The server emits metrics and audit rows continuously. Vector scrapes and ships them every 30 seconds. Dashboards and Alerting monitors read OpenSearch. An admin occasionally runs **Verify audit chain**.

## Behind the scenes

**Metrics, anonymous by design.** `utils/metrics.ts` keeps one prom-client registry on `globalThis`, served by `server.mjs` on a separate plain-HTTP port (`:9464`, compose-network only). Labels are bounded and never carry people or content: no user ids, emails, fingerprints, content ids, or titles; route ids become `:id`. Expensive steps are timed via `timed(op, fn)` wrappers (`mldsa_sign`, `kms_unwrap`, `watermark`, `s3_get`, `audit_append`, …) over `*Untimed` originals, and `appendAudit` counts every event by type — licenses, leases, shares, revocations are counted there, not per-route.

**Shipping with end-to-end acks.** Vector scrapes `:9464` every 30 s, reads container logs via the Docker API, and receives audit rows over HTTP from `audit-shipper.sh` (psql in the postgres image). The audit sink has end-to-end acknowledgements and a blocking buffer: the shipper advances its cursor in `/state/last-id` **only on Vector's 200**, which means OpenSearch has stored the batch. A crash before the 200 resends the batch; the document id is the audit id, so replays are idempotent. (Before 2026-12-12 Vector answered on receipt and 442 rows were lost on a restart — hence the ack.) Indices: `rudrm-audit` (stable id), `rudrm-logs-YYYY.MM.DD`, `rudrm-metrics-YYYY.MM.DD`. Only the metrics are deleted, after 7 days.

**The chain.** `appendAudit` (`server/server/utils/audit.ts`) serializes appends with a Postgres advisory lock (concurrent appends once forked the chain at entry 694 — the lock prevents recurrence), reads the previous hash (genesis = 64 zeros), and hashes canonical JSON: object keys recursively sorted, because Postgres `jsonb` does not preserve key order and a naive `JSON.stringify` would false-alarm on intact rows. Most appends ride the same transaction as the change they record (T-13), so a crash rolls both back together.

**Verification.** `GET /api/admin/audit/verify` (admin only) walks the table in id order recomputing every hash and link, reporting `ok` or the exact `brokenAtId` and reason. The shipper's `chain_ok` flag checks links only; verify remains the authority.

**Load-testing note.** The surest load script drives the real protocol (license → lease → segment → font) via `tests/lib/drm.mjs`, because the server accepts only the hybrid `X25519MLKEM768` key exchange and curl on Windows cannot negotiate it. Tools like k6 or autocannon should also work, but check first that they actually negotiate `X25519MLKEM768`.

## What the admin gets back

Dashboards in OpenSearch Dashboards (`127.0.0.1:5601`): "RUDRM – Server metrics", the audit timeline, log search; 13 Alerting monitors (lease burst, chain-link break, metrics gaps, shipping errors). A broken chain names the row; a silent `:9464` names the outage. The optional `monitoring` profile adds Prometheus and Grafana (`127.0.0.1:3300`) over the same endpoint — percentiles, Postgres metrics and its own alert rules; see [Metrics and alerts](/monitor/metrics).

## The three views

Architecture — server to OpenSearch, verify stays authoritative:

<figure class="diagram-zoom">
  <img src="/scenarios/monitor-arch.svg" alt="Architecture: server metrics and audit log, audit-shipper to Vector, Vector to OpenSearch, dashboards and audit-verify">
  <figcaption>The shipper checks links; only verify recomputes hashes. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — scrape, ship, verify:

<figure class="diagram-zoom">
  <img src="/scenarios/monitor-seq.svg" alt="Sequence: Vector scrapes metrics, shipper posts audit rows advancing cursor on 200, admin verifies the chain">
  <figcaption>Cursor moves only after Vector's 200 — stored, not merely received. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — three pipelines, one authority:

<figure class="diagram-zoom">
  <img src="/scenarios/monitor-wf.svg" alt="Activity: metrics scrape, audit rows, container logs all ship to OpenSearch; alerts fire and verify recomputes">
  <figcaption>Losing the shipper loses nothing already acked; losing verify's &quot;ok&quot; means investigating now. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Metrics and alerts](/monitor/metrics), [Logs and audit events](/monitor/logs-and-audit).
