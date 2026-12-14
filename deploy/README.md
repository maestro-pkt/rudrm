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
> that **haven't been made**, except the key backend: the KEK and the license-signing key can
> live in a KMIP server ([Key backends](#key-backends-kek-and-license-signing)). Each section lists them, and so does [the summary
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
    kms["KMS<br/>wraps each DEK under a KEK, signs licenses<br/>(server/server/utils/kms.ts)<br/>a file in dev, or a KMIP server"]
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
  (layer 4), or put nothing in front of the server. The `proxy` profile is a working example
  ([Single front door](#single-front-door-passthrough-proxy)).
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
| 127.0.0.1:5601 | OpenSearch Dashboards (logs, audit, metrics, alerts), with the `opensearch` profile |
| 127.0.0.1:443 | The passthrough proxy, with the `proxy` profile ([Single front door](#single-front-door-passthrough-proxy)) |

Everything else talks over the compose network.

On an installed machine (the MSI) the device key is not a file: the `RudrmDevice` service holds
it, made in the TPM by `rudrm-agent enroll` and enrolled by an administrator
(`docs/user-management.md`, "Enrol a device"). Set `DEVICE_REQUIRE_TPM=1` in the server's
environment to refuse devices that have no TPM key; leave it unset while development machines
still sign with a PEM file.

**Company machine certificates.** A new machine that shows a valid certificate from your own CA
(Intune SCEP/PKCS, AD CS) is enrolled with no one approving it; any other machine waits in the
console queue. Put the company CA certificate(s) as `*.crt` and its CRL(s) as `*.crl` in one folder
and point `DEVICE_ENROL_CA_DIR` at it (compose mounts `pki/out` at `/pki`; the default is
`/pki/enrol-ca`). The folder is read on every request, so a refreshed CRL applies at once - keep it
current, because an expired CRL sends every machine to the queue. The certificate needs the
client-authentication purpose and a DNS name; the first DNS name is the machine's identity, and
enrolling a new key under the same identity (a re-image) retires the old device. A machine admitted
this way must show its certificate again within `DEVICE_REVERIFY_DAYS` (default 90) or it stops
being accepted. Only the leaf's CRL is checked, so revoking an intermediate CA needs the folder
changed too. For testing, `pki/test-machine-ca.sh` builds a throwaway company CA.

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
| Reach Postgres, RustFS, OCSP, metrics or OpenSearch from the host | Not published by default. Add `-f docker-compose.yml -f docker-compose.debug.yml` to the compose command; it publishes them on 127.0.0.1 (`$env:POSTGRES_HOST_PORT=15432` if Windows reserves 5432) |
| Monitoring | `docker compose --profile pki --profile opensearch up -d`, then http://127.0.0.1:5601 ([Monitoring](#monitoring)) |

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
  srv -- "KMIP, mTLS" --> hsm["KMS (KMIP), keys in an HSM<br/>KEK + license-signing key"]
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
| ~~KEK in the HSM (T-11)~~ **Built for KMIP** | `server/server/utils/kms.ts`, `kmip.ts` | `KMS_PROVIDER=kmip`: a KMIP server wraps the DEKs; put it in front of the HSM. `npm run kms:rewrap` moves existing content. See [Key backends](#key-backends-kek-and-license-signing). A direct PKCS#11 backend isn't built. |
| ~~License signing in the HSM~~ **Built for KMIP** | `server/server/utils/license-signer.ts` | The KMS signs (ML-DSA-65); the server verifies against `LICENSE_SIGNING_CERT`. Your HSM must do ML-DSA for the key to be in hardware. |
| Trusted issuers by config | `server/server/middleware/mtls.ts` (`hierarchyFor()`), `server.mjs` (`ca:`) | The issuer CNs of the test PKI are hard-coded. Read a list of trusted issuing CAs, matched by key ID or fingerprint, from configuration. |
| People's cert enrolment | `server/server/utils/user-certs.ts` | Checks against `classical/intermediate/intermediate.crt`. Point it at the enterprise issuers, or map certs to people by email SAN on first use. Auto-renewal changes the fingerprint, so add remapping or people get locked out at renewal. |
| Revocation from the CA | `server/server/utils/crl.ts` | Reads CRL files from `PKI_OUT`. Fetch from each issuer's CDP on a schedule, and/or query OCSP. |
| TPM key attestation (T-15) | `agent/src/enroll.rs`, `server/api/admin/devices.post.ts` | Keys are made in the TPM (`rudrm-agent enroll`: ECDSA P-256 to sign, RSA to seal the ML-DSA seed, since **TPM 2.0 has no ML-DSA**), but enrolment trusts the administrator that they are. Verify the EK certificate chain and a key attestation claim at enrolment, and a PCR quote at attestation. Not built. |
| Signed agent binaries | `deploy/msi` | The MSI installs the `RudrmDevice` service and the per-user pipe server, but neither the exe nor the MSI is Authenticode-signed. Sign both with the organisation's certificate. |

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
   | `KMS_PROVIDER` | `kmip` ([Key backends](#key-backends-kek-and-license-signing)) |
   | `KMIP_URL`, `KMIP_CLIENT_CERT`, `KMIP_CLIENT_KEY`, `KMIP_CA` | The KMS, and the server's certificate for it |
   | `KMIP_KEK_ID`, `KMIP_LICENSE_KEY_ID`, `LICENSE_SIGNING_CERT` | The two key ids, and the signing key's certificate from your PQ CA |
   | `KMS_KEK_PATH` | Only while content wrapped by the old file KEK remains; remove it after `npm run kms:rewrap` |

   Don't set `TLS_ALLOW_CLASSICAL_KEX`. It's for debugging only.
3. **Schema:** `npm run db:migrate` as a release step, before the new version starts.
4. **First admin:** `db:seed` loads the *test* people, so don't run it in production. Insert the
   first admin user and their certificate fingerprint once, by SQL or a one-off script that
   calls `insertUserWithNumber()`. Add everyone else under Admin → People.
5. **Single replica**, restarted by the orchestrator on failure. Health check: a TCP check on
   8443, or the log line `RUDRM listening`.

### Step 4: Install the endpoints

1. Install the MSI with the server and CA bundle (`deploy/msi/README.md`).
2. Enrol each PC's device (`docs/user-management.md`, "Enrol a device"): `rudrm-agent enroll`
   makes the key in the TPM, the PQ issuing CA issues a device cert for it, and the admin
   registers it (`POST /api/admin/devices`).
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
| Rotate the license-signing key | Create a new key in the KMS, issue its cert from the PQ CA, set `KMIP_LICENSE_KEY_ID` and `LICENSE_SIGNING_CERT`, restart. The server verifies against the current cert only, so licenses signed by the old key stop verifying and clients fetch new ones. |
| Rotate the KEK | Create a new key in the KMS and set `KMIP_KEK_ID`. Old DEKs keep opening (each records its key id); `npm run kms:rewrap -- --all` moves them, then retire the old key. |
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

- RUDRM doesn't talk PKCS#11 itself. Run Eviden KMS with `--hsm-model softhsm2` in front of the
  token ([Key backends](#key-backends-kek-and-license-signing)); moving to a hardware HSM is then
  a KMS setting. The official KMS image lacks the SoftHSM2 library, and this hasn't been tried.
- SoftHSM2's ML-DSA support depends on the version (check `softhsm2-util --version` and the
  mechanism list). If it doesn't have ML-DSA, keep the license-signing key as an encrypted PEM
  (next point) until you have an HSM that does.
- Keep the token directory (`/var/lib/softhsm/tokens`) on its own volume.
- The user PIN is a secret: put it in the encrypted `.env` or the orchestrator's secret store.
- Back the token up with the database, never in the same place as the database backup.

**Without an HSM,** Eviden KMS on its own (profile `kms`, `KMS_PROVIDER=kmip`) still takes both
keys out of the server process and its backups. **If you use neither,** the minimum is the file
KEK with these controls:

- `KMS_KEK_PATH` on its own volume, readable only by the server's user (`0600`).
- Not inside the image and not inside the database backup.
- Its own backup, kept offline.

This is threat model T-11, still open for the file KEK. Say so in your risk register.

### Device keys: no TPM, or a TPM simulator

The agent keeps the device key in a TPM 2.0 (setup 2, step 2). For a machine without one:

- **File key:**
  - Set the MSI's device id and key location; keep the key under `C:\ProgramData\RUDRM\`.
  - Set its ACL to SYSTEM only: the `RudrmDevice` service is what reads it.
  - Turn on BitLocker, so a stolen disk doesn't hand over the key.

  Copying the file copies the device (T-15). Keep device certs short-lived and revoke them
  quickly, and leave `DEVICE_REQUIRE_TPM` unset.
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
  only 3000, 8443 and OpenSearch Dashboards (loopback). Never use `docker-compose.debug.yml` in production. Use a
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
  OpenSearch Dashboards stays on loopback, or behind your SSO; the metrics port (9464) is never published.
- **Back up three things together:** the Postgres volume, the RustFS volume, and the KEK: the
  file, or the KMS's own backup (and the HSM's, behind it). Test a restore: content opens only if all three match.

---

## Key backends (KEK and license signing)

The two most valuable keys in RUDRM are the **KEK**, which wraps every segment's DEK, and the
**license-signing key**, which signs licenses, clip grants and attestation tokens. One setting
picks where both live:

| `KMS_PROVIDER` | KEK | License-signing key | Use it for |
|---|---|---|---|
| `file` (default) | `server/.kms/kek.bin` (`KMS_KEK_PATH`), made on first use | `pki/out/pq/license/license-signing.key`, in the server's memory | Development |
| `kmip` | A non-exportable AES-256 key in a KMIP 2.1 server (`KMIP_KEK_ID`, default `rudrm-kek`) | A non-exportable ML-DSA-65 key in the same server (`KMIP_LICENSE_KEY_ID`, default `rudrm-license`), certified by the PQ intermediate (`KMIP_LICENSE_CERT`) | Testing the move to an enterprise KMS or HSM; KMIP is what Thales, Entrust and Fortanix speak |
| `openbao` | A non-exportable `aes256-gcm96` key in OpenBao's Transit engine (`OPENBAO_KEK_KEY`, default `rudrm-kek`) | A non-exportable `mldsa-65` Transit key (`OPENBAO_LICENSE_KEY`, default `rudrm-license`), certified the same way (`OPENBAO_LICENSE_CERT`) | An open-source key server with no usage limits (MPL-2.0); Vault-style API |

`LICENSE_SIGNING_CERT` overrides the certificate path for either key server.
`LICENSE_SIGNER=file|kmip|openbao` overrides the provider for the signing key alone, for example a KMS
for the KEK while the signing key waits for an HSM with ML-DSA.

With `kmip` or `openbao`, the keys never reach the RUDRM server: it sends a DEK and gets it back
wrapped, and sends the bytes to sign and gets the signature back (`server/server/utils/kmip.ts`,
KMIP JSON over HTTPS; `openbao.ts`, OpenBao's Transit REST API; both over mTLS). Verification stays in the server, against the certificate, and every
signature the KMS returns is checked before it's used, so a key that doesn't match its
certificate fails the first request rather than a client later.

### Try it: Eviden KMS (profile `kms`)

[Eviden KMS](https://docs.cosmian.com/key_management_system/) (formerly Cosmian KMS) 5.30.0
stands in for an enterprise KMS. It speaks KMIP, does ML-DSA-65 signing, and can itself keep
keys in a PKCS#11 HSM.

```powershell
# from deploy/
$env:KMS_PROVIDER = "kmip"
docker compose --profile pki --profile kms up -d
# then, from tests/: npm test   (P9-58 to P9-62 cover the backend)
```

The profile adds four services, none published to the host:

| Service | What it does |
|---|---|
| `kms-certs` (one-shot) | Issues the KMS's TLS certificate (`DNS:kms`) and the server's client certificate (`CN=rudrm-server`) from the dev classical intermediate (`deploy/kms/make-kms-certs.sh tls`) |
| `kms` | `ghcr.io/cosmian/kms:5.30.0`, SQLite in volume `kms_data`. Accepts only client certificates from our classical CA; the certificate's CN is the KMS user, so the keys belong to `rudrm-server` |
| `kms-init` (one-shot) | Creates `rudrm-kek` and the `rudrm-license` key pair, both marked Sensitive (not exportable), and exports the public half (`deploy/kms/kms-init.sh`). Safe to rerun |
| `kms-license-cert` (one-shot) | Certifies that public key with the PQ intermediate (`make-kms-certs.sh license`). There's no CSR, because the private key can't leave the KMS to sign one |

### Try it: OpenBao (profile `openbao`)

[OpenBao](https://openbao.org) is the Linux Foundation's MPL-2.0 fork of HashiCorp Vault. Its
Transit engine has ML-DSA-65 keys (`type=mldsa-65`), which sign plain ML-DSA-65 with an empty
context, so `node:crypto` verifies them unchanged (checked against 2.7.3).

```powershell
# from deploy/
$env:KMS_PROVIDER = "openbao"
docker compose --profile pki --profile openbao up -d
```

| Service | What it does |
|---|---|
| `openbao-certs` (one-shot) | Same script as `kms-certs`, for `DNS:openbao`, into volume `openbao_certs` |
| `openbao` | `ghcr.io/openbao/openbao:2.7.3`, one-node raft storage in `openbao_data` (2.x has no `file` storage). TLS 1.3 only, and every client must present a certificate from our classical CA (`deploy/openbao/openbao.hcl`) |
| `openbao-init` (one-shot) | Initialises OpenBao on first start and unseals it on every start; creates `rudrm-kek` and `rudrm-license` (not exportable); enables certificate login with role `rudrm-server` (only that CN); writes a policy that allows encrypt and decrypt on the KEK and sign on the license key, nothing else (`deploy/openbao/openbao-init.sh`). Safe to rerun |
| `openbao-license-cert` (one-shot) | Certifies the license key's public half with the PQ intermediate |

The server logs in with its certificate and gets a one-hour token, renewed by logging in again.
P9-60 checks that the token can't export, read or reconfigure the keys, and that alice's
certificate, from the same CA, can't log in.

**Dev only in this profile:** the unseal key and root token sit in volume `openbao_init`
(mounted only into `openbao-init`), and OpenBao stays sealed after a restart until `docker
compose up` reruns `openbao-init`. Production uses auto-unseal (an HSM or cloud KMS seal),
revokes the root token after setup, and runs three raft nodes.

### Either key server

Clients get the signing certificate from `GET /api/license/signer`; with a key server it isn't
`pki/out/pq/license/license-signing.crt` any more.

**Switching providers.** `segments.wrapped_dek` records which backend wrapped each DEK
(`kmip:<key id>:...`, `openbao:<key name>:vault:v<n>:...`, or no prefix for the file KEK), and unwrapping follows that, not the
current setting. Content made before a switch keeps opening as long as the old backend is still
there. To move it, run `docker compose exec -T nuxt-mtls npm run kms:rewrap` (add `--content
<id>` for one item, `--all` to redo every row after a KEK rotation). The ciphertext in the object
store doesn't change. Going back to `file` works the same way: run the rewrap with
`KMS_PROVIDER=file` **before** stopping the key server, or every item made under it stops
opening. The rewrap also moves content directly between `kmip` and `openbao`, as long as both
are up.
Licenses already issued were signed by the old key and stop verifying; viewers just ask for a new
one.

**Dev only in the `kms` profile:**

- The TLS and client certificates aren't in the CA's index, so the CRL can't revoke them, and
  any certificate from the classical CA can log in to the KMS as its own user. It can't use
  RUDRM's keys (P9-60 checks that), but production should issue service identities from their
  own intermediate and give the KMS only that CA.
- The KMS stores its objects in SQLite without its own KEK, and its audit log is off.
- Its licence is BSL 1.1: production use is free up to 2 vCPUs. Check the terms before
  bundling it.

### Moving to an enterprise KMS or HSM

| Target | What changes |
|---|---|
| Another KMIP server with the JSON binding | `KMIP_URL`, the client certificate and CA, and the key ids. Create the two keys there (see `kms-init.sh` for the attributes), certify the public key with your PQ CA, set `LICENSE_SIGNING_CERT` |
| A KMIP server with the binary binding only (port 5696, TTLV) | `kmip.ts` needs a TTLV encoder. Its four calls (Encrypt, Decrypt, Sign, and the error format) are the whole surface |
| A PKCS#11 HSM | Put Eviden KMS in front of it (`--hsm-model`, `--hsm-slot`, `--hsm-password`; keys are addressed as `hsm::<slot>::<label>`), so RUDRM still speaks KMIP. Eviden's docs list AES-GCM on HSM keys but not ML-DSA signing, so check the HSM's ML-DSA support and keep `LICENSE_SIGNER=kmip` on a KMS-held key until it has it. The official image doesn't include the SoftHSM2 library, so a SoftHSM2 test needs an image that adds it. Not tried yet |
| HashiCorp Vault | The Transit API is the same as OpenBao's (`OPENBAO_ADDR` and friends), but check that your Vault edition has ML-DSA keys; if not, use it for the KEK only and keep `LICENSE_SIGNER` elsewhere |
| An HSM behind OpenBao | An HSM can hold OpenBao's unseal key (check which auto-unseal types your version has); the Transit keys themselves still live in OpenBao's storage, encrypted under it. For keys inside the HSM, put a KMIP server in front of it (row above). Not tried |
| A cloud KMS (AWS, Azure, GCP) | No KMIP: a new backend in `kms.ts`/`license-signer.ts` with the same two functions each. Check ML-DSA support per provider |

A direct PKCS#11 backend in the server isn't built: it needs a native Node addon, and the KMS
already speaks PKCS#11 to HSMs.

---

## Single front door (passthrough proxy)

The app needs no reverse proxy: `server.mjs` does its own TLS, client certificates and hybrid
key exchange. The `proxy` profile adds one port for everything, **without decrypting the app's
traffic**:

```text
:443 ──┬─ logs.localhost ──── nginx does TLS ─> opensearch-dashboards:5601
(nginx) └─ anything else ─── TCP passthrough ──> nuxt-mtls:8445 (TLS, mTLS, X25519MLKEM768 there)
```

nginx picks the route from the host name the client sends in its TLS hello (SNI), which it can
read without decrypting. Chrome and Edge resolve `*.localhost` to 127.0.0.1, so dev needs no
hosts-file entries.

### Start it

```powershell
cd deploy
docker compose --profile pki --profile proxy up -d       # add --profile opensearch for the admin route
# https://localhost/            the app (same certificate prompt as :8443)
# https://logs.localhost/       OpenSearch Dashboards
```

**Options**: `PROXY_HOST_PORT` if 443 is taken; `PROXY_BIND=0.0.0.0` to serve other machines,
such as the test VMs (the default is 127.0.0.1). Port 8443 stays published, so both paths
work side by side.

### Why passthrough, and not nginx doing the TLS

The server uses the whole client certificate, not only the person's name:

- the fingerprint, which licenses are bound to (`cnf.x5t#S256`) and which finds the person;
- the serial number, checked against the CRL on every request;
- whether our CA issued it.

If nginx did the TLS, it would have to pass the certificate on in a header. Nuxt would then have
to trust that header, and any way past nginx would let a caller be anyone. nginx would also need
OpenSSL 3.5 or later for `X25519MLKEM768`, the only key exchange the server accepts. Passthrough
avoids all of that: nginx never sees a certificate or any content.

### The client's address: PROXY protocol

Behind a passthrough proxy, every connection comes from the proxy. That matters for the rate
limits on requests without a client certificate (device attestation, threat model T-16), which
count per address: everyone would share one limit. So nginx starts each connection with a
one-line [PROXY protocol](https://www.haproxy.org/download/2.9/doc/proxy-protocol.txt) header
naming the client, sent to a **second listener**, `PROXY_PROTOCOL_PORT` (8445 in compose).

- The normal port (8443) never accepts the header.
- The second port accepts connections only from `PROXY_PROTOCOL_TRUSTED` (here the host name
  `proxy`). Anyone else is cut off, and so is a missing or malformed header.
- The header only sets the address used for rate limits on requests without a certificate.
  It can't change who someone is: that still comes from the certificate, checked by Node.
- Don't publish the second port.

### Admin tools

The admin route does end TLS at nginx, with a certificate for `logs.localhost` issued by the `proxy-cert` job from the dev intermediate CA (kept in the
`proxy_certs` volume, reissued when the CA changes or it nears expiry). Dashboards keeps its own
login.

Windows' `curl` also checks revocation online and fails on the test CA with "revocation status is
unknown"; add `--ssl-no-revoke`. Browsers don't have this problem.

### Production

- Use your own host names: one for the app (it must be in the server certificate) and one per
  admin tool.
- Give the admin routes real certificates (`nginx.conf`, `ssl_certificate`) and put SSO in front
  of them (OpenSearch supports OIDC/SAML), or keep them off the public listener.
- Set `PROXY_PROTOCOL_TRUSTED` to the proxy's fixed address(es). With a cloud load balancer, use
  its TCP/TLS passthrough mode with PROXY protocol v1. Version 2 (binary) isn't parsed yet.
- Several Nuxt instances behind the proxy work for TLS, but revocation pushes and attestation
  nonces live in one process's memory. That needs a shared broker (e.g. Redis) first.

Tests: `p9-proxy.test.ts` (P9-56, P9-57). The whole API suite also runs through the proxy:
`DRM_SERVER=https://localhost:443 npm test` from `tests/`.

---

## Monitoring

Metrics, logs, the audit log and alerts all live in **OpenSearch** (the `opensearch` profile; see
[Logs and audit events](#logs-and-audit-events) for the store itself). Vector scrapes the
server's metrics endpoint every 30 s and writes each sample to `rudrm-metrics-YYYY.MM.DD`; the
alerts are OpenSearch Alerting monitors over those samples. Prometheus, Grafana and
postgres-exporter were removed on 2026-12-12 so there is one place to look.

### Start it (dev)

```powershell
cd deploy
docker compose --profile pki --profile opensearch up -d
# http://127.0.0.1:5601  admin / $env:OPENSEARCH_ADMIN_PASSWORD (default Rudrm-Dev-2026)
# Dashboards -> "RUDRM - Server metrics"; Alerting -> the "RUDRM - ..." monitors
```

**RUDRM - Server metrics** (dashboard) shows:

- requests per second by route, method and status, and 5xx per second by route;
- average time per route and per expensive step: ML-DSA sign and verify, ML-KEM encapsulation,
  KMS wrap/unwrap, watermarking, session-font generation, object store, audit append and
  audit-lock wait;
- audited events per second by type;
- security signals: certificate refusals by reason, cross-site refusals (T-21), rate limiting by
  route group;
- event-loop lag, heap and resident memory, open viewers and pushes;
- log shipping: Vector's sent events and errors per component.

Durations are **averages**: Vector keeps a histogram's count and sum, not its buckets, so there
are no percentiles. Postgres internals (connections, locks, cache hits) aren't collected any
more; use `pg_stat_*` views directly if you need them.

**Alerting monitors** (`logging/opensearch/build-monitors.py` writes them; every 1 to 5 minutes):

| Monitor | Fires when |
|---|---|
| server not answering | no sample from the server for 3 minutes |
| server errors | more than 15 5xx responses in 5 minutes |
| slow leases | `/api/lease` averages over 1 s for 10 minutes |
| event loop lag | p99 lag over 200 ms throughout 5 minutes (T-12) |
| audit lock contention | audit appends wait over 250 ms on average for the chain lock |
| cross-site attempts | any cross-site refusal in 15 minutes (T-21) |
| revoked certificate in use | more than 5 revoked-certificate refusals in 15 minutes |
| rate limiting | more than 20 rate-limited requests in one route group in 10 minutes |
| audit appends failing | any failed audit append in 10 minutes (T-13) |
| audit not shipped | more than 10 audited events not delivered to `rudrm-audit` in 15 minutes |
| log shipping errors | any Vector error writing to OpenSearch or accepting audit events |
| lease burst, audit chain link break | (audit-based, [Logs and audit events](#logs-and-audit-events)) |

Counters arrive cumulative, so a monitor takes last minus first per series over its window (just
the last value if the server restarted in between). The monitors have **no actions** yet: add an
email, Slack or webhook channel under Notifications and attach it to the triggers.

To change the dashboard, edit `logging/opensearch/build-saved-objects.py`; for the monitors,
`build-monitors.py`. Run the script, then
`docker compose --profile opensearch run --rm opensearch-init`. Metrics are kept 7 days (ISM
policy `rudrm-metrics-7d`).

### What the server exposes

- `server.mjs` serves `GET /metrics` on its own plain-HTTP port, `METRICS_PORT` (default 9464;
  `0` turns it off), never on the mTLS port.
- In compose it isn't published. Vector scrapes `nuxt-mtls:9464` over the compose network.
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
- **Vector** scrapes `server:9464` over a private network. In the hardware setup, add more
  `prometheus_scrape` endpoints (or Vector's `host_metrics` source) for:
  - the HSM vendor's exporter, if there is one;
  - the host itself;
  - your object store's metrics.
- **OpenSearch Dashboards** sits behind the organization's SSO (OpenID Connect or SAML in the
  security plugin), not the built-in admin password, and the monitors get a notification channel.
- If you already run Prometheus, scrape `:9464` with it as well; the endpoint is standard.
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
container logs ---------- Docker API ------->  Vector --+     (rudrm-audit, rudrm-logs-*,
server :9464 metrics ---- scrape, 30 s ----->  Vector --+      rudrm-metrics-*)
```

### Start it

```powershell
cd deploy
docker compose --profile pki --profile opensearch up -d
# http://127.0.0.1:5601  admin / $env:OPENSEARCH_ADMIN_PASSWORD (default Rudrm-Dev-2026)
# Dashboards -> "RUDRM - Audit & logs (OpenSearch)" and "RUDRM - Server metrics"; Alerting -> the monitors
```

It needs about 1.1 GB of the Docker VM's memory: OpenSearch with a 512 MB heap, plus about
250 MB for Dashboards. The first start downloads about 5.5 GB of images.

### The parts

| Part | What it does |
|---|---|
| `audit-shipper.sh` | Reads new `audit_log` rows every 2 s and POSTs them to Vector as JSON lines. Records a batch as sent only after Vector answers 200, which it does once OpenSearch has stored it, and keeps its place in the `audit_shipper_state` volume. Adds the actor's and target's emails, the hour of day, and `chain_ok` (does `prev_hash` match the row before; `/api/admin/audit/verify` remains the real check). Reads the database, never writes it. |
| `vector.yaml`, `vector-entrypoint.sh` | The collector. Inputs: the shipper's posts (basic auth, `AUDIT_SHIP_TOKEN`) and the RUDRM containers' logs (Docker API, with multi-line Node errors joined into one event). Also scrapes the server's metrics and its own counters. Writes `rudrm-audit` (the audit id is the document id, so a replay overwrites; end-to-end acknowledgements, so the shipper's 200 means stored), `rudrm-logs-YYYY.MM.DD` and `rudrm-metrics-YYYY.MM.DD`. Signs in to OpenSearch as its own `vector` user, which can only create `rudrm-*` indices and add documents to them: it can't read, delete or administer anything. |
| `opensearch/template-*.json` | Index mappings. `detail` is a `flat_object`, so new keys can't explode the mapping; the fields worth aggregating are lifted to the top level by the shipper. |
| `opensearch/monitors/*.json` | Alerting monitors: **lease burst** (one person, more than 20 leases in 10 minutes) and **audit chain link break** on the audit index, and the metric monitors (`metrics-*.json`, from `build-monitors.py`, [Monitoring](#monitoring)). They have no actions yet; add a channel under Notifications. |
| `opensearch/build-saved-objects.py` | Writes both dashboards (`saved-objects.ndjson`). |
| `opensearch/init.sh` | The `opensearch-init` job: templates, indices, the 7-day metrics retention policy, Vector's write-only user and role (`rudrm_shipper`), monitors (replaced by name), saved objects. Safe to re-run; Vector starts only after it has finished. |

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

**Shipping alerts** are two of the metric monitors ([Monitoring](#monitoring)): **audit not
shipped** and **log shipping errors**.

**The audit and log indices name people**, unlike the metrics. Give access to them as you would to Admin →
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
- **Retention**: logs and metrics are one index per day. Metrics are deleted after 7 days
  (`rudrm-metrics-7d`); add an Index State Management policy for logs too. Keep `rudrm-audit` as long as Postgres keeps the audit
  log.
- **Vector buffers metrics and logs in memory**, so a Vector restart loses what it hadn't
  written yet. Audit events are safe (acknowledgements; Postgres keeps them); for the others use
  a disk buffer (`buffer.type: disk`) if gaps matter.

---

## What each setup needs from the code

| Need | Dev | Prod, hardware | Prod, simulated/local | Built? |
|---|---|---|---|---|
| File KEK (`kms.ts`) | Yes | No | Fallback only | Yes |
| KEK in a key server (`KMS_PROVIDER=kmip` or `openbao`) | Optional (profiles `kms`, `openbao`) | Yes, KMS in front of the HSM | Yes (OpenBao, or Eviden KMS optionally with SoftHSM2 behind it) | Yes (tested with Eviden KMS 5.30.0 and OpenBao 2.7.3) |
| License signing in a key server (ML-DSA-65) | Optional | Yes, if the HSM has ML-DSA | Yes | Yes (key-server-held key; not on an HSM-held key) |
| Direct PKCS#11 from the server | No | Not needed with a KMS | No | **No** |
| Issuers from config instead of test CNs (`mtls.ts`, `user-certs.ts`, `server.mjs`) | No | Yes | Only with a CA product | **No** |
| CRL from CDP / live OCSP (`crl.ts`) | No | Yes | Optional (file copy works) | **No** (file reload is built) |
| TPM device keys (`agent`, `DEVICE_REQUIRE_TPM`) | No | Yes | No (file + ACL + BitLocker) | Yes |
| TPM key attestation and PCR quote | No | Yes | No | **No** |
| Device key held by a Windows service (`RudrmDevice`) | No | Yes | Yes | Yes (MSI; run on a test VM) |
| Prebuilt server image, no source mounts | No | Yes | Yes | **No** (compose builds at start) |
| Shared pub/sub for more than one replica | No | Only to scale | No | **No** (one process) |
| MSI, GPO/Intune templates | Optional | Yes | Yes | Yes (MSI built and validated, never installed on a clean PC) |
| Metrics, dashboards and alerts in OpenSearch | Optional | Yes (+ notification channel, SSO) | Yes | Yes (server and log shipping; not Postgres internals, the agent or add-ins) |
| Cross-site request refusal (T-21) | Yes | Yes | Yes | Yes |
| Audit log and server logs in OpenSearch, with alerting monitors | Optional | Yes, with real certs, SSO and replicas | Yes | Yes, dev configuration |
