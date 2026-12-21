3. Monitoring performance

- Server timing: OpenTelemetry for Node, sent to a self-hosted Prometheus + Grafana (or Tempo/Jaeger). Add spans around the steps most likely to be slow:
  - license signing (ML-DSA);
  - lease issuance (unwrapping each content key, plus ML-KEM encapsulation);
  - image watermarking (sharp);
  - generating the per-session font (opentype.js + WOFF2), probably the most expensive step.
- The Node process: everything runs in one process, so event-loop delay is the most important health number (perf_hooks.monitorEventLoopDelay). Use clinic doctor / clinic flame or node --cpu-prof to find hot spots. Image and font work run on the main thread.
- Postgres: pg_stat_statements plus postgres_exporter. Also watch the lock that serializes audit-log writes (pg_locks); it's a likely bottleneck under load.
- Containers: docker stats or cAdvisor. Measure object-store latency from the server side.
- Load testing: a Node script built on tests/lib/drm.mjs (license → lease → segment → font) is the surest option, since the server only accepts the hybrid post-quantum key exchange and curl on Windows can't do it. autocannon or k6 should also work, but check that they negotiate the hybrid post-quantum key exchange (X25519MLKEM768) first.
- Agent and Office: the tracing crate for timings inside drm-agent; Windows Performance Recorder/Analyzer or PerfView for the add-ins. Also check Office's own add-in load times, because Office disables add-ins it decides are slow to start.
- Browser viewer: performance.mark around decryption and rendering, collected through the Playwright scripts. DevTools is turned off by policy on Tier E machines.
- Privacy: keep keys, plaintext, emails and certificate fingerprints out of traces and metrics, and keep the monitoring stack self-hosted.

If you want, I can add a /metrics endpoint that requires a client certificate, plus timing around those hot spots.

- Metrics: the server exposes Prometheus metrics on its own port, 9464, which isn't published to the host. They cover:
  - requests by route and status;
  - timings for each expensive step (ML-DSA, ML-KEM, key wrapping, watermarking, font generation, object store, audit-log writes and lock waits);
  - audited events by type;
  - certificate refusals, rate limiting and cross-site refusals;
  - live viewer connections and the Node runtime.
- Privacy: no metric label carries a person or a piece of content, and test P9-52 checks this.
- Running it: docker compose --profile pki --profile monitoring up -d, then Grafana at http://127.0.0.1:3300 (admin / pq-drm-dev).
- Dashboards: Overview, Crypto & pipeline, Security signals and Postgres. All four load with live data, and every panel query returns results. The status-class graph had a broken query; I fixed it in build-dashboards.py.
- Alerts: 9 rules, which Prometheus's own checker accepts. Only the cross-site alert is firing, from the attack test.
- One quirk: on this Windows bind mount Grafana didn't pick up regenerated dashboards by itself. deploy/README.md now gives the reload command.

Mainstream free alternatives you can self-host

- Grafana Loki plus Grafana alert rules: the smallest step, since Grafana is now running. Send the container logs and the audit log there and alert on queries.
- Wazuh (GPL): a full SIEM with rules, agents and compliance reports. Heavier to run.
- OpenSearch (Apache 2.0): has Security Analytics (Sigma rules) and Anomaly Detection.
- Elastic (has an AGPL option), Graylog Open (SSPL), and Security Onion (a whole network-security distribution).

Recommendation: send the audit events to Loki or OpenSearch and write alert rules for the patterns we care about first, such as many leases in a short time, clips at unusual hours, or share chains. Consider tirreno later only if you want a per-person risk score with a review screen. Either way, the hash-chained audit log stays the record of truth.
