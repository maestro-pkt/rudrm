# Quick start: install the server from source

By the end of this page the RUDRM server is running in Docker on your machine, with a test PKI,
and you are signed in as a sample person in a browser. It takes about 15 minutes,
most of it the first build. The commands work on Linux and Windows; each step shows both.

There is no prebuilt RUDRM image. Compose builds the image from this repository and mounts
`server/` into it, so you keep the checkout on the host and run every command below from it.

This page sets up the server with the test PKI, on one computer. It is enough to evaluate RUDRM.
For a team, or content that matters, use a running RUDRM PKI and read
[How a deployment fits together](/guide/deployment-overview) and [PKI for production](/install/production-pki).

## Two ways to install

- **[Option 1: guided setup](#option-1-guided-setup-the-quick-way)** with `setup.ps1`, the quick way. It does most of the work for you.
- **[Option 2: manual commands](#option-2-manual-commands)**, if you want to run each step yourself.

Do one or the other, not both.

## Option 1: guided setup (the quick way)

`setup.ps1` in the repository root does everything on this page for you. It asks where certificates
come from, then for the administrators, key storage (OpenBao, Eviden KMS or a file), port, logging and
Tier E rules, shows a summary, and then:

1. clones [the repository](https://github.com/maestro-pkt/rudrm), or offers a `git pull` if you run it from a checkout;
2. builds the post-quantum hierarchy, and either makes the test PKI or fetches your PKI's CA
   certificates and revocation lists. With a PKI on the same computer, it also has the server's
   certificates issued and gets the administrators' from the portal;
3. writes `deploy/.env` and `server/.env`, builds the images (or [pulls them](#pulling-the-server-images)) and starts the stack;
4. creates the database and the administrators, and with the test PKI signs in as each through the
   front door to check it works;
5. on Windows, builds the [MSI](/install/msi-build) with your server address and CA already in it;
6. prints what you need to start: the address, the certificates, where the MSI and the data are, the first steps, and what to back up.

Setup gives the keys and passwords it writes (`pki/`, `deploy/tls`, `deploy/.env`, the unseal key) to
the account running it, administrators and the system, so run it as the account that will run the server.

### Pulling the server images

In a checkout whose server, log-shipper and HSM image folders have no uncommitted changes, setup asks where
those images come from:

- **Build them from this source** (the default). It then offers (default yes) to push them to the repository's registry, with
  `-dev` on the end of the tag.
- **Pull CI's**: pushed by CI from `main` after the tests pass, without `-dev`.
- **Pull `-dev` ones**: pushed by a person with setup. CI hasn't tested them.

An image's tag is git's hash of the folder it is built from, so a pulled image matches your source. If the
registry has none for it, setup builds instead. If you choose to push, setup runs `docker login` for the
host of your `origin` remote; use an access token with write access to packages as the password. Docker
stores it, setup doesn't. For pulling private packages, run `docker login <registry host>` yourself once. **Whoever can write packages there decides what
runs on your server.** Images pushed by setup are built from committed files only, never from local files
such as an unencrypted `server/.env`.

The first question decides the rest:

| Answer                  | What setup asks for                                                                                                                                                                      | Who can reach the server                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **A test PKI**          | the administrator's email                                                                                                                                                                | this computer only, at `https://localhost` |
| **A running RUDRM PKI** | the PKI's address, its root fingerprint, a folder with the server's and admin tools' certificates, and each administrator's `.crt` ([how to get them](/install/pki#a-running-rudrm-pki)) | whoever you choose                         |

::: code-group

```powershell [Windows PowerShell]
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

```sh [Linux (needs PowerShell 7)]
pwsh ./setup.ps1
```

:::

You can run it again to change a setting, update the code or switch key storage: it keeps the PKI
and the data, and moves the content keys to the new key storage. It rebuilds the PKI only after you
type the folder's name, because that invalidates every certificate. The MSI also needs the build
tools in [Build the MSI](/install/msi-build); the script lists any that are missing.

Either way, OpenBao's unseal key stays on the server, in a folder you choose, apart from the data. An
instance that still has the old built-in classical CA is not upgraded by setup: follow
[Move to the RUDRM PKI](/maintain/move-to-rudrm-pki). For a company CA, follow
[the enterprise example](/install/example-enterprise-pki).

To start over from nothing, run `reset.ps1` the same way as `setup.ps1`. It lists what it will remove
(containers, `deploy/.env`, the data and key folders, the PKI in `pki/out*`) and waits for you to type
`reset`. **The database, the uploaded content and all keys are lost for good.** It leaves your code,
Docker images, imported certificates, any folder outside the checkout and the test stack (`pki/out-test`).

To rebuild only the Windows installer for an instance that is already set up, add `-MsiOnly`. It
leaves the server and its settings alone.

With the test PKI, setup asks what name people will open the server by (`localhost` unless you say
otherwise). The name is fixed once the certificate is made; to change it, run `reset.ps1` first. Other
computers must resolve the name to this one.

To add an administrator later, run setup again and name them, or use [the console](/configure/people).

### Admin certificates are Tier-0 credentials

An RUDRM administrator is a person with the **Admin** role, and their client certificate alone
gives full app admin: adding and removing people, enrolling certificates, approving and retiring
devices, creating services, tracing leaks and revoking licenses. There is no second factor, no
second approver and no expiry ([threat model T-39](/security/threat-model)). Admin actions are
audited, but that detects misuse afterwards; it does not prevent it. This is app admin only —
it gives no access to the host, the database, the key server or the CA — but within the app it
is root, so hold admin certificates like the CA key:

- Keep the number of administrators small. Name them, review the list regularly, and remove the
  **Admin** role as soon as the job ends. If a certificate is lost or compromised, remove the
  role in the console _and_ revoke the certificate in your PKI portal.
- Give each admin a **separate** certificate for admin work, in its own browser profile, and do
  not use that certificate for everyday creating, reading or browsing. Never share one admin
  certificate between people: the audit log attributes actions to the person it is enrolled to.
- Keep the private key on a hardware token, or in the operating system's protected certificate
  store, where your platform offers that. Do not copy the `.p12` or key file to shared folders,
  other computers or chat.
- Keep one further admin certificate offline as a break-glass credential, stored with your
  recovery procedure, so a lost certificate or a departed sole admin does not lock everyone out.
  It is used only when no named admin can act, and using it is itself a reason to review who
  still needs admin rights afterwards.

The test PKI's sample administrator (`alice`) is the exception that proves the rule: test setup
only, never in a deployment that matters.

### Settings setup.ps1 doesn't ask about

Two environment variables change what the script does. Set them before you start:

| Variable               | Default  | Meaning                                                                                                                                                                                                                                                                                |
| ---------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COMPOSE_PROJECT_NAME` | `drm`    | Names the containers. If another checkout has the name, the script asks you for a different one. To run a second instance on one machine, set a new name and a new `DRM_DATA_DIR`, with its own empty data and another port. The script saves it in `deploy/.env`, so you set it once. |
| `DRM_DATA_DIR`         | `./data` | Folder holding all container state, one subdirectory per service (`postgres_data`, `rustfs_data`, the key-server data, caches): back it up as a folder, and delete one subdirectory (stack stopped) to reset that service. The script asks where it is, with this as the default.      |

```powershell
$env:COMPOSE_PROJECT_NAME = 'rudrm-trial'; .\setup.ps1
```

These have no question. Put them in `deploy/.env` and run the script again, which keeps lines it
doesn't manage:

| Variable                                                                      | Default          | Meaning                                                                                                                                                              |
| ----------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEVICE_ENROLL_CA_DIR`                                                        | `/pki/enroll-ca` | Folder, as the container sees it, with your company's machine-certificate CA and CRL.                                                                                |
| `DEVICE_EK_CA_DIR`                                                            | `/pki/ek-ca`     | Folder, as the container sees it, with TPM makers' certificates (the PKI build seeds it from the bundled `pki/tpm-makers.pem`; `pki/tpm-makers.ps1` refreshes both). |
| `DEVICE_REVERIFY_DAYS`                                                        | `90`             | How often a PC admitted by machine certificate must show it again.                                                                                                   |
| `OPENSEARCH_DASHBOARDS_HOST_PORT`                                             | `5601`           | Port for OpenSearch Dashboards on this computer.                                                                                                                     |
| `OPENSEARCH_ADMIN_PASSWORD`, `VECTOR_OPENSEARCH_PASSWORD`, `AUDIT_SHIP_TOKEN` | random           | Set them before OpenSearch first starts to choose your own.                                                                                                          |

The script sets these from your answers: `PKI_DIR`, `CLASSICAL_TRUST_DIR`, `SERVER_TLS_DIR`,
`PROXY_TLS_DIR`, `PKI_URL`, `PKI_ROOT_SHA256`, `PKI_PORTAL_URL`, `PKI_UID`, `PKI_GID`, `DRM_DATA_DIR`, `COMPOSE_FILE`, `COMPOSE_PATH_SEPARATOR`,
`COMPOSE_PROFILES`, `KMS_PROVIDER`, `PROXY_BIND`, `PROXY_HOST_PORT`, `DEVICE_REQUIRE_TPM` and
`DEVICE_ATTESTATION`. If your shell has one of them, `LICENSE_SIGNER` or an OpenSearch password set,
the script says so and ignores it, because it would override `deploy/.env`. All server settings are
in [Server settings](/configure/settings).

On Linux, Docker creates a missing data subdirectory root-owned. Services that run as another
user then cannot write theirs: give Grafana's, Prometheus's and OpenSearch's to theirs before the first start
(`sudo chown -R 472:472 deploy/data/grafana_data`, `sudo chown -R 65534:65534 deploy/data/prometheus_data`, `sudo chown -R 1000:1000 deploy/data/opensearch_data`;
create a folder first if it is not there),
and check a service's log for "permission denied" if one refuses to start.

## Option 2: manual commands

The rest of this page is the same installation by hand, with the test PKI and its sample people. Skip
it if you used `setup.ps1`.

## What you need

| Tool                                                      | Why                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Git                                                       | To check out the repository                                                      |
| Docker Engine with Compose v2 (Docker Desktop on Windows) | Builds and runs everything, including the one-off commands that need OpenSSL 3.5 |

Nothing else goes on the server. Node, OpenSSL and `dotenvx` all run inside containers. Node on the
host is optional: it is for `tests/`, and for encrypting `server/.env` (step 3).

The agent, the Office add-ins and the Windows installer are separate and come later
([Install on Windows PCs](/install/windows-msi)).

## 1. The two hierarchies

RUDRM uses **two** certificate hierarchies, and the server will not start without both:

| Hierarchy             | Algorithm   | What it is for                                                                 | Who runs it                                                                       |
| --------------------- | ----------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| **Classical**         | ECDSA P-384 | People's browser certificates, and the web server's own TLS certificate        | the [RUDRM PKI](/install/pki), or a [company CA](/install/example-enterprise-pki) |
| **Post-quantum (PQ)** | ML-DSA      | The license-signing key, device certificates and, for testing, a sample device | RUDRM's `make-pki.sh`, or [your own](/install/production-pki)                     |

RUDRM holds no classical CA. On this page the classical side is the PKI's `testkit`.

## 2. Build the test PKI

From the repository root:

::: code-group

```sh [Linux / macOS]
cd pki
# first, so that it is yours: the next container runs as root
mkdir -p out/web
docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
cd ../deploy
PKI_UID=$(id -u) PKI_GID=$(id -g) docker compose -f docker-compose.pki.yml run --rm --build testkit
cd ..
```

```powershell [Windows PowerShell]
cd pki
docker run --rm -v "${PWD}:/pki" -e HOME=/tmp --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
New-Item -ItemType Directory -Force out/web
cd ../deploy
docker compose -f docker-compose.pki.yml run --rm --build testkit
cd ..
```

:::

`pki/out/` now holds `pq/`, `ek-ca/` and `web/`. [Certificates and the test PKI](/install/pki)
lists every file.

::: warning Test only
The keys are readable by anyone and the sample people's password is `drm-dev`. Keep the server to
this computer. For anything else, use a [running RUDRM PKI](/install/pki#a-running-rudrm-pki).
:::

## 3. Configure the server

Two files, both small.

### The server's own settings: `server/.env`

The server reads its database and object-store settings from `server/.env`. The copy in git is
**encrypted** with the maintainers' key, and that key (`server/.env.keys`) is never in git. You do
not have it and cannot read that file. For a new deployment you make your own:

::: code-group

```sh [Linux / macOS]
cd server
# replaces the encrypted file from git with plain values
cp .env.example .env
# Compose requires the file to exist; empty is fine
touch .env.keys
cd ..
```

```powershell [Windows PowerShell]
cd server
# replaces the encrypted file from git with plain values
Copy-Item .env.example .env
New-Item .env.keys -ItemType File
cd ..
```

:::

The values in `.env.example` match the Compose services (Postgres `drm`/`drm`, RustFS), which are
not published to the network, so they work unchanged. Two things to know:

- Do not commit the result. `server/.env` is tracked, so Git shows it as modified. Run
  `git update-index --skip-worktree server/.env` to hide that.
- To keep the file encrypted, run `npx @dotenvx/dotenvx encrypt` in `server/` (Node on the host)
  instead of `touch .env.keys`. It writes a new `.env.keys` of your own. Keep that file: without it
  `.env` cannot be read. Never commit it.

Skip this step and the stack will not start properly: with no `.env.keys` file Compose stops with an
error, and with the maintainers' encrypted `.env` the server cannot read its database address.

### Which PKI and which options: `deploy/.env`

Compose has no default PKI, so you tell it which one. Copy the scenario file:

::: code-group

```sh [Linux / macOS]
cp deploy/local.env deploy/.env
```

```powershell [Windows PowerShell]
Copy-Item deploy/local.env deploy/.env
```

:::

`local.env` points at `pki/out`, selects the Compose files (`COMPOSE_FILE`) and the file-based key
backend. The other scenario files (OpenBao, Eviden KMS, a company CA) and every setting in them are
in [Server settings](/configure/settings).

## 4. Build and start the containers

Still in `deploy/`:

```sh
# rustfs runs as its own user, which must own its folders.
docker compose run --rm --no-deps --user 0 --entrypoint chown rustfs -R 10001:10001 /data /logs
# Build the image and start the front door (nginx, the only published port), the mTLS app,
# the dev UI, Postgres, RustFS and the test PKI's OCSP responder
docker compose up -d --build
```

`nuxt-mtls` builds the app each time it starts, which takes 1-3 minutes. It is ready when its log
shows `RUDRM listening on https://0.0.0.0:8443`:

```sh
docker compose logs -f nuxt-mtls
```

Once that line has appeared, press Ctrl+C to leave the log, then create the schema and the sample
people:

```sh
docker compose run --rm migrate
docker compose exec -T nuxt-mtls npm run db:seed
```

`db:seed` loads the sample people from
the test PKI and makes `alice` the administrator. Run it again after running `testkit` again, because
the certificates' fingerprints change.

`curl` on Windows can't use `X25519MLKEM768`, so a curl check can fail while the server is fine.
Watch the log instead.

## 5. Sign in from a browser

[Use a certificate](/install/pki-clients) has the steps for Windows and Linux; in short:

1. Trust `pki/out/web/root.crt`.
2. Import `pki/out/web/users/alice.p12` (password `drm-dev`).
3. Open `https://localhost` (add `:<PROXY_HOST_PORT>` if you changed it).

The landing page shows which person you're signed in as. If it doesn't, see
[PKI troubleshooting](/maintain/pki-troubleshooting). That is the end of the quick start.

## What is published

Only these ports are published to the host:

| Port           | What                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 127.0.0.1:443  | The front door: an nginx that passes TLS straight through to the mTLS app ([Single front door](/install/front-door)). `PROXY_BIND` and `PROXY_HOST_PORT` change the address and port. |
| 127.0.0.1:5601 | OpenSearch Dashboards (logs, audit, metrics, alerts), with the `opensearch` profile                                                                                                   |
| 127.0.0.1:3300 | Grafana, with the `monitoring` profile                                                                                                                                                |

If Windows has reserved 3300 or 5601, `setup.ps1` uses another port and says which.

The mTLS app (8443) and the dev UI (3000) are not published: everything reaches the app through the front door. Everything else talks over the compose network. For a direct check from the host, `docker-compose.debug.yml` publishes 8443 and 3000 on 127.0.0.1.

## Next

- **Add people.** [Add and remove people](/configure/people).
- **Add the endpoint (Tier E and Office).** Build and register the agent: [Install on Windows](/install/windows-msi). For a development build, `cd agent; cargo build --release`, then `extension/README.md` and `office-addin/README.md`.
- **Enroll the PC's device.** [Enroll a device](/configure/devices). Without it, Tier E content can't be opened on this machine.
- **Use a key server or the single front door.** [Key backends](/install/key-backends), [Single front door](/install/front-door).
- **Check it all works.** [Manual test plan](/verify/test-plan).
