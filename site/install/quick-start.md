# Quick start: run it on one machine

By the end of this page you have the server running in Docker on your machine and you are signed
in as a sample person in your browser. It takes about 15 minutes, most of it the first build.

This is the development setup, with a throwaway test PKI and a key file on disk. It is not for real
content. For a company deployment start at [How a deployment fits together](/guide/deployment-overview).
Windows 11 is the main target; Linux works for the server and Tier D.

## Install

| Tool | Why | Windows |
| --- | --- | --- |
| Docker Desktop | Runs the server, Postgres, RustFS and the test PKI's OCSP responders | `winget install Docker.DockerDesktop` |
| Node ≥ 24.7 (host, optional) | Tests and `tests/manual/*` scripts | `winget install OpenJS.NodeJS` |
| dotenvx | Decrypts `server/.env` | `npm i -g @dotenvx/dotenvx` |
| Rust + MSVC linker (Tier E only) | Builds `rudrm-agent` | `winget install Rustlang.Rustup`, plus VS Build Tools |
| Visual Studio 2026 + Office workload (Office only) | Builds the VSTO add-ins | See `office-addin/README.md` |

You also need **`server/.env.keys`**. It holds the private key that decrypts `server/.env`. It
isn't in git: get it from whoever runs the project, and never commit it.

## Choose the PKI first

The server needs certificate authorities to know who is signing in, and the Compose stack has no
default for them. You pick one by copying a scenario file to `deploy/.env`:

| You want | PKI | Copy |
| --- | --- | --- |
| To try it on this machine (this page) | The test PKI you build in step 1 | `local.env` |
| To try it with your company CA | Your CA, exported to `pki/out-enterprise` | `enterprise.env` ([example with step-ca](/install/example-enterprise-pki)) |

The rest of this page follows the first row. [Pick a scenario file](/configure/settings#pick-a-scenario-file)
lists the other files (OpenBao, Eviden KMS, production).

## First start

```powershell
# 1. Build the test PKI (wipes and rebuilds pki/out every time)
cd pki
$env:MSYS_NO_PATHCONV=1
docker run --rm -v "${PWD}:/pki" -e HOME=/tmp --entrypoint sh alpine/openssl:latest /pki/make-pki.sh

# 2. Choose it
cd ..\deploy
Copy-Item local.env .env

# 3. Start the stack: app (:3000 plain HTTP), mTLS app (:8443), Postgres, RustFS, OCSP
docker compose up -d --build

# 4. Create the schema and the sample people (alice, bob, carol, mallory, device-01)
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

## Sign in from a browser

Follow [Use the test certificates](/install/pki-clients):

1. Trust the classical root.
2. Import a person's `.p12` (password `drm-dev`).
3. Open https://localhost:8443.

The landing page shows which person you're signed in as. That is the end of the quick start.

## What is published

Only these ports are published to the host:

| Port           | What                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| 3000           | Dev UI, plain HTTP                                                                                          |
| 8443           | The mTLS app                                                                                                |
| 127.0.0.1:5601 | OpenSearch Dashboards (logs, audit, metrics, alerts), with the `opensearch` profile                         |
| 127.0.0.1:443  | The passthrough proxy, with the `proxy` profile ([Single front door](/install/front-door)) |

Everything else talks over the compose network.

## Next

- **Add the endpoint (Tier E and Office).** Build and register the agent: [Install on Windows](/install/windows-msi). For a development build, `cd agent; cargo build --release`, then `extension/README.md` and `office-addin/README.md`.
- **Enroll the PC's device.** [Enroll a device](/configure/devices). Without it, Tier E content can't be opened on this machine.
- **Add people.** [Add and remove people](/configure/people).
- **Use a key server or the single front door.** [Key backends](/install/key-backends), [Single front door](/install/front-door).
- **Check it all works.** [Manual test plan](/verify/test-plan).
