# Quick start: install the server from source

By the end of this page the RUDRM server is running in Docker on your machine, with a PKI you
chose and built, and you are signed in as a sample person in a browser. It takes about 15 minutes,
most of it the first build. The commands work on Linux and Windows; each step shows both.

There is no prebuilt RUDRM image. Compose builds the image from this repository and mounts
`server/` into it, so you keep the checkout on the host and run every command below from it.

This page sets up the server and a test-grade PKI. It is enough to evaluate RUDRM or to run a
trial for a team. For content that matters, finish here, then read
[How a deployment fits together](/guide/deployment-overview) and [PKI for production](/install/production-pki).

## Guided setup

`setup.ps1` in the repository root does everything on this page for you. It asks for the server
name, organization, administrators, key storage (OpenBao, Eviden KMS or a file), port, logging and
Tier E rules, shows a summary, and then:

1. clones the repository, or offers a `git pull` if you run it from a checkout;
2. builds the PKI without sample people, and issues a certificate for each administrator;
3. writes `deploy/.env` and `server/.env`, builds the image and starts the stack;
4. creates the database, then signs in as each administrator through the front door to check it works;
5. on Windows, builds the [MSI](/install/msi-build) with your server address and CA already in it;
6. prints what you need to start: the address, the certificates, where the MSI and the data are, the first steps, and what to back up.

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

It uses the PKI built here, so the same limits apply: the CA keys, and OpenBao's unseal key, stay on
the server (the unseal key in a folder you choose, apart from the data). For a company CA, follow [the enterprise example](/install/example-enterprise-pki).

### The administrators' certificate passwords

Setup asks for one administrator, then for any others. It makes a certificate for each of them,
`pki/out/classical/users/<email>.p12`, with its own random password. It shows the passwords in the
terminal, in green at the very end, and **doesn't save them anywhere**, so write them down. Send each
person their `.p12` and password separately; they need both to sign in from a browser. On Windows,
setup can import the first administrator's certificate into this PC for you.

To add an administrator later, run setup again and name them, or use [the console](/configure/people).

If you lose a password, make a new `.p12` from the private key, which is still in the PKI folder.
Run this from the repository root; it asks for a new password and replaces the old file. The
certificate stays the same, so there is nothing to enroll again.

::: code-group

```powershell [Windows PowerShell]
$email = 'admin@example.com'
docker run --rm -it -v "${PWD}/pki:/pki" -w /pki/out/classical alpine/openssl:latest `
  pkcs12 -export -inkey "users/$email.key" -in "users/$email.crt" `
  -certfile ca-bundle.pem -name $email -out "users/$email.p12"
```

```sh [Linux]
email=admin@example.com
docker run --rm -it -v "$PWD/pki:/pki" -w /pki/out/classical alpine/openssl:latest \
  pkcs12 -export -inkey "users/$email.key" -in "users/$email.crt" \
  -certfile ca-bundle.pem -name "$email" -out "users/$email.p12"
```

:::

::: warning
The `.key` file beside the `.p12` is not encrypted. Anyone who can read that folder can sign in as that
administrator without the password, so keep it private.
:::

### Settings setup.ps1 doesn't ask about

One environment variable changes what the script does. Set it before you start:

| Variable | Default | Meaning |
|---|---|---|
| `COMPOSE_PROJECT_NAME` | `drm` | Names the containers. To run a second instance on one machine, set a new name and a new `DRM_DATA_DIR`, with its own empty data and another port. The script saves it in `deploy/.env`, so you set it once. |
| `DRM_DATA_DIR` | `./data` | Folder holding all container state, one subdirectory per service (`postgres_data`, `rustfs_data`, `proxy_certs`, the key-server data, caches): back it up as a folder, and delete one subdirectory (stack stopped) to reset that service. The script asks where it is, with this as the default. |

```powershell
$env:COMPOSE_PROJECT_NAME = 'rudrm-trial'; .\setup.ps1
```

These have no question. Put them in `deploy/.env` and run the script again, which keeps lines it
doesn't manage:

| Variable | Default | Meaning |
|---|---|---|
| `DEVICE_ENROLL_CA_DIR` | `/pki/enroll-ca` | Folder, as the container sees it, with your company's machine-certificate CA and CRL. |
| `DEVICE_EK_CA_DIR` | `/pki/ek-ca` | Folder, as the container sees it, with TPM makers' certificates (the PKI build seeds it from the bundled `pki/tpm-makers.pem`; `pki/tpm-makers.ps1` refreshes both). |
| `DEVICE_REVERIFY_DAYS` | `90` | How often a PC admitted by machine certificate must show it again. |
| `OPENSEARCH_DASHBOARDS_HOST_PORT` | `5601` | Port for OpenSearch Dashboards on this computer. |
| `OPENSEARCH_ADMIN_PASSWORD`, `VECTOR_OPENSEARCH_PASSWORD`, `AUDIT_SHIP_TOKEN` | random | Set them before OpenSearch first starts to choose your own. |

The script sets these from your answers: `PKI_DIR`, `DRM_DATA_DIR`, `COMPOSE_FILE`, `COMPOSE_PATH_SEPARATOR`,
`COMPOSE_PROFILES`, `KMS_PROVIDER`, `PROXY_BIND`, `PROXY_HOST_PORT`, `DEVICE_REQUIRE_TPM` and
`DEVICE_ATTESTATION`. If your shell has one of them, `LICENSE_SIGNER` or an OpenSearch password set,
the script says so and ignores it, because it would override `deploy/.env`. All server settings are
in [Server settings](/configure/settings).

On Linux, Docker creates a missing data subdirectory root-owned. Services that run as another
user then cannot write theirs: give Grafana's and Prometheus's to theirs before the first start
(`sudo chown -R 472:472 deploy/data/grafana_data`, `sudo chown -R 65534:65534 deploy/data/prometheus_data`),
and check a service's log for "permission denied" if one refuses to start.

The rest of this page is the same installation by hand, with sample people.

## What you need

| Tool                                                      | Why                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Git                                                       | To check out the repository                                                      |
| Docker Engine with Compose v2 (Docker Desktop on Windows) | Builds and runs everything, including the one-off commands that need OpenSSL 3.5 |

Nothing else goes on the server. Node, OpenSSL and `dotenvx` all run inside containers. Node on the
host is optional: it is for `tests/`, and for encrypting `server/.env` (step 3).

The agent, the Office add-ins and the Windows installer are separate and come later
([Install on Windows PCs](/install/windows-msi)).

## 1. Decide on the PKI

RUDRM always uses **two** certificate hierarchies. The server will not start without both:

| Hierarchy             | Algorithm   | Who it identifies                                                                                                       |
| --------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Classical**         | ECDSA P-384 | People. Browsers can only present a classical client certificate. The server's own TLS certificate comes from here too. |
| **Post-quantum (PQ)** | ML-DSA      | The license-signing key and, in the test PKI, the sample device. Browsers never see this chain.                         |

Each hierarchy is a root CA, an intermediate CA signed by the root, and certificates signed by the intermediate. You choose who runs them:

| Choice                      | Use it when                                                    | Classical               | PQ                                      |
| --------------------------- | -------------------------------------------------------------- | ----------------------- | --------------------------------------- |
| **Self-hosted** (this page) | Evaluating, or a small trial. You have no company CA to use.   | `make-pki.sh` builds it | `make-pki.sh` builds it                 |
| **Company CA for people**   | You already issue user certificates and want to keep doing so. | Exported from your CA   | `make-pki.sh` builds it (`PKI_ONLY=pq`) |

The company CA route is [Example: an enterprise PKI](/install/example-enterprise-pki). If you take it,
follow that page for the PKI and come back here for step 3. The rest of this page is the self-hosted
route.

Whichever you pick, the server expects both the `classical` and `pq` certificates to be in the same directory. The server looks in `PKI_DIR`, which should have both `classical/` and `pq/`
inside it.

## 2. Build the self-hosted PKI

`pki/make-pki.sh` builds both hierarchies ( `classical`, `pq`) in one container run. It needs OpenSSL 3.5 for ML-DSA,
which is why it runs in the `alpine/openssl` image instead of on your host.

### The fields

Set these before you run it. Every one has a default that gives the generic RUDRM test PKI; for a trial your colleagues will use, set at least the first four.

| Variable          | Default      | What it sets                                                                                                          | Choose                                                                   |
| ----------------- | ------------ | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PKI_ORG`         | `RUDRM Test` | `O=` (organization) in every certificate                                                                              | Your organization's name                                                 |
| `PKI_CA_NAME`     | `RUDRM`      | First words of each CA's common name: `<name> Classical Root CA`, `<name> Classical Intermediate CA`, and the PQ pair | A short name for your PKI                                                |
| `PKI_SERVER_NAME` | `drm.local`  | The web server's name in its certificate, and in the CRL and OCSP addresses                                           | The host name people will type in the browser, such as `drm.example.com` |
| `PKI_USER_DOMAIN` | `rudrm.test` | The sample people are `alice@<domain>` and so on                                                                      | Your email domain                                                        |
| `PKI_OUT_DIR`     | `out`        | The folder under `pki/` to write. **Wiped first.**                                                                    | Leave it, or use a new name to keep an earlier PKI                       |
| `PKI_SAMPLES`     | `1`          | `1` builds the sample people (alice, bob, carol, mallory) and the sample device-01. `0` builds none of them           | `0` for a real deployment; leave it for a trial                          |
| `PKI_ONLY`        | both         | `classical` or `pq`: build one hierarchy and leave the other in the folder alone                                      | Only for the company CA route                                            |

What this builds, with the fixed parts:

| Certificate                            | Subject                                                                    | Key                                    | Valid for       |
| -------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------- | --------------- |
| Classical root                         | `O=<org>, CN=<name> Classical Root CA`                                     | ECDSA P-384                            | 20 years        |
| Classical intermediate                 | `CN=<name> Classical Intermediate CA`                                      | ECDSA P-384                            | 15 years        |
| Server                                 | `CN=<server name>`, alternative names: that name, `localhost`, `127.0.0.1` | ECDSA P-384                            | 825 days        |
| Sample people (unless `PKI_SAMPLES=0`) | `CN=alice@<domain>`, also bob, carol, mallory                              | ECDSA P-384                            | 825 days        |
| PQ root and intermediate               | `CN=<name> PQ Root CA`, `<name> PQ Intermediate CA`                        | ML-DSA-87 root, ML-DSA-65 intermediate | 20 and 15 years |
| License signer                         | `CN=<name> License Signer`                                                 | ML-DSA-65                              |                 |

**The server name matters.** Browsers check it against the certificate. A name that is not in the
list above (for example the server's IP address) gets a certificate warning. Set `PKI_SERVER_NAME`
to a name your users can resolve, then build.

### Run it

From the repository root. Quote any value with a space.

::: code-group

```sh [Linux / macOS]
cd pki
docker run --rm -v "$(pwd):/pki" -e HOME=/tmp \
  -e "PKI_ORG=Example Corp" -e "PKI_CA_NAME=Example Corp" \
  -e PKI_USER_DOMAIN=example.com -e PKI_SERVER_NAME=drm.example.com \
  -e PKI_OUT_DIR=out-example \
  --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
```

```powershell [Windows PowerShell]
cd pki
docker run --rm -v "${PWD}:/pki" -e HOME=/tmp `
  -e "PKI_ORG=Example Corp" -e "PKI_CA_NAME=Example Corp" `
  -e PKI_USER_DOMAIN=example.com -e PKI_SERVER_NAME=drm.example.com `
  -e PKI_OUT_DIR=out-example `
  --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
```

:::

For the generic test PKI, run the same command with no `-e` options. It ends with
`== done: /pki/out-example ==`. Check the names:

::: code-group

```sh [Linux / macOS]
docker run --rm -v "$(pwd)/out-example:/p" alpine/openssl:latest x509 \
  -in /p/classical/server/server.crt -noout -subject -issuer -ext subjectAltName
```

```powershell [Windows PowerShell]
docker run --rm -v "${PWD}/out-example:/p" alpine/openssl:latest x509 `
  -in /p/classical/server/server.crt -noout -subject -issuer -ext subjectAltName
```

:::

It prints the organization, the issuing intermediate, and the names the certificate covers.

When the script finishes it prints **next steps**, which are also what the rest of this page expands on:

1. **Which CA to trust on clients.** `pki/<folder>/classical/ca/root.crt` goes into the trust store of every machine whose browser connects. `classical/ca-bundle.pem` is the chain for `rudrm-agent` (`CABUNDLE`) and test scripts. The PQ root is not for browsers. Steps per system: [Use the test certificates](/install/pki-clients).
2. **How to make a certificate for a person.** The server holds no CA key, so you do it, and then enroll the `.crt` in the console (Admin → People):

   ```sh
   # from the repo root; Windows: .\pki\user-pki.ps1 add person@example.com
   docker run --rm -v "$(pwd)/pki:/pki" -e HOME=/tmp -e PKI_OUT_DIR=out-example \
     --entrypoint sh alpine/openssl:latest /pki/user-pki.sh add person@example.com
   ```

   It writes `<folder>/classical/users/person@example.com.p12` and prints its password once. [People and certificates](/configure/people) has the rest.

**With `PKI_SAMPLES=0` there is nobody to sign in as.** Make the first administrator's certificate with step 2, copy it where the server container can read it (it can read the PKI folder, which Compose mounts at `/pki`), and name it when you seed in step 4: `docker compose exec -T -e SEED_ADMIN_CERT=/pki/classical/users/admin@example.com.crt nuxt-mtls npm run db:seed`. That creates the person as administrator; everyone else is added in the console.

The folder now holds `classical/` and `pq/`. [Certificates and the test PKI](/install/pki) lists
every file and who uses it. `out*/` is gitignored; back it up, because the private keys are in it
and unencrypted.

::: warning Test-grade
The root keys sit on the same disk as the server, unencrypted, and the sample people are real
certificates with a published password (`drm-dev`). Treat this PKI as a trial. For real content
keep your CA offline and read [PKI for production](/install/production-pki).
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
cp .env.example .env     # replaces the encrypted file from git with plain values
touch .env.keys          # Compose requires the file to exist; empty is fine
cd ..
```

```powershell [Windows PowerShell]
cd server
Copy-Item .env.example .env     # replaces the encrypted file from git with plain values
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

Compose has no default PKI, so you tell it which one. Copy the scenario file and point it at the
folder from step 2:

::: code-group

```sh [Linux / macOS]
cd deploy
cp local.env .env
sed -i 's#^PKI_DIR=.*#PKI_DIR=../pki/out-example#' .env     # the folder you built in step 2
```

```powershell [Windows PowerShell]
cd deploy
Copy-Item local.env .env
(Get-Content .env) -replace '^PKI_DIR=.*', 'PKI_DIR=../pki/out-example' | Set-Content .env
```

:::

If you kept the default `PKI_OUT_DIR=out`, skip the second line. `local.env` also selects the
Compose files (`COMPOSE_FILE`) and the file-based key backend. The other scenario files (OpenBao,
Eviden KMS, a company CA) and every setting in them are in [Server settings](/configure/settings).

## 4. Build and start the containers

Still in `deploy/`:

```sh
# Build the image and start the front door (nginx, the only published port), the mTLS app,
# the dev UI, Postgres, RustFS and the test PKI's OCSP responders
docker compose up -d --build

# Create the schema, then the sample people. Pass the domain you chose in step 2.
docker compose exec -T nuxt-mtls npm run db:migrate
docker compose exec -T -e PKI_USER_DOMAIN=example.com nuxt-mtls npm run db:seed
```

Leave out `-e PKI_USER_DOMAIN=...` if you used the default domain.

`nuxt-mtls` builds the app each time it starts, which takes 1-3 minutes. It is ready when its log
shows `RUDRM listening on https://0.0.0.0:8443`:

```sh
docker compose logs -f nuxt-mtls
```

Run `db:migrate` and `db:seed` once that line has appeared. `db:seed` loads the sample people from
the PKI folder and makes `alice` the administrator (with `PKI_SAMPLES=0` it loads none, and `SEED_ADMIN_CERT` makes the first administrator instead). Run it again after every PKI rebuild, because
the certificates' fingerprints change.

`curl` on Windows can't use `X25519MLKEM768`, so a curl check can fail while the server is fine.
Watch the log instead.

## 5. Sign in from a browser

The browser machine needs to find the server by the name in its certificate, trust the PKI's root,
and hold a person's certificate. [Use the test certificates](/install/pki-clients) has the steps
for Windows and Linux; in short:

1. Map the server name to the server's IP in the browser machine's `hosts` file (not needed when DNS already does).
2. Trust `classical/ca/root.crt`.
3. Import `classical/users/alice.p12` (password `drm-dev`).
4. Open `https://<server name>` (add `:<PROXY_HOST_PORT>` if you changed it).

The landing page shows which person you're signed in as. That is the end of the quick start.

On a remote Linux server, set `PROXY_BIND=0.0.0.0` in `deploy/.env` (not `server/.env`; Compose reads it from there), recreate the stack with `docker compose up -d`, and open that port (443, or your `PROXY_HOST_PORT`) in its firewall.

## What is published

Only these ports are published to the host:

| Port           | What                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 127.0.0.1:443  | The front door: an nginx that passes TLS straight through to the mTLS app ([Single front door](/install/front-door)). `PROXY_BIND` and `PROXY_HOST_PORT` change the address and port. |
| 127.0.0.1:5601 | OpenSearch Dashboards (logs, audit, metrics, alerts), with the `opensearch` profile                                                                                                   |

The mTLS app (8443) and the dev UI (3000) are not published: everything reaches the app through the front door. Everything else talks over the compose network. For a direct check from the host, `docker-compose.debug.yml` publishes 8443 and 3000 on 127.0.0.1.

## Next

- **Add people.** [Add and remove people](/configure/people).
- **Add the endpoint (Tier E and Office).** Build and register the agent: [Install on Windows](/install/windows-msi). For a development build, `cd agent; cargo build --release`, then `extension/README.md` and `office-addin/README.md`.
- **Enroll the PC's device.** [Enroll a device](/configure/devices). Without it, Tier E content can't be opened on this machine.
- **Use a key server or the single front door.** [Key backends](/install/key-backends), [Single front door](/install/front-door).
- **Check it all works.** [Manual test plan](/verify/test-plan).
