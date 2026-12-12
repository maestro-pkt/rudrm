# Deploying RUDRM

This explains how to install and run RUDRM in three setups:

1. **[Development](#1-development)**: one machine, Docker Compose, the test PKI from `pki/make-pki.sh`.
   This is the only setup that has been run end to end.
2. **[Production with hardware and enterprise PKI](#2-production-hardware-hsm-tpm-enterprise-pki)**:
   a physical HSM for keys, TPM-bound device keys, and the organization's own CA for people's
   certificates.
3. **[Production with simulated or local trust](#3-production-simulated-hsm-tpm-local-pki)**:
   SoftHSM in place of the HSM, file-held device keys or a TPM simulator, and a PKI you run
   yourself.

> **Read this first.** The server code is written for setup 1. Setups 2 and 3 need code changes
> that **haven't been made**. Each section lists them, and so does [the summary
> table](#what-each-setup-needs-from-the-code). The open items in `docs/threat-model.md`
> (T-11 KEK file, T-12 single process, T-15 device key file) are the same gaps seen from the
> security side. Don't call a deployment "production" until you've closed the ones that apply.

## The parts

```mermaid
flowchart LR
  subgraph pc["Each managed Windows PC (one MSI)"]
    ext["Browser extension<br/>Chrome / Edge<br/>opens Tier E items in the protected viewer"]
    agent["rudrm-agent<br/>Tier E attestation, protected viewer,<br/>Office pipe"]
    addins["Office add-ins<br/>Word and PowerPoint clips"]
  end

  subgraph host["Server side"]
    server["Server<br/>Nuxt 4 / Nitro on Node ≥ 24.7<br/>server/server.mjs: mTLS, hybrid PQ key exchange<br/>Linux container, port 8443"]
    kms["KMS<br/>wraps each DEK under a KEK<br/>(server/server/utils/kms.ts)<br/>a file in dev"]
    pg[("Postgres 17<br/>users, certs, content metadata,<br/>licenses, the audit chain<br/>container or managed service")]
    s3[("Object store<br/>encrypted content blobs, any S3 API<br/>RustFS in dev, or managed S3")]
  end

  pki["PKI<br/>classical: server TLS, people's certificates<br/>PQ: devices, license signing<br/>pki/ in dev, your CAs in production"]

  ext -- "native messaging" --> agent
  addins -- "named pipe" --> agent
  ext -. "viewer page" .-> server
  agent -- "mTLS" --> server
  server --> kms
  server --> pg
  server --> s3
  pki -. "issues certs to" .-> server
  pki -. "issues certs to" .-> agent
```

The endpoint parts (agent, extension manifest, add-ins) ship as one MSI (`deploy/msi`). Group
Policy and Intune templates are in `deploy/policy`.

**Fixed points in every setup:**

- Node must be **24.7 or later**, because it bundles OpenSSL 3.5, which has ML-KEM and ML-DSA.
  Older Node or system OpenSSL can't run the server. The server image already uses a suitable
  Node.
- **mTLS has to reach the Node process.** A load balancer or reverse proxy that terminates TLS
  removes the client certificate, and then every request gets 401. Use TCP/TLS passthrough
  (layer 4), or put nothing in front of the server.
- **Run exactly one server process** (threat model T-12). Revocation push (`/api/events`) and
  attestation nonces are held in memory. If you run a second replica, revocations won't reach
  viewers connected to the other replica. A shared broker such as Redis would fix this, but it
  isn't built.
- **Back up the KEK together with the database.** Every content key is wrapped under it. If you
  lose the KEK, you lose all content. If someone gets the KEK and the database, they can read
  all content.

---

## 1. Development

Everything runs on one machine. Windows 11 is the main target, and Linux works for the server
and Tier D. The root `CLAUDE.md` and `docs/test-plan.md` phase 0 have more detail.

### Install

| Tool | Why | Windows |
|---|---|---|
| Docker Desktop | Runs the server, Postgres, RustFS and OCSP | `winget install Docker.DockerDesktop` |
| Node ≥ 24.7 (host, optional) | Tests and `tests/manual/*` scripts | `winget install OpenJS.NodeJS` |
| dotenvx | Decrypts `server/.env` | `npm i -g @dotenvx/dotenvx` |
| Rust + MSVC linker (Tier E only) | Builds `rudrm-agent` | `winget install Rustlang.Rustup`, plus VS Build Tools |
| Visual Studio 2026 + Office workload (Office only) | Builds the VSTO add-ins | See `office-addin/README.md` |

You also need **`server/.env.keys`**. It holds the private key that decrypts `server/.env`. It
isn't in git: get it from whoever runs the project, and never commit it.

### First start

```powershell
# 1. Test PKI (wipes and rebuilds pki/out every time)
cd pki
$env:MSYS_NO_PATHCONV=1
docker run --rm -v "${PWD}:/pki" -e HOME=/tmp --entrypoint sh alpine/openssl:latest /pki/make-pki.sh

# 2. Stack: app (:3000 plain HTTP), mTLS app (:8443), Postgres, RustFS, OCSP
cd ..\deploy
docker compose --profile pki up -d --build

# 3. Schema and sample people (alice, bob, carol, mallory, device-01)
docker compose exec -T nuxt-mtls npm run db:migrate
docker compose exec -T nuxt-mtls npm run db:seed
```

`nuxt-mtls` builds the app every time it starts, which takes 1-3 minutes. It's ready when its
log shows `RUDRM listening on https://0.0.0.0:8443`:

```powershell
docker compose logs -f nuxt-mtls
```

`curl` on Windows can't use `X25519MLKEM768`, so a curl check will fail even when the server is
fine. Watch the log instead.

### Browser

Follow `pki/README.md` → "Using the certs in Chrome / Edge":

1. Trust the classical root.
2. Import a person's `.p12` (password `drm-dev`).
3. Open https://localhost:8443.

The landing page shows which person you're signed in as.

### Endpoint (Tier E and Office), optional

```powershell
cd agent; cargo build --release
.\target\release\rudrm-agent.exe pipe-server --tray      # Office pipe, tray icon to pick the person
```

- Native-messaging registration for the extension: see `extension/README.md`.
- The add-ins: see `office-addin/README.md`.
- To install everything the way an end user gets it, build the MSI (`deploy/msi/README.md`).

Only these ports are published to the host:

| Port | What |
|---|---|
| 3000 | Dev UI, plain HTTP |
| 8443 | The mTLS app |
| 127.0.0.1:3300 | Grafana, with the `monitoring` profile |
| 127.0.0.1:5601 | OpenSearch Dashboards, with the `opensearch` profile |

Everything else talks over the compose network.

### Day to day

| Task | Command (from `deploy/`) |
|---|---|
| Start / stop | `docker compose --profile pki up -d` / `docker compose --profile pki down` |
| Pick up server code changes on :8443 | `docker compose --profile pki restart nuxt-mtls` (rebuilds) |
| UI work with hot reload | http://localhost:3000 (no mTLS, so API calls that need a cert fail) |
| New migration after editing `schema.ts` | `docker compose exec -T nuxt-mtls npx drizzle-kit generate --name <what>`, then `npm run db:migrate` the same way |
| Install an npm package | `docker compose exec -T nuxt-mtls npm install <pkg>` (`node_modules` is a container volume) |
| Add or remove a person | `.\pki\user-pki.ps1 add\|remove <email>`, then enrol the `.crt` under Admin → People |
| Tests | `cd tests; npm test` (about 10 s, stack must be up and seeded) |
| Reset the database | `docker compose down`, `docker volume rm drm_postgres_data`, `up`, migrate, seed |
| Reach Postgres, RustFS, OCSP, metrics or Prometheus from the host | Not published by default. Add `-f docker-compose.yml -f docker-compose.debug.yml` to the compose command; it publishes them on 127.0.0.1 (`$env:POSTGRES_HOST_PORT=15432` if Windows reserves 5432) |
| Monitoring | `docker compose --profile pki --profile monitoring up -d`, then http://127.0.0.1:3300 ([Monitoring](#monitoring)) |

After rebuilding the PKI, re-run `db:seed` and restart `nuxt-mtls`, because every certificate
fingerprint has changed.

**Dev is not secure, by design:**

- The KEK is `server/.kms/kek.bin`.
- Every CA key is on disk unencrypted.
- Postgres (`drm`/`drm`) and RustFS (`drm-rustfs`/`drm-rustfs-secret`) use fixed passwords.
  They aren't published to the host, but anything on the compose network can reach them.
- Device keys are PEM files.

Use dev on a trusted machine only.

---

## 2. Production: hardware HSM, TPM, enterprise PKI

Use this setup when keys must stay in hardware and people's certificates come from the
organization's existing CA, such as AD CS, Intune Cloud PKI or FreeIPA. `pki/README.md` →
"Production: what to keep, what to replace" explains why each piece goes where it does. This
section is the operator's runbook.

### Architecture

```mermaid
flowchart LR
  net["Internet / intranet"] -- "TCP passthrough" --> srv["Server host<br/>(1 process, :8443)"]
  srv --> pg[("Postgres<br/>private network, TLS, own credentials")]
  srv --> s3[("S3 bucket<br/>private endpoint, server-side encryption on")]
  srv --> hsm["HSM (PKCS#11 / vendor client)<br/>KEK + license-signing key"]
  srv -- "HTTP" --> crl["CRL / OCSP<br/>of each issuing CA"]
  pcs["Managed Windows PCs<br/>MSI: agent + add-ins + native host<br/>GPO / Intune policy, TPM-bound device key"] --> net
```

### Step 1: Prepare the PKI

| Piece | Source | Notes |
|---|---|---|
| Server TLS cert | Public CA (internet-facing) or enterprise web-server template | **Classical** ECDSA P-256/P-384. Browsers don't validate ML-DSA server certs. Automate renewal. |
| People's certificates | Enterprise CA with auto-enrolment (AD CS + GPO, Intune PKCS/SCEP, FreeIPA + certmonger) | ECDSA P-384, Client Authentication EKU, subject CN or email SAN = the person's email |
| PQ root | **Offline**: air-gapped machine or HSM partition | ML-DSA-65; used only to sign intermediates and its own CRL |
| PQ issuing CA | CA product or HSM with ML-DSA (EJBCA/Keyfactor, Thales Luna, Entrust nShield, Utimaco; check the vendor's current support) | Issues device certs and the license-signing cert |
| License-signing key | **In the HSM**, non-exportable | Signs every license and clip grant; the most valuable key in the system |
| CRL / OCSP | Served by the CA products at real CDP/AIA URLs | Must be reachable from the server |

### Step 2: Change the code (not done yet)

| Change | File | What to do |
|---|---|---|
| KEK in the HSM (T-11) | `server/server/utils/kms.ts` | Re-implement `wrapKey`/`unwrapKey` over PKCS#11 (for example the `pkcs11js` or `graphene-pk11` packages): `C_WrapKey`/`C_UnwrapKey` or AES-GCM encrypt/decrypt with a non-exportable AES-256 key. Keep the two signatures; nothing else calls the KEK. Existing content needs a one-off re-wrap from the old KEK. |
| License signing in the HSM | `server/server/utils/pqc.ts` (`license-signing.key` loader), `license-token.ts` | Replace the in-process `sign()` with an HSM ML-DSA-65 sign call. Verification can stay in Node with the cert's public key. |
| Trusted issuers by config | `server/server/middleware/mtls.ts` (`hierarchyFor()`), `server.mjs` (`ca:`) | The issuer CNs of the test PKI are hard-coded. Read a list of trusted issuing CAs, matched by key ID or fingerprint, from configuration. |
| People's cert enrolment | `server/server/utils/user-certs.ts` | Checks against `classical/intermediate/intermediate.crt`. Point it at the enterprise issuers, or map certs to people by email SAN on first use. Auto-renewal changes the fingerprint, so add remapping or people get locked out at renewal. |
| Revocation from the CA | `server/server/utils/crl.ts` | Reads CRL files from `PKI_OUT`. Fetch from each issuer's CDP on a schedule, and/or query OCSP. |
| TPM device keys (T-15) | `agent/src/device_key.rs` | Today it reads a PEM. Generate or import the key into the TPM through the Windows Platform Crypto Provider (NCrypt). Note that **TPM 2.0 has no ML-DSA**. Options: keep ML-DSA in software, sealed by a TPM key, and decrypted only in memory; or add a TPM ECDSA key and quote alongside it (plan.md §6). Neither is built. |
| Windows service (T-15) | `agent/` | The agent is a per-user process started from a Run key. A SYSTEM service plus the per-user helper is planned and not built. |

### Step 3: Run the server

Don't use `deploy/docker-compose.yml` as it is. It builds at start-up, bind-mounts the source,
publishes Postgres and RustFS on every interface, and uses fixed passwords. Instead:

1. **Build an image once:** `npm ci && npm run build`, and an entrypoint that runs
   `node server.mjs`. Publish only 8443.
2. **Configuration.** It goes in the encrypted `server/.env` through `dotenvx set`, or in your
   orchestrator's secret store.

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | Postgres with its own user and `sslmode=require` |
   | `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | A private bucket; turn on versioning and server-side encryption |
   | `PKI_OUT` | Directory holding the server cert/key and CA bundles, in the layout `server.mjs` expects (until step 2's config change) |
   | `PORT` / `HOST` | 8443 / 0.0.0.0 |
   | `RATE_LIMIT_BURST`, `RATE_LIMIT_PER_MIN` | Defaults 60 / 120 per cert and route group |
   | `KMS_KEK_PATH` | Unused once the KEK is in the HSM |

   Don't set `TLS_ALLOW_CLASSICAL_KEX`. It's for debugging only.
3. **Schema:** `npm run db:migrate` as a release step, before the new version starts.
4. **First admin:** `db:seed` loads the *test* people, so don't run it in production. Insert the
   first admin user and their certificate fingerprint once, by SQL or a one-off script that
   calls `insertUserWithNumber()`. Add everyone else under Admin → People.
5. **Single replica**, restarted by the orchestrator on failure. Health check: a TCP check on
   8443, or the log line `RUDRM listening`.

### Step 4: Install the endpoints

1. Enrol each PC's device: the PQ issuing CA issues a device cert, and the admin registers it
   (`devices` and `certs` rows with `public_key_spki_der`).
2. Install the MSI with the server, CA bundle, device id and key location
   (`deploy/msi/README.md`).
3. Push `deploy/policy`:
   - the ADMX for agent settings;
   - `browser-policy.ps1` for the Chrome/Edge lockdown;
   - `ExtensionInstallForcelist` for the helper extension;
   - `AutoSelectCertificateForUrls` so people's certs are chosen without a prompt.
4. Sign the add-ins with a real code-signing certificate, and push it to Trusted Publishers.

### Step 5: Operate

| Task | How |
|---|---|
| Add a person | The enterprise CA issues the cert (auto-enrolment). The admin adds the person and enrols the cert under Admin → People, or the mapping does it on first use (step 2). |
| Remove a person | Admin → People → Remove (disables them, revokes their certs, devices and licenses in the database). Also revoke the cert at the CA. |
| Lost or stolen PC | Revoke the device cert at the PQ CA and the device in the database. Their Tier E licenses stop at the next lease. |
| Rotate the license-signing key | Issue a new cert from the PQ CA and switch the HSM key label. Licenses already issued keep verifying against the old cert until they expire (hours). |
| Rotate the KEK | Create a new HSM key, re-wrap every `segments.wrapped_dek`, then retire the old key. |
| Check the audit chain | Admin → Audit log, or `GET /api/admin/audit/verify` |
| Back up | Postgres (PITR), the bucket (versioned), the HSM (vendor backup or a second HSM in the same security domain). All three restore together. |
| Upgrade | Build the image → `db:migrate` → replace the single replica. Open viewers reconnect and renew. |

---

## 3. Production: simulated HSM, TPM, local PKI

Use this setup for a pilot, a lab, or a small deployment without HSM hardware or an enterprise
CA. It's honest about one thing: **a software "HSM" or "TPM" is as strong as the host it runs
on.** It gives you the same interfaces as setup 2, so you can move to hardware later without code
changes. It doesn't give you hardware protection. Record that in your risk register.

### KEK and license signing: SoftHSM2

SoftHSM2 is a PKCS#11 token that stores keys encrypted on disk.

```sh
apt install softhsm2                                  # in the server image
softhsm2-util --init-token --free --label rudrm --so-pin <so-pin> --pin <user-pin>
# AES-256 KEK, non-extractable:
pkcs11-tool --module /usr/lib/softhsm/libsofthsm2.so --login --pin <user-pin> \
  --keygen --key-type AES:32 --label rudrm-kek --id 01 --sensitive
```

- This needs the same `kms.ts` PKCS#11 change as setup 2, so the code then works unchanged with
  a hardware HSM.
- SoftHSM2's ML-DSA support depends on the version (check `softhsm2-util --version` and the
  mechanism list). If it doesn't have ML-DSA, keep the license-signing key as an encrypted PEM
  (next point) until you have an HSM that does.
- Keep the token directory (`/var/lib/softhsm/tokens`) on its own volume.
- The user PIN is a secret: put it in the encrypted `.env` or the orchestrator's secret store.
- Back the token up with the database, never in the same place as the database backup.

**If you don't add PKCS#11 at all,** the minimum is the current file KEK with these controls:

- `KMS_KEK_PATH` on its own volume, readable only by the server's user (`0600`).
- Not inside the image and not inside the database backup.
- Its own backup, kept offline.

This is threat model T-11, still open. Say so in your risk register.

### Device keys: no TPM, or a TPM simulator

The agent can't use a TPM yet (setup 2, step 2). Until it can:

- **File key (what's built):**
  - Install the device key with the MSI under `C:\ProgramData\RUDRM\`.
  - Set its ACL to SYSTEM and the device's users only (`icacls ... /inheritance:r /grant
    SYSTEM:F /grant "<group>":R`).
  - Turn on BitLocker, so a stolen disk doesn't hand over the key.

  Copying the file copies the device (T-15). Keep device certs short-lived and revoke them
  quickly.
- **TPM simulator (for developing the TPM code):**
  - Microsoft's TPM 2.0 reference simulator, or `swtpm` on Linux, lets you build and test TPM
    sealing without hardware.
  - It's a test tool. Don't run it on production endpoints: its "TPM" state is an ordinary
    file.

### Local PKI, run properly

`pki/make-pki.sh` is **not** for production: it wipes and recreates every CA on each run, and
leaves every key unencrypted on disk. For a local PKI:

1. **Generate the hierarchies once** on an offline machine. You can adapt `make-pki.sh` and
   `openssl-ca.cnf` there, with OpenSSL ≥ 3.5 in `alpine/openssl`. Set real CRL/OCSP URLs (not
   `drm.local`), and encrypt each CA key with a passphrase (`-aes256`).
2. **Keep the two roots offline.** Copy only the intermediates' keys to the machine that issues
   certificates. That machine is the CA host, not the server: the server holds no CA key, as in
   dev.
3. **Issue and revoke people** on the CA host with `pki/user-pki.sh` or `user-pki.ps1`. These
   work against the classical intermediate. Copy the new CRL to the server's `PKI_OUT`; the
   server picks up changes in about 2 seconds. Enrol the `.crt` under Admin → People
   (`docs/user-management.md`).
4. **Use a CA product for the classical side**, if you want auto-enrolment and ACME. step-ca or
   EJBCA Community can be the classical hierarchy: point `mtls.ts` and `user-certs.ts` at it
   (setup 2, step 2). Keep the PQ hierarchy on OpenSSL 3.5 until your CA product signs ML-DSA.
5. **Serve the CRLs** over HTTP. Run OCSP with `openssl ocsp`, as the compose `ocsp-*` services
   do, but behind real DNS.
6. **Server TLS:** Let's Encrypt if the server is reachable from the internet, otherwise your
   local classical CA. Distribute its root by GPO, Intune or configuration management, never by
   asking people to import it.

### Run it

Run the server as in [setup 2, steps 3-5](#step-3-run-the-server), with these differences:

- **Docker Compose on one host is acceptable here.** The main compose file already publishes
  only 3000, 8443 and Grafana. Never use `docker-compose.debug.yml` in production. Use a
  production override that:
  - stops the plain-HTTP dev server on 3000;
  - sets your own passwords;
  - drops the source bind mounts;
  - runs a prebuilt image.

  For example (not tested yet):

  ```yaml
  # deploy/docker-compose.prod.yml  (docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile pki up -d)
  services:
    postgres:
      environment: { POSTGRES_PASSWORD_FILE: /run/secrets/pg_password }
    nuxt:
      profiles: ["dev-only"]          # don't start the plain-HTTP dev server
    nuxt-mtls:
      image: rudrm-server:1.0        # built once from server/Dockerfile + npm run build
      command: ["node", "server.mjs"]
      volumes: !override
        - /srv/rudrm/pki:/pki:ro     # server cert/key, CA bundles, current CRLs; no CA keys
        - /srv/rudrm/kms:/kms        # KEK file or SoftHSM token, own backup
      environment:
        PKI_OUT: /pki
        KMS_KEK_PATH: /kms/kek.bin
  ```

- **Firewall the host.** Only 8443 is open from outside, and 80 if you serve CRLs from it.
  Grafana stays on loopback, or behind your SSO; the metrics port (9464) is never published.
- **Back up three things together:** the Postgres volume, the RustFS volume, and the KEK/token
  volume. Test a restore: content opens only if all three match.

---

## Monitoring

RUDRM exposes Prometheus metrics, and `deploy/monitoring/` holds a ready Prometheus, Grafana and
postgres-exporter setup with four dashboards and alert rules.

### Start it (dev)

```powershell
cd deploy
docker compose --profile pki --profile monitoring up -d
# Grafana: http://127.0.0.1:3300   user admin, password $env:GRAFANA_ADMIN_PASSWORD (default rudrm-dev)
```

| Dashboard | What it answers |
|---|---|
| **RUDRM - Overview** (home) | Traffic, error rate, latency per route, 401/403/429 refusals, open viewers, CPU, memory, event-loop lag, GC |
| **RUDRM - Crypto & content pipeline** | p50/p95 of each expensive step: ML-DSA sign and verify, ML-KEM encapsulation, KMS wrap/unwrap, image watermarking, session-font generation, object store, audit append and audit-lock wait; audited events per minute |
| **RUDRM - Security signals** | Cross-site refusals (T-21), certificate refusals by reason, rate limiting by route group, 403s by route, grants, revocations and extensions, pushes to open viewers |
| **RUDRM - Postgres** | Connections, transactions, rollbacks, locks (the audit chain's advisory lock), cache hit ratio, size, deadlocks |

**Alert rules** (`monitoring/alerts.yml`):

- server down;
- 5xx rate;
- slow leases;
- event-loop lag;
- audit-lock contention;
- any cross-site refusal;
- a revoked certificate still being presented;
- rate limiting;
- failing audit appends;
- audit events not reaching OpenSearch, and Vector write errors (opensearch profile only).

There is no Alertmanager in dev: the rules show in Grafana under Alerting → Alert rules. In
production, add Alertmanager and route the rules to email or chat.

To change a dashboard, edit `monitoring/build-dashboards.py` and run it; don't edit the JSON, the
next run overwrites it. On a Windows bind mount Grafana may not notice the new files, so then
reload them:

```powershell
curl.exe -s -X POST -u admin:rudrm-dev http://127.0.0.1:3300/api/admin/provisioning/dashboards/reload
```

### What the server exposes

- `server.mjs` serves `GET /metrics` on its own plain-HTTP port, `METRICS_PORT` (default 9464;
  `0` turns it off), never on the mTLS port.
- In compose it isn't published. Prometheus scrapes `nuxt-mtls:9464` over the compose network.
- Metric names start with `rudrm_`:

  | Metric | What it is |
  |---|---|
  | `http_requests_total` / `http_request_duration_seconds` | Requests by route, method and status |
  | `op_duration_seconds{op}` | Timings of the expensive steps |
  | `audit_events_total{type}` | Audit appends by event type |
  | `mtls_rejections_total{reason}`, `rate_limited_total{group}`, `cross_site_blocked_total` | Refusals |
  | `sse_connections`, `sse_events_total` | Live streams |
  | `nodejs_*`, `process_*` | Node runtime |

**Labels never identify people or content**: no user ids, emails, fingerprints, content ids or
titles. Route ids are replaced by `:id`. Who did what stays in the audit log (Admin → Audit log),
where access is controlled. Keep it that way if you add metrics: monitoring systems are usually
read by more people than the audit log.

### Production

- **Keep it self-hosted.** Metrics describe how the system is used.
- **Prometheus** scrapes `server:9464` over a private network. In the hardware setup, also scrape:
  - the HSM vendor's exporter, if there is one;
  - `node_exporter` on the host;
  - your object store's metrics.
- **Grafana** sits behind the organization's SSO (Grafana supports OIDC/SAML), not the built-in
  admin password.
- **Logs and the audit log** go to OpenSearch ([Logs and audit events](#logs-and-audit-events)).
  The audit log in Postgres stays the source of truth: check the hash chain
  (`/api/admin/audit/verify`) before trusting a copy.
- **Not yet instrumented:**
  - `rudrm-agent`: no metrics endpoint. Use the Windows event log and Windows Performance Recorder
    for now.
  - The Office add-ins: watch Office's own add-in load-time and resiliency reports.
  - The browser viewer.

---

## Logs and audit events

Metrics say how much; the audit log and the server's logs say who and what. Both go to
**OpenSearch**, searched and charted in OpenSearch Dashboards. Everything is in
`deploy/logging/`.

```text
Postgres audit_log --> audit-shipper --HTTP--> Vector --+--> OpenSearch --> OpenSearch Dashboards
container logs ---------- Docker API ------->  Vector --+     (rudrm-audit, rudrm-logs-*)
```

### Start it

```powershell
cd deploy
docker compose --profile pki --profile opensearch up -d
# http://127.0.0.1:5601  admin / $env:OPENSEARCH_ADMIN_PASSWORD (default Rudrm-Dev-2026)
# Dashboards -> "RUDRM - Audit & logs (OpenSearch)"; Alerting -> the two monitors
```

Add `--profile monitoring` for Grafana: the Overview dashboard's last row shows audit events
audited, shipped and stored side by side.

It needs about 1.1 GB of the Docker VM's memory: OpenSearch with a 512 MB heap, plus about
250 MB for Dashboards. The first start downloads about 5.5 GB of images.

### The parts

| Part | What it does |
|---|---|
| `audit-shipper.sh` | Reads new `audit_log` rows every 2 s and POSTs them to Vector as JSON lines. Records a batch as sent only after Vector accepts it, and keeps its place in the `audit_shipper_state` volume. Adds the actor's and target's emails, the hour of day, and `chain_ok` (does `prev_hash` match the row before; `/api/admin/audit/verify` remains the real check). Reads the database, never writes it. |
| `vector.yaml`, `vector-entrypoint.sh` | The collector. Inputs: the shipper's posts (basic auth, `AUDIT_SHIP_TOKEN`) and the RUDRM containers' logs (Docker API, with multi-line Node errors joined into one event). Writes `rudrm-audit`, using the audit id as the document id so a replay overwrites, and `rudrm-logs-YYYY.MM.DD`. Exposes its counters to Prometheus (job `vector`). Signs in to OpenSearch as its own `vector` user, which can only create `rudrm-*` indices and add documents to them: it can't read, delete or administer anything. |
| `opensearch/template-*.json` | Index mappings. `detail` is a `flat_object`, so new keys can't explode the mapping; the fields worth aggregating are lifted to the top level by the shipper. |
| `opensearch/monitors/*.json` | Alerting monitors, every 5 minutes: **lease burst** (one person, more than 20 leases in 10 minutes) and **audit chain link break**. They have no actions yet; add an email or webhook destination in Alerting. |
| `opensearch/build-saved-objects.py` | Writes the dashboard (`saved-objects.ndjson`). |
| `opensearch/init.sh` | The `opensearch-init` job: templates, indices, Vector's write-only user and role (`rudrm_shipper`), monitors (replaced by name), saved objects. Safe to re-run; Vector starts only after it has finished. |

**The dashboard shows:**

- counts: events, people, shares, revocations, chain-link breaks, server error lines;
- events by type over time, activity by hour of day, and a per-person, hour-of-day heatmap;
- leases per person over time;
- who did what: most active people, leases per person and channel, who shares with whom,
  Office clips, revocations by holder and reason, extension requests;
- error and warning lines by service, recent audit events and recent errors.

**Change it** in `build-saved-objects.py`, then
`docker compose --profile opensearch up opensearch-init`. Search anything else in Discover
(DQL, e.g. `event_type:share.created and target_email:carol*`).

**Prometheus alerts:**

- `RudrmAuditNotShipped`: audited events aren't reaching OpenSearch;
- `RudrmLogShippingErrors`: Vector can't write.

Both are silent when the profile isn't running.

**These indices name people**, unlike the metrics. Give access to them as you would to Admin →
Audit log. In production, use the security plugin's roles: a read-only analyst role on
`rudrm-*`, and field-level security if some readers shouldn't see emails.

**Postgres stays the record.** OpenSearch is a searchable copy. If it is lost, clear the
`audit_shipper_state` volume and restart `audit-shipper` to rebuild it. The replay is
idempotent.

### Why OpenSearch, not Loki (trial, 2026-12-12)

Both ran side by side with the same 2,248 audit events and the same logs.

| | Loki | OpenSearch |
|---|---|---|
| Memory, images | about 190 MB plus Grafana; 220 MB image | about 1.1 GB; 5.5 GB of images |
| Late or replayed events | Hidden until their chunk flushes. Entries more than 1 h older than the newest in their stream are refused, and a replay of the full log had 1,635 refused. | Any order, any age; replays are idempotent by id |
| "Who did what" | metric queries re-reading every line | exact aggregations, native heatmaps and tables |
| Access control | Grafana logins; Loki has none | security plugin: roles, field- and document-level security |
| Detection | Grafana or Loki rules | Alerting monitors; Security Analytics (Sigma) and Anomaly Detection available |
| Licence | AGPL-3.0 | Apache-2.0 |

The audit log is structured records that have to be complete and queryable by person, not a
log stream, so OpenSearch won despite the memory.

### Dev only, change for production

- **Vector reads logs through the Docker socket**, which is root on the host. In production,
  read the log files instead (Vector's `file` source) or use the platform's collector.
- **OpenSearch uses its demo certificates and demo internal users** (Dashboards signs in as
  `kibanaserver`/`kibanaserver`). Install real certificates, change every internal password,
  put Dashboards behind your SSO (OpenID Connect or SAML in the security plugin), and point
  Vector's `tls.ca_file` at your CA rather than `verify_certificate: false`.
- **Set your own secrets**: `OPENSEARCH_ADMIN_PASSWORD`, `VECTOR_OPENSEARCH_PASSWORD` (OpenSearch refuses one resembling the user name `vector`) and `AUDIT_SHIP_TOKEN`.
- **One node, no replicas.** For production, run three nodes with one replica, and take
  snapshots, or accept rebuilding from Postgres.
- **Retention**: logs are one index per day. Add an Index State Management policy to delete
  them after your retention period. Keep `rudrm-audit` as long as Postgres keeps the audit
  log.
- **The shipper's 200 means "in Vector's buffer"**, not "stored". If Vector restarts with
  events still buffered, they're lost from OpenSearch. `RudrmAuditNotShipped` notices the
  gap; re-ship as above.

---

## What each setup needs from the code

| Need | Dev | Prod, hardware | Prod, simulated/local | Built? |
|---|---|---|---|---|
| File KEK (`kms.ts`) | Yes | No | Fallback only | Yes |
| PKCS#11 KEK | No | Yes | SoftHSM | **No** |
| HSM license signing | No | Yes | If SoftHSM has ML-DSA | **No** |
| Issuers from config instead of test CNs (`mtls.ts`, `user-certs.ts`, `server.mjs`) | No | Yes | Only with a CA product | **No** |
| CRL from CDP / live OCSP (`crl.ts`) | No | Yes | Optional (file copy works) | **No** (file reload is built) |
| TPM device keys / quote (`agent`) | No | Yes | No (file + ACL + BitLocker) | **No** |
| Agent as a Windows service | No | Yes | Optional | **No** |
| Prebuilt server image, no source mounts | No | Yes | Yes | **No** (compose builds at start) |
| Shared pub/sub for more than one replica | No | Only to scale | No | **No** (one process) |
| MSI, GPO/Intune templates | Optional | Yes | Yes | Yes (MSI built and validated, never installed on a clean PC) |
| Prometheus metrics, Grafana dashboards, alert rules | Optional | Yes (+ Alertmanager, SSO) | Yes | Yes (server and Postgres; not the agent or add-ins) |
| Cross-site request refusal (T-21) | Yes | Yes | Yes | Yes |
| Audit log and server logs in OpenSearch, with alerting monitors | Optional | Yes, with real certs, SSO and replicas | Yes | Yes, dev configuration |
