# Server settings

The server reads its settings from the environment. In Compose they come from `deploy/.env`: copy the scenario file that matches your setup (below). Each explains its own settings. The database and object-store settings for the dev stack are in the encrypted `server/.env`.

## Pick a scenario file

`deploy/docker-compose.yml` has no PKI of its own and no default for `PKI_DIR`: without a `deploy/.env` that sets it, `docker compose` stops with "no PKI chosen". That forces the choice between a company PKI and the local test PKI. Copy one file to `deploy/.env` (gitignored), or pass it with `docker compose --env-file <file> ...`.

| File                | PKI                                          | Key backend       | Adds                                                                        |
| ------------------- | -------------------------------------------- | ----------------- | --------------------------------------------------------------------------- |
| `local.env`         | The test PKI (`make-pki.sh` and `testkit`)   | File KEK          | `docker-compose.pki-local.yml` (PQ OCSP responder)                          |
| `local-openbao.env` | Test PKI                                     | OpenBao Transit   | same; start with `--profile openbao`                                        |
| `local-kms.env`     | Test PKI                                     | Eviden KMS (KMIP) | same; start with `--profile kms`                                            |
| `enterprise.env`    | Company CA, exported to `pki/out-enterprise` | File KEK (trial)  | `examples/enterprise-stepca/docker-compose.rudrm.yml` (`crl-sync`)          |
| `production.env`    | Yours                                        | OpenBao or KMIP   | Not read by Compose: server-process settings to copy into your orchestrator |

The files choose their compose files with `COMPOSE_FILE` (comma-separated, `COMPOSE_PATH_SEPARATOR=,`). An explicit `-f` on the command line overrides it.

::: warning
A variable already set in your shell beats `deploy/.env`. In PowerShell, clear one with `Remove-Item Env:KMS_PROVIDER`.
:::

## Database and object store

| Variable                         | Meaning                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`                   | Postgres connection string. Use a dedicated user and `?sslmode=require` in production. |
| `S3_ENDPOINT`, `S3_BUCKET`       | The S3-compatible store for the encrypted segment blobs (RustFS in the dev stack).     |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Its credentials. Keep the bucket private, versioned and encrypted at rest.             |

## Listening and TLS

| Variable                                        | Default              | Meaning                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST`, `PORT`                                  | `0.0.0.0`, `8443`    | Where `server.mjs` listens for mTLS.                                                                                                                                                                                                                                                                                      |
| `PKI_OUT`                                       | `pki/out`            | Directory holding the server certificate and key, the CA bundles and the current CRLs. No CA keys belong here.                                                                                                                                                                                                            |
| `CLASSICAL_PKI_DIR`                             | `PKI_OUT/web`        | The trust directory: `generations.json`, `ca-bundle.pem` and each issuer's certificate and CRL.                                                                                                                                                                                                                           |
| `SERVER_TLS_DIR`                                | `PKI_OUT/web/server` | `server.crt` and `server.key`. Replacing them or the CA list takes effect without a restart. In `deploy/.env` it is the host directory Compose mounts, and `PROXY_TLS_DIR` is the one with `admin.crt` and `admin.key`.                                                                                                   |
| `PKI_PORTAL_URL`                                | unset                | The certificate portal's address, linked from **Admin → People** when an admin adds or removes a person.                                                                                                                                                                                                                  |
| `DEMO_ENROLL_DOMAIN`                            | unset                | **Public demos only.** Anyone holding a certificate for an address in this domain is added, without an administrator, at first sign-in. They can protect and receive content, not administer. Use it only with a PKI in demo mode that makes addresses in this domain.                                                    |
| `SAMPLE_CONTENT_BUTTON`                         | unset                | `1` puts **Add sample content** on **Shared with me**. It sends the person who clicks it the sample documents from **Demo User**, an account nobody can sign in as; they appear under **Sent to you**. The server makes them itself (`deploy/demo/README.md`). With demo enrollment, newcomers get them at first sign-in. |
| `PKI_URL`, `PKI_ROOT_SHA256`                    | unset                | `deploy/.env`, with `docker-compose.trust-sync.yml`: the PKI's public address and its root's fingerprint, for `trust-sync`.                                                                                                                                                                                               |
| `CRL_RECHECK_MS`                                | `2000`               | How often the server checks whether a CRL file changed.                                                                                                                                                                                                                                                                   |
| `TLS_ALLOW_CLASSICAL_KEX`                       | unset                | `1` also allows plain X25519. For debugging only: the server otherwise accepts only the hybrid `X25519MLKEM768` exchange.                                                                                                                                                                                                 |
| `PROXY_PROTOCOL_PORT`, `PROXY_PROTOCOL_TRUSTED` | `8445`, `proxy`      | Second listener for the passthrough proxy, and the only address allowed to speak to it. See [Single front door](/install/front-door).                                                                                                                                                                                     |

## Keys

| Variable                                                                                                                | Meaning                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `KMS_PROVIDER`                                                                                                          | `openbao` (what `setup.ps1` sets), `kmip`, or `file` (development only; what the server falls back to when unset). Where the key-encryption key lives. |
| `LICENSE_SIGNER`                                                                                                        | Optional. Where the license-signing key lives, if different from `KMS_PROVIDER`.                                                                       |
| `LICENSE_SIGNING_CERT`                                                                                                  | One certificate path for whichever key server signs. Overrides the `*_LICENSE_CERT` settings.                                                          |
| `KMS_KEK_PATH`                                                                                                          | The old file KEK. Keep it only while content wrapped with it still exists.                                                                             |
| `KMIP_URL`, `KMIP_CLIENT_CERT`, `KMIP_CLIENT_KEY`, `KMIP_CA`, `KMIP_KEK_ID`, `KMIP_LICENSE_KEY_ID`, `KMIP_LICENSE_CERT` | A KMIP 2.1 server.                                                                                                                                     |
| `OPENBAO_ADDR`, `OPENBAO_CLIENT_CERT`, `OPENBAO_CLIENT_KEY`, `OPENBAO_CA`, `OPENBAO_LICENSE_CERT`                       | OpenBao Transit, with certificate login.                                                                                                               |
| `OPENBAO_KEK_KEY`, `OPENBAO_LICENSE_KEY`, `OPENBAO_TRANSIT_MOUNT`, `OPENBAO_CERT_ROLE`                                  | Names; set only if yours differ from `rudrm-kek`, `rudrm-license-87`, `transit`, `rudrm-server`.                                                       |

Details, including how to move between backends, are in [Key backends](/install/key-backends).

## Devices

| File                   | Default   | Meaning                                                                                                                                                                                                                                  |
| ---------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEVICE_REQUIRE_TPM`   | unset     | Devices with no TPM key are refused, except those an administrator approved without one. `0` allows them, for development devices that sign with PEM files (the `local*.env` files set it).                                              |
| `DEVICE_ENROLL_CA_DIR` | unset     | Directory with the company machine-certificate CA and its CRL. A device that shows a certificate from it is admitted at once; others queue for an admin.                                                                                 |
| `DEVICE_ATTESTATION`   | `require` | `off`, `report` or `require`: check that device keys are in a real TPM and that the machine booted safely. With `report` or `require`, a PC with a verified TPM is admitted without approval. See [Enroll a device](/configure/devices). |
| `DEVICE_EK_CA_DIR`     | unset     | Directory with TPM maker root and intermediate certificates (`*.crt`, `*.pem`), filled by `pki/tpm-makers.ps1`. Compose sets `/pki/ek-ca`.                                                                                               |
| `DEVICE_REVERIFY_DAYS` | `90`      | How often a machine-certificate device must show its certificate again.                                                                                                                                                                  |

See [Enroll a device](/configure/devices).

## Seeding

Read only by `npm run db:seed`.

| Variable          | Default      | Meaning                                             |
| ----------------- | ------------ | --------------------------------------------------- |
| `SEED_ADMIN_CERT` | unset        | Seed the first administrator from this certificate. |
| `PKI_USER_DOMAIN` | `rudrm.test` | Email domain of the sample people.                  |

## Limits and monitoring

| Variable                                              | Default                 | Meaning                                                                                                                                                                                            |
| ----------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RATE_LIMIT_BURST`                                    | `60`                    | Requests one caller can make at once, per route group.                                                                                                                                             |
| `RATE_LIMIT_PER_MIN`                                  | `120`                   | Refill rate. Over the limit the server answers 429.                                                                                                                                                |
| `CONTENT_RATE_BURST`, `CONTENT_RATE_PER_MIN`          | `10`, `20`              | The same limits for creating content.                                                                                                                                                              |
| `SEGMENT_RATE_BURST`, `SEGMENT_RATE_PER_MIN`          | `600`, `6000`           | The same limits for fetching segments.                                                                                                                                                             |
| `FONT_RATE_BURST`, `FONT_RATE_PER_MIN`                | `10`, `60`              | The same limits for the session font.                                                                                                                                                              |
| `SSE_MAX_PER_USER`                                    | `5`                     | Open event streams per person, one to a tab; more get 429 and are retried (after 1 s, doubling to every 30 s).                                                                                     |
| `CONTENT_QUOTA_MAX_ITEMS`                             | `1000`                  | Items one creator may have, revoked ones included until they are deleted. `0` is no limit.                                                                                                         |
| `CONTENT_QUOTA_MAX_BYTES`                             | `10737418240` (10 GiB)  | Encrypted content one creator may have stored, counted the same way. Drafts aren't counted. `0` is no limit.                                                                                       |
| `ANNOTATION_RETENTION_DAYS`                           | `90`                    | Days a person's [annotations](/scenarios/annotate) are kept after they last opened the item. Lowering it deletes older ones within the hour.                                                       |
| `READ_TRACKING`                                       | on                      | `off` stops viewers reporting which parts are on screen. Creators still see who opened their items.                                                                                                |
| `READING_RETENTION_DAYS`                              | `90`                    | Days those figures are kept after a person's last report. `0` keeps them until the item is deleted.                                                                                                |
| `INVITE_DOMAINS`                                      | unset                   | Domains people may be [invited](/configure/people#invite-someone) from, comma separated. Invitations are off unless this and the next three are set.                                               |
| `SMTP_URL`                                            | unset                   | The mail server, as `smtps://user:password@host:465`, or `smtp://user:password@host:587?requireTLS=true`. Without `requireTLS`, an `smtp://` connection is encrypted only if the server offers it. |
| `MAIL_FROM`                                           | unset                   | The sender of invitation mails.                                                                                                                                                                    |
| `RUDRM_PUBLIC_URL`                                    | unset                   | The address people open in their browser; invitation mails link to it, and it is the OAuth issuer: [outside services](/reference/oauth) are off without it.                                        |
| `SERVICE_RATE_BURST`, `SERVICE_RATE_PER_MIN`          | `600`, `600`            | Requests one outside service may make, counted across everyone it acts for.                                                                                                                        |
| `INVITE_DAYS`                                         | `14`                    | How long an invitation lasts.                                                                                                                                                                      |
| `CONTENT_IMAGE_MAX_PIXELS`, `CONTENT_IMAGE_MAX_TILES` | `40000000`, `1000`      | Largest image accepted, in pixels and in 512 px tiles.                                                                                                                                             |
| `METRICS_PORT`                                        | `9464`                  | Prometheus-format metrics. `0` turns them off. Keep this off public networks.                                                                                                                      |
| `METRICS_TLS_DIR`                                     | unset (Compose sets it) | Folder with `tls.crt`, `tls.key` and `ca.crt`: the metrics port then answers only a client with a certificate from that CA. Unset, it is plain HTTP.                                               |
| `DATABASE_CA`                                         | unset (Compose sets it) | CA file of the database's certificate. The connection is then TLS, and the certificate is checked.                                                                                                 |
| `METRICS_HOST`                                        | `0.0.0.0`               | Interface for the metrics port.                                                                                                                                                                    |
| `BASE_FONT_PATH`                                      | DejaVu Sans             | Font whose glyph shapes the per-session scrambled font is built from.                                                                                                                              |
| `ANALYTICS_SCRIPT`                                    | unset                   | Address of an analytics script to add to every page, for a public site. Also needs `ANALYTICS_ORIGINS`.                                                                                            |
| `ANALYTICS_ORIGINS`                                   | unset                   | Origins that script loads from and reports to, separated by spaces. They are added to the Content Security Policy.                                                                                 |

## Compose-only settings

## Passwords

Each password is a file of its own in the folder `RUDRM_SECRETS_DIR` in `deploy/.env` names, holding
the password and nothing else. Compose mounts the file into the services that use it
(`/run/secrets/`), so no password is in a container's environment, which anyone who can ask Docker
about the container reads. `setup.ps1` generates them, in `secrets/` inside the keys folder
(`deploy/keys` by default). The `local*.env` scenarios use the published development values in
`deploy/secrets-dev/`.

By hand, make one file for each name in the tables below, lower case (`postgres_password`, and so on),
all eleven: Compose refuses a missing one, and `openbao_db_password` stays empty without OpenBao. Keep
the folder closed to other users of the host (`chmod 700`) and the files readable inside it
(`chmod 644`), because several containers don't run as root. In Compose the server takes its
`DATABASE_URL` without a password, plus `DATABASE_PASSWORD_FILE` and `S3_SECRET_KEY_FILE`, which win
over `server/.env`.

| File                   | Account                                                  | What it can reach                                                |
| ---------------------- | -------------------------------------------------------- | ---------------------------------------------------------------- |
| `postgres_password`    | Postgres `drm`: migrations and the unpublished dev UI    | The whole database                                               |
| `app_db_password`      | Postgres `rudrm_app`: the server, with KMIP or file keys | Reads and writes rows; can't change tables or edit the audit log |
| `openbao_db_password`  | Postgres `rudrm_rotator`: OpenBao only                   | Sets the server's password; reads nothing                        |
| `audit_db_password`    | Postgres `rudrm_audit`: the log shipper                  | Reads the audit log, and people's IDs, emails and numbers        |
| `metrics_db_password`  | Postgres `rudrm_metrics`: monitoring                     | Reads statistics, no tables                                      |
| `rustfs_root_password` | RustFS `rudrm-root`: the setup job only                  | The whole object store                                           |
| `s3_secret_key`        | RustFS `rudrm-app`: the server                           | Objects in `drm-content`                                         |

| Other files                  | What it signs in to                                            |
| ---------------------------- | -------------------------------------------------------------- |
| `opensearch_admin_password`  | OpenSearch `admin`. Taken when OpenSearch's data is first made |
| `vector_opensearch_password` | OpenSearch `vector`, which only writes the `rudrm-*` indices   |
| `audit_ship_token`           | The log shipper's input on Vector                              |
| `grafana_admin_password`     | Grafana `admin`. Taken when Grafana's data is first made       |

To change a database or object store password, edit its file (letters and digits) and run
`docker compose up -d --force-recreate` in `deploy/`: Compose doesn't notice that a file changed. It
is applied to the existing data.

**With OpenBao, the server's own database password isn't in any file.** It signs in as `rudrm_app`, an
account that reads and writes rows but can't change tables or edit the audit log. OpenBao sets a new
password every 24 hours, and the server asks for the current one each time it opens a connection. This is
on when `SERVER_DATABASE_URL` names an account without a password, as in `deploy/local-openbao.env`; leave it
empty to sign in as `rudrm_app` with `APP_DB_PASSWORD`, as a KMIP setup does. New connections need OpenBao to be running, apart from a short outage while the
password stays the same. Changing `openbao_db_password` changes OpenBao's settings, so it needs
[`recovery.key`](/install/key-backends#openbao-s-own-keys).

**Upgrading by hand** from a version without them: copy the password lines from `deploy/local.env` into
`deploy/.env` (`APP_DB_PASSWORD` is the newest), put your own values in, then run `docker compose up -d` and `docker compose run --rm migrate`.
`setup.ps1` does all of this.

With `docker-compose.hsm.yml`, [an HSM holds OpenBao's unseal key](/install/key-backends#an-hsm-for-the-unseal-key),
set by `HSM_MODE` and the other `HSM_` settings, for a new instance only.

`RUDRM_KEYS_DIR` (default `./keys`, next to the Compose files) is the folder for
[OpenBao's own keys](/install/key-backends#openbao-s-own-keys). Keep it outside `DRM_DATA_DIR`.

These are read by `docker compose`, not by the server: `OPENSEARCH_ADMIN_PASSWORD`, `VECTOR_OPENSEARCH_PASSWORD`, `AUDIT_SHIP_TOKEN`, `OPENSEARCH_DASHBOARDS_HOST_PORT`, `POSTGRES_HOST_PORT` (debug override only), `COMPOSE_PROFILES`, `DRM_DATA_DIR`, and the monitoring profile's `GRAFANA_ADMIN_PASSWORD` (default `rudrm-dev`) and `GRAFANA_HOST_PORT` (default `3300`, published on `127.0.0.1`). See [Metrics and alerts](/monitor/metrics) and [Logs and audit events](/monitor/logs-and-audit).

## Encrypted `.env`

`server/.env` in git is encrypted with [dotenvx](https://dotenvx.com) under the maintainers' key. That key (`server/.env.keys`) is gitignored and is never part of a clone. On a new deployment you replace the file with your own: `cp .env.example .env` and an empty `.env.keys` for Compose, or `dotenvx encrypt` to get a key of your own. [Quick start, step 3](/install/quick-start#_3-configure-the-server) has the commands. Never commit `.env.keys`.

If you keep `.env` encrypted, change a value with:

```sh
dotenvx set KEY value -f server/.env
```

Do not write plaintext `KEY=value` lines into `.env`.
