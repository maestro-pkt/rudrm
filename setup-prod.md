# Set up RUDRM for production with your enterprise PKI

This setup takes certificates from your organization's own PKI (AD CS, EJBCA, step-ca, Venafi and so
on). It does **not** use the RUDRM PKI, its portal or `trust-sync`. `setup.ps1` doesn't support this
setup, so follow these steps by hand.

## Read first

- **RUDRM has had no independent security review.**
- **Delta and partitioned CRLs aren't read.** Only one full CRL per issuing CA counts, so a revocation
  takes effect when the next full CRL is published.
- **Certificates are enrolled one at a time.** Every renewal changes the certificate, and the new
  `.crt` must be added in RUDRM. Long-lived certificates, or a plan for renewals, matter with
  auto-enrollment.
- The Compose files build the server on the host from the source tree (`deploy/release.ps1` can publish
  an image, but none of them uses it), and the server runs as a single instance.
- Tier E (capture blocking, device attestation, Office add-ins) is Windows only.

More: [PKI for production](site/install/production-pki.md) and
[what each setup still needs](site/install/production-gaps.md).

## What to get from your PKI team

### Files

| #   | What                                                                                         | Format                                | Needed                                                                                       |
| --- | -------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | Root CA certificate, and every intermediate down to the CA that issues people's certificates | PEM                                   | Always                                                                                       |
| 2   | CRL of each CA that issues people's certificates                                             | URL the server can fetch (DER or PEM) | Always                                                                                       |
| 3   | TLS certificate and private key for the RUDRM server name, with the chain                    | PEM, key **without** a passphrase     | Always                                                                                       |
| 4   | TLS certificate and key for the admin tools (`logs.localhost`)                               | PEM, key without a passphrase         | The front door won't start without the files. A copy of #3 works if you don't use this route |
| 5   | The first administrator's certificate (certificate only, never the key)                      | PEM `.crt`                            | Always                                                                                       |
| 6   | A client certificate for each person                                                         | in the person's certificate store     | Always                                                                                       |
| 7   | CA certificate(s) and CRL(s) that issue **machine** certificates                             | PEM `*.crt` and `*.crl`               | Only to admit managed PCs without approval                                                   |
| 8   | ML-DSA CA certificate, its CRL, and a certificate for the license-signing key                | PEM                                   | Only if your PKI provides the post-quantum part (see below)                                  |

RUDRM needs **no CA private key** from your PKI.

### Information

| What                                                               | Example                                         |
| ------------------------------------------------------------------ | ----------------------------------------------- |
| Server name people will use                                        | `drm.example.com`                               |
| CRL URL for each issuing CA, and how often a full CRL is published | `http://pki.example.com/crl/issuing.crl`, daily |
| SHA-256 fingerprint of the root, to check the files you were sent  |                                                 |
| How the root reaches PCs and browsers                              | GPO, Intune, configuration management           |
| Administrator email addresses (must equal the certificate CN)      | `admin@example.com`                             |
| Who tells RUDRM's administrators about leavers and renewals        |                                                 |
| For machine certificates: the issuing CA's common name             | `Example Device CA`                             |

### Certificate requirements

**People** (items 5 and 6):

- Subject **CN is the person's email address**. RUDRM matches on the CN, not on a SAN. AD CS user
  templates normally put the display name there, so the template must be set to supply the email.
- Extended key usage **Client Authentication**; not a CA certificate.
- **ECDSA P-384** key (what the design and `rudrm-agent` expect).
- For the Office add-ins and protected viewer: in the Windows `CurrentUser\My` store. The key may be
  non-exportable. Smart cards and auto-enrollment work if the certificate appears there.

**Server** (item 3): Server Authentication, the server name in the SAN, classical ECDSA or RSA
(browsers don't accept ML-DSA server certificates).

**CRLs** (item 2): signed by the issuing CA itself, with a CRL number and a `nextUpdate`. RUDRM refuses
an older number than the one it has, and **stops all sign-ins from that CA once `nextUpdate` passes**.

**Machine certificates** (item 7): Client Authentication, a DNS name in the SAN, ECDSA P-256/P-384 or
RSA, in the Local Computer store with a key SYSTEM can use.

### The post-quantum part

Licenses are signed with ML-DSA-87, and the server won't start without a post-quantum CA bundle. Most
enterprise PKIs can't issue ML-DSA yet. Choose:

- **Generate it with `pki/make-pki.sh`** (below). This is a script in this repository, not the RUDRM
  PKI product. This guide follows this route.
- **Get it from your PKI**, if it issues ML-DSA. You need `pq/ca-bundle.pem` (intermediate then root),
  `pq/intermediate/intermediate.crt` and `intermediate.crl`, and a certificate for the public half of
  the license key held in your key server, set with `LICENSE_SIGNING_CERT`. The bundled OpenBao and KMS
  profiles can't be used for this, because they certify the key with the intermediate's private key; see
  [An external key server](#an-external-key-server).

## The files on the server

This guide uses `/srv/rudrm`. Keep the certificate folders outside the source tree.

```
/srv/rudrm/
  app/                       this repository
  pki/                       PKI_DIR: post-quantum and device files
    pq/ca-bundle.pem
    pq/intermediate/intermediate.{crt,crl}
    ek-ca/                   TPM makers' certificates
    enroll-ca/               item 7: *.crt and *.crl (optional)
  trust/                     CLASSICAL_TRUST_DIR: your enterprise CA
    generations.json
    ca-bundle.pem            item 1: all of it in one file
    issuers/corp.crt         the CA that directly issues people's certificates
    issuers/corp.crl         its CRL, PEM
    admins/admin.crt         item 5
  tls/                       SERVER_TLS_DIR and PROXY_TLS_DIR
    server.crt  server.key   item 3
    admin.crt   admin.key    item 4
```

## 1. Prepare the host

A Linux server with Docker Engine, Compose v2.20 or later, Git, `openssl` and `curl`, on an encrypted
disk. Open only port 443.

```sh
sudo mkdir -p /srv/rudrm && sudo chown "$USER" /srv/rudrm && cd /srv/rudrm
# check out the release you have reviewed
git clone https://github.com/maestro-pkt/rudrm.git app
mkdir -p trust/issuers trust/admins tls pki
chmod 700 tls pki
```

## 2. The trust folder

`ca-bundle.pem` is the issuing CA, any intermediates and the root, concatenated. Convert DER files
first with `openssl x509 -inform DER -in ca.cer -out ca.pem`.

```sh
cat issuing.pem root.pem > trust/ca-bundle.pem
cp issuing.pem trust/issuers/corp.crt
cp admin.crt trust/admins/admin.crt
```

`trust/generations.json` says which CA may sign people in:

```json
{
  "generations": [
    {
      "id": "corp",
      "role": "users",
      "state": "issuing",
      "certificate": "issuers/corp.crt",
      "crl": "issuers/corp.crl"
    }
  ]
}
```

- List **each** CA that issues people's certificates, with its own `id`, certificate and CRL (for
  example during a CA rollover).
- Keep an `id` once used, because enrolled certificates record it. Don't use `pq`.
- `"state": "retired"` stops trusting a CA.

Check a person's certificate against what you have:

```sh
openssl verify -CAfile trust/ca-bundle.pem -purpose sslclient trust/admins/admin.crt
# CN must be the email
openssl x509 -in trust/admins/admin.crt -noout -subject
```

## 3. Keep the CRL current

Your CA publishes its CRL on a URL, usually in DER. RUDRM reads a PEM file. Save this as
`/srv/rudrm/sync-crl.sh`:

```sh
#!/bin/sh
# sync-crl.sh <url> <file>: fetch a CRL (DER or PEM) and replace <file> with it as PEM.
set -eu
tmp=$(mktemp "$2.XXXXXX")
trap 'rm -f "$tmp" "$tmp.raw"' EXIT
curl -fsS --max-time 60 "$1" -o "$tmp.raw"
openssl crl -inform DER -in "$tmp.raw" -out "$tmp" 2>/dev/null ||
  openssl crl -inform PEM -in "$tmp.raw" -out "$tmp"
chmod 644 "$tmp"
# one rename, so the server never reads half a file
mv "$tmp" "$2"
```

```sh
chmod +x sync-crl.sh
./sync-crl.sh http://pki.example.com/crl/issuing.crl trust/issuers/corp.crl
openssl crl -in trust/issuers/corp.crl -CAfile trust/issuers/corp.crt -noout -verify -nextupdate
```

The last command must say `verify OK`. Then run it from cron, far more often than the CRL is
published:

```
*/5 * * * *  /srv/rudrm/sync-crl.sh http://pki.example.com/crl/issuing.crl /srv/rudrm/trust/issuers/corp.crl
```

**Alert when `nextUpdate` is near.** An expired CRL locks everyone out.

## 4. The TLS folder

Copy items 3 and 4 to `tls/`, under exactly the names `server.crt`, `server.key`, `admin.crt` and
`admin.key`. `server.crt` holds the server certificate followed by its intermediates. Then
`chmod 600 tls/*.key`.

The server takes a renewed `server.crt` without a restart. Restart `proxy` after renewing `admin.crt`.

## 5. The post-quantum folder

```sh
cd /srv/rudrm/app/pki
docker run --rm -v "$(pwd):/pki" -e HOME=/tmp \
  -e PKI_OUT_DIR=out-prod -e "PKI_ORG=Example Corp" -e "PKI_CA_NAME=Example Corp" \
  -e PKI_SERVER_NAME=drm.example.com -e PKI_SAMPLES=0 \
  --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
sudo cp -a out-prod/. /srv/rudrm/pki/
sudo rm -rf out-prod
sudo chown -R root:root /srv/rudrm/pki && sudo chmod -R go-rwx /srv/rudrm/pki
```

The script leaves every key readable, which the last line fixes. Then **move
`pq/ca/root.key` to offline storage**: RUDRM doesn't need it. Ignore the script's "NEXT STEP" message.

`PKI_CA_NAME` must be 35 characters or fewer. Running the script again replaces the whole hierarchy.

`ek-ca/` comes from the list of TPM makers committed in `pki/tpm-makers.pem`, not from your PKI.

For machine certificates, put your device CA's PEM certificate(s) in `pki/enroll-ca/*.crt` and their
PEM CRLs in `pki/enroll-ca/*.crl`, and keep the CRLs current with `sync-crl.sh`. An expired one sends
every new PC to the approval queue.

## 6. Settings

`server/.env` in git is encrypted with the maintainers' key. Replace it:

```sh
cd /srv/rudrm/app
git update-index --skip-worktree server/.env
cp server/.env.example server/.env
touch server/.env.keys
chmod 600 server/.env
```

Create `deploy/.env`, then `chmod 600` it. Use a different long random value for every password
(`openssl rand -hex 24`).

```
PKI_DIR=/srv/rudrm/pki
CLASSICAL_TRUST_DIR=/srv/rudrm/trust
SERVER_TLS_DIR=/srv/rudrm/tls
PROXY_TLS_DIR=/srv/rudrm/tls
DRM_DATA_DIR=/srv/rudrm/data
COMPOSE_FILE=docker-compose.yml

PROXY_BIND=0.0.0.0
PROXY_HOST_PORT=443

# Keys in the bundled OpenBao
COMPOSE_PROFILES=openbao
KMS_PROVIDER=openbao
RUDRM_KEYS_DIR=/srv/rudrm/keys

POSTGRES_PASSWORD=
AUDIT_DB_PASSWORD=
METRICS_DB_PASSWORD=
RUSTFS_ROOT_PASSWORD=
S3_SECRET_KEY=
OPENBAO_DB_PASSWORD=
SERVER_DATABASE_URL=postgresql://rudrm_app@postgres:5432/drm

# Tier E
DEVICE_REQUIRE_TPM=1
DEVICE_ATTESTATION=report

# Optional: where administrators go to get or revoke certificates (shown in the console)
PKI_PORTAL_URL=https://pki.example.com/enroll
```

Never set `DEMO_ENROLL_DOMAIN` or `TLS_ALLOW_CLASSICAL_KEX` here.

Don't use `KMS_PROVIDER=file` in production. Never put `RUDRM_KEYS_DIR` inside the data folder. For
logs and alerting, add `opensearch` to `COMPOSE_PROFILES` and set new values for
`OPENSEARCH_ADMIN_PASSWORD`, `VECTOR_OPENSEARCH_PASSWORD` and `AUDIT_SHIP_TOKEN` before the first start.

## 7. Start

```sh
cd /srv/rudrm/app/deploy
# not the plain-HTTP development server
docker compose up -d --build proxy nuxt-mtls
# wait for "RUDRM listening", then Ctrl+C
docker compose logs -f nuxt-mtls
docker compose run --rm migrate
docker compose exec -T -e SEED_ADMIN_CERT=/trust/admins/admin.crt nuxt-mtls npm run db:seed
```

With `SEED_ADMIN_CERT` set, the seed adds only that administrator, never the sample people. Run it once
for each administrator.

Then:

- Move `keys/openbao/recovery/recovery.key` offline, and back up `keys/openbao/unseal/unseal.key` apart
  from the data. **Without the unseal key, no content can ever be opened again.**
- Most services have no restart policy, so start them at boot with a systemd unit that runs
  `docker compose up -d proxy nuxt-mtls` in this folder.

The license certificate the bundled job makes reads `O=RUDRM Test` in its subject. That text is fixed
in `deploy/kms/make-kms-certs.sh`.

### An external key server

For an enterprise OpenBao, KMS or HSM, set up the keys as described in `deploy/production.env` and
[Key backends](site/install/key-backends.md). Compose fixes the bundled server's address, so override
it in `deploy/docker-compose.prod.yml`:

```yaml
services:
  nuxt-mtls:
    environment:
      OPENBAO_ADDR: https://openbao.example.com:8200
      OPENBAO_CLIENT_CERT: /keyserver/rudrm-server.crt
      OPENBAO_CLIENT_KEY: /keyserver/rudrm-server.key
      OPENBAO_CA: /keyserver/ca-bundle.pem
      LICENSE_SIGNING_CERT: /keyserver/license-signing.crt
    volumes:
      - /srv/rudrm/keyserver:/keyserver:ro
```

Then set `COMPOSE_FILE=docker-compose.yml,docker-compose.prod.yml` and
`COMPOSE_PATH_SEPARATOR=,`, remove `openbao` from `COMPOSE_PROFILES`, `OPENBAO_DB_PASSWORD` and
`SERVER_DATABASE_URL`. For a KMIP server, use the `KMIP_*` names and `KMS_PROVIDER=kmip`.

## 8. Set up the PCs

- Distribute your root CA through GPO, Intune or configuration management.
- Check that each person's certificate is in their browser's store.
- For Office and Tier E, install the [MSI](site/install/windows-msi.md) with
  `SERVER=https://drm.example.com` and `CABUNDLE=` pointing at a copy of `trust/ca-bundle.pem`.
- For machine-certificate enrollment, also set `MachineCertIssuer` on the PCs
  ([Enroll a device](site/configure/devices.md)).

## 9. Check it

1. Open `https://drm.example.com/api/session` with the administrator's certificate: it should report
   `"signedIn":true`.
2. Add a second person in **Admin → People → Add person…** and enroll their `.crt`
   ([People](site/configure/people.md)).
3. Revoke a test certificate at your CA, publish the CRL, and confirm that RUDRM refuses it after the
   next sync.
4. Restart the host and check that RUDRM comes back and old content still opens.

## Running it

| When                      | Do                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Someone joins             | Issue a certificate in your PKI, then add the person and enroll the `.crt`                                             |
| Someone leaves            | **Admin → People → Remove…** in RUDRM, and revoke at your CA                                                           |
| A certificate renews      | The person adds the new `.crt` under **My certificate** while the old one works; otherwise an administrator enrolls it |
| A CA is replaced          | Add it to `ca-bundle.pem`, `generations.json` and the CRL sync before it issues anything                               |
| Server certificate renews | Replace `tls/server.crt` and `server.key`                                                                              |
| Always                    | Watch CRL expiry; back up `data/`, and the keys separately                                                             |
