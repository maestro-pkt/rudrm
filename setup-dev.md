# Set up RUDRM and the PKI for development

RUDRM (this repository) takes browser, server and people's certificates from the
[RUDRM PKI](https://git.thegoobs.com/pest/pki). For development there are two ways to get them:

|                       | Test PKI (`testkit`)           | Local full PKI                                        |
| --------------------- | ------------------------------ | ----------------------------------------------------- |
| Use it for            | everyday work and tests        | work on the portal, trust sync, renewal or revocation |
| Time                  | one command                    | a practice ceremony                                   |
| People's certificates | ready-made, password `drm-dev` | from the portal                                       |

Everything here is for your own computer. Test keys are readable by anyone.

## What you need

| Tool                                                  | For                                         |
| ----------------------------------------------------- | ------------------------------------------- |
| Git, Docker with Compose v2.20 or later               | everything                                  |
| Node 24.7 or later                                    | RUDRM tests (ML-KEM and ML-DSA)             |
| Node 22                                               | PKI tests                                   |
| PowerShell 7.3 or later                               | `setup.ps1`, `pki.ps1`                      |
| `gitleaks`, `shellcheck`                              | PKI secret scanning and lint                |
| Rust, MSVC linker, Visual Studio with Office workload | the agent and Office add-ins (Windows only) |

In Git Bash on Windows, set `MSYS_NO_PATHCONV=1` before running Linux containers.

## Check out

```sh
git clone https://git.thegoobs.com/pest/pki.git
git clone https://github.com/maestro-pkt/rudrm.git
```

## The PKI on its own

```sh
cd pki
# secret scanning, once per clone
git config core.hooksPath .githooks

mkdir -p data-test
# a throwaway PKI in data-test/
docker compose -f compose.test.yml run --rm testkit
```

On Linux, if your user ID isn't 1000, put `PKI_UID=$(id -u) PKI_GID=$(id -g)` before that command.

```sh
# all tests (they build the images)
node --test --test-concurrency=3 "tests/*.test.mjs"
# one file
node --test tests/lifecycle.test.mjs
docker build --target tools -t rudrm-pki/tools:dev images/pki
# the portal
docker build -t rudrm-pki/portal:dev portal
# the ceremony in a browser (Linux)
node ceremony-ui/server.mjs
# the documentation site
(cd docs && npm ci && npm run dev)
```

The [practice run](https://pki-docs.rudrm.org/guide/tutorial.html) walks through the whole system.

## RUDRM with the test PKI

There are two ways to do this. Pick one:

- **[Option 1: `setup.ps1`](#option-1-setupps1-the-quick-way)**, the quick way. It does most of the work for you.
- **[Option 2: manual commands](#option-2-manual-commands)**, if you want to run each step yourself.

Don't do both.

### Option 1: `setup.ps1` (the quick way)

From the `rudrm` folder, run this and choose **A test PKI**:

```sh
pwsh ./setup.ps1
```

### Option 2: manual commands

From the `rudrm` folder:

**1. Certificates.** The post-quantum hierarchy, then `testkit`:

```sh
cd pki
# first, so that it is yours: the next container runs as root
mkdir -p out/web
docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
cd ../deploy
PKI_UID=$(id -u) PKI_GID=$(id -g) docker compose -f docker-compose.pki.yml run --rm --build testkit
cd ..
```

In PowerShell, use `${PWD}` for `$(pwd)` and leave out `PKI_UID` and `PKI_GID`.

`testkit` is built from a commit of the PKI pinned in the Compose file. To build **your own checkout**
instead, set `PKI_SOURCE` to its `images/pki` folder:

```sh
# PowerShell: $env:PKI_SOURCE = "..."
export PKI_SOURCE=$HOME/dev/pki/images/pki
```

**2. Settings.** `server/.env` in git is encrypted with the maintainers' key. If you don't have that
key, replace it with a plain one and keep git from committing it:

```sh
git update-index --skip-worktree server/.env
cp server/.env.example server/.env
# Compose requires the file; empty is fine
touch server/.env.keys
cp deploy/local.env deploy/.env
# Does something only in WSL with the checkout on a Windows drive, where postgres cannot run:
# keep the data in your Linux home instead.
case "$PWD" in /mnt/*) sed -i "s|^DRM_DATA_DIR=.*|DRM_DATA_DIR=$HOME/rudrm-data|" deploy/.env ;; esac
```

If you have the maintainers' `server/.env.keys`, skip the first three commands.

**3. Start.**

```sh
cd deploy
# rustfs runs as its own user, which must own its folders.
docker compose run --rm --no-deps --user 0 --entrypoint chown rustfs -R 10001:10001 /data /logs
docker compose up -d --build
# wait for "RUDRM listening", then Ctrl+C
docker compose logs -f nuxt-mtls
docker compose run --rm migrate
docker compose exec -T nuxt-mtls npm run db:seed
```

**4. Sign in.** Trust `pki/out/web/root.crt`, import `pki/out/web/users/alice.p12` (password
`drm-dev`) and open `https://localhost`. `alice` is the administrator, `bob` a recipient, `carol` has
no rights and `mallory` is revoked. See [Use a certificate](site/install/pki-clients.md).

Rebuilding the PKI changes every certificate: restart the stack and seed again.

### The development loop

| You changed                        | Do this (from `deploy/`)                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Server or UI code                  | `docker compose restart nuxt-mtls` (it builds again at start)                                        |
| `package.json` or the `Dockerfile` | `docker compose up -d --build`                                                                       |
| `server/server/db/schema.ts`       | `docker compose run --rm --no-deps nuxt npm run db:generate`, then `docker compose run --rm migrate` |

The `nuxt` service reloads on edits, but it is plain HTTP with no client certificate, so every
protected page answers 401. Use `nuxt-mtls` for anything that needs a signed-in person.

To reach the internal ports (3000, 8443, Postgres, RustFS) from your computer, add the debug file:

```sh
docker compose -f docker-compose.yml -f docker-compose.pki-local.yml -f docker-compose.debug.yml up -d
```

Optional profiles: `--profile openbao` or `--profile kms` (key server), `--profile opensearch` (logs),
`--profile monitoring` (Prometheus and Grafana). See [Key backends](site/install/key-backends.md).

### Add a test person

```sh
docker compose -f docker-compose.pki.yml run --rm testkit testkit user add dave@rudrm.test
```

Then in RUDRM: **Admin → People → Add person…**, and enroll `pki/out/web/users/dave@rudrm.test.crt`.

### Tests

The tests start their own `rudrm-test` stack and PKI, so nothing needs to be running.

```sh
# Linux, first run
mkdir -p pki/out-test deploy/data-test
cd tests
npm install
# no Docker needed
npm run test:unit
# API tests
npm test
# browser tests (Chrome or Edge)
npm run test:e2e
# stop the test stack
npm run test:down
```

- If ports 18443 or 14443 are taken, set `TEST_APP_PORT` and `TEST_PROXY_PORT`.
- To use Chromium instead of Chrome, set `DRM_CHANNEL=chromium`.
- For the agent: `cd agent && cargo test`.

More in [tests/README.md](tests/README.md).

## RUDRM with a local full PKI

Use this to run both systems together as they run for real, with the portal and trust sync.

1. Add names for this computer to your hosts file:
   `127.0.0.1 drm.rudrm.test pki.rudrm.test`.
2. In the `pki` folder, create `.env`:

   ```
   COMPOSE_PROFILES=portal
   PKI_UID=1000
   PKI_GID=1000
   PKI_PUBLIC_URL=http://192.168.1.10:8080
   PKI_PORTAL_URL=https://pki.rudrm.test:8443
   ```

   Set `PKI_UID` and `PKI_GID` to `id -u` and `id -g`. In `PKI_PUBLIC_URL`, use **this computer's
   network address**, not `localhost`: RUDRM's `trust-sync` container must be able to reach it.

3. Build the tools image, run `scripts/pki.sh init-host`, hold a practice
   [ceremony](https://pki-docs.rudrm.org/runbooks/ceremony.html) and `import` both bundles. Give the
   Services CA these names: `drm.rudrm.test,pki.rudrm.test,rudrm.internal,logs.localhost`.
4. Start it and give the portal its certificate:

   ```sh
   docker compose up -d --build --wait postgres users-ca services-ca
   mkdir -p secrets/portal
   scripts/pki.sh cert service pki.rudrm.test --out secrets/portal
   scripts/pki.sh portal init
   docker compose up -d --build --wait
   scripts/pki.sh portal admin add you@rudrm.test
   ```

   On Windows use `scripts\pki.ps1` with the same arguments.

5. In the `rudrm` folder, run `pwsh ./setup.ps1`, choose **A running RUDRM PKI on this computer**, give
   the `pki` folder, and use `drm.rudrm.test` as the server name. If a RUDRM test instance already
   exists here, use a separate clone and set `COMPOSE_PROJECT_NAME` to a new name.
6. Trust the root (`pki/data/public/root.crt`), import your `.p12` and open
   `https://drm.rudrm.test`.

## Before you commit

- RUDRM: a server change needs a test, and a behavior change needs its page in `site/` updated.
- PKI: run `shellcheck -S warning images/pki/bin/* images/postgres-ha/bin/* scripts/*.sh
  config/postgres-init.sh .githooks/pre-commit`. A change to `pki.sh` usually needs the same change in
  `pki.ps1`.
- Never commit a plain `server/.env`, `.env.keys`, `deploy/.env` or anything under a `secrets/` folder.
