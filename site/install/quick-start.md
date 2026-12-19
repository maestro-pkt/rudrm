# Quick start: run it on one machine

Everything runs on one machine. Windows 11 is the main target, and Linux works for the server
and Tier D. The [manual test plan](/verify/test-plan) phase 0 has more detail.

## Install

| Tool                                               | Why                                        | Windows                                               |
| -------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------- |
| Docker Desktop                                     | Runs the server, Postgres, RustFS and OCSP | `winget install Docker.DockerDesktop`                 |
| Node ≥ 24.7 (host, optional)                       | Tests and `tests/manual/*` scripts         | `winget install OpenJS.NodeJS`                        |
| dotenvx                                            | Decrypts `server/.env`                     | `npm i -g @dotenvx/dotenvx`                           |
| Rust + MSVC linker (Tier E only)                   | Builds `rudrm-agent`                       | `winget install Rustlang.Rustup`, plus VS Build Tools |
| Visual Studio 2026 + Office workload (Office only) | Builds the VSTO add-ins                    | See `office-addin/README.md`                          |

You also need **`server/.env.keys`**. It holds the private key that decrypts `server/.env`. It
isn't in git: get it from whoever runs the project, and never commit it.

## First start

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

## Browser

Follow [PKI guide](/install/pki) → "Using the certs in Chrome / Edge":

1. Trust the classical root.
2. Import a person's `.p12` (password `drm-dev`).
3. Open https://localhost:8443.

The landing page shows which person you're signed in as.

## Endpoint (Tier E and Office), optional

```powershell
cd agent; cargo build --release
.\target\release\rudrm-agent.exe pipe-server --tray      # Office pipe, tray icon to pick the person
```

- Native-messaging registration for the extension: see `extension/README.md`.
- The add-ins: see `office-addin/README.md`.
- To install everything the way an end user gets it, build the MSI (`deploy/msi/README.md`).

Only these ports are published to the host:

| Port           | What                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| 3000           | Dev UI, plain HTTP                                                                                          |
| 8443           | The mTLS app                                                                                                |
| 127.0.0.1:5601 | OpenSearch Dashboards (logs, audit, metrics, alerts), with the `opensearch` profile                         |
| 127.0.0.1:443  | The passthrough proxy, with the `proxy` profile ([Single front door](#single-front-door-passthrough-proxy)) |

Everything else talks over the compose network.

On an installed machine (the MSI) the device key is not a file: the `RudrmDevice` service holds
it, made in the TPM by `rudrm-agent enroll` and enrolled by an administrator
([people and devices guide](/configure/people), "Enrolla device"). Set `DEVICE_REQUIRE_TPM=1` in the server's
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
