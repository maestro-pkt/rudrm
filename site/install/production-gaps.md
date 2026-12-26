# What each setup still needs from the code

Use this table to see how far each setup is from production, before you start. Each row is a piece of
the server or agent and whether it is built. **Built? = No** means a code change, not configuration.
The setups are described in [How a deployment fits together](/guide/deployment-overview).

| Need | Dev | Prod, hardware | Prod, simulated/local | Built? |
|---|---|---|---|---|
| File KEK (`kms.ts`) | Yes | No | Fallback only | Yes |
| KEK in a key server (`KMS_PROVIDER=kmip` or `openbao`) | Optional (profiles `kms`, `openbao`) | Yes, KMS in front of the HSM | Yes (OpenBao, or Eviden KMS optionally with SoftHSM2 behind it) | Yes (tested with Eviden KMS 5.30.0 and OpenBao 2.7.3) |
| License signing in a key server (ML-DSA-65) | Optional | Yes, if the HSM has ML-DSA | Yes | Yes (key-server-held key; not on an HSM-held key) |
| Direct PKCS#11 from the server | No | Not needed with a KMS | No | **No** |
| Issuers from config instead of test CNs (`trust.ts`, `generations.json`) | Yes | Yes | Yes | Yes |
| CRL from CDP / live OCSP (`crl.ts`) | No | Yes | Optional (file copy works) | **No** (files are reread when they change; `trust-sync` or a scheduled job copies them in) |
| TPM device keys (`agent`, `DEVICE_REQUIRE_TPM`) | No | Yes | No (file + ACL + BitLocker) | Yes |
| TPM key attestation and PCR quote (`DEVICE_ATTESTATION`) | No | Yes | No | Yes, not yet run on a fleet PC |
| Device key held by a Windows service (`RudrmDevice`) | No | Yes | Yes | Yes (MSI; run on a test VM) |
| Prebuilt server image, no source mounts | No | Yes | Yes | Partly (`deploy/release.ps1` publishes one; the Compose files still build at start) |
| Shared pub/sub for more than one replica | No | Only to scale | No | **No** (one process) |
| MSI, GPO/Intune templates | Optional | Yes | Yes | Yes (MSI built and validated; installed on a test VM, P11 install checks not recorded as run) |
| Metrics, dashboards and alerts in OpenSearch, plus Prometheus/Grafana (`monitoring` profile) | Optional | Yes (+ notification channel, SSO) | Yes | Yes (server and log shipping, and Postgres with the `monitoring` profile; not the agent or add-ins) |
| Cross-site request refusal (T-21) | Yes | Yes | Yes | Yes |
| Audit log and server logs in OpenSearch, with alerting monitors | Optional | Yes, with real certs, SSO and replicas | Yes | Yes, dev configuration |
