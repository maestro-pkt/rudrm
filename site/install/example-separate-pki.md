# Example: a separate PKI under example.com

RUDRM's test PKI (`pki/out`) names everything `RUDRM ...` and puts people under
`@rudrm.test`. This example builds a **second, independent PKI** with both hierarchies
(classical ECDSA for people, ML-DSA for devices and licenses) under another name, and runs a
second RUDRM stack on it. Nothing is shared with the first one: not the CAs, not the database,
not the object store.

|                     | Default PKI                            | This example                                  |
| ------------------- | -------------------------------------- | --------------------------------------------- |
| Directory           | `pki/out`                              | `pki/out-example`                             |
| Organization (`O=`) | `RUDRM Test`                           | `Example Corp`                                |
| CA names            | `RUDRM Classical Intermediate CA`, ... | `Example Corp Classical Intermediate CA`, ... |
| People              | `alice@rudrm.test`                     | `alice@example.com`                           |
| Web server name     | `drm.local`                            | `drm.example.com`                             |
| Compose project     | `drm`                                  | `drm-example`                                 |

Like the rest of the test PKI, it is for development. Keys sit unencrypted on disk. For a
real deployment read [PKI for production](/install/production-pki).

## What you can change

`pki/make-pki.sh` takes these environment variables (set them with `-e` on `docker run`).
Every default reproduces the standard test PKI.

| Variable          | Default      | Sets                                                                  |
| ----------------- | ------------ | --------------------------------------------------------------------- |
| `PKI_OUT_DIR`     | `out`        | Directory under `pki/` to write. It is wiped first.                   |
| `PKI_ORG`         | `RUDRM Test` | `O=` of every certificate.                                            |
| `PKI_CA_NAME`     | `RUDRM`      | First words of every CA's name (`Example Corp Classical Root CA`).    |
| `PKI_USER_DOMAIN` | `rudrm.test` | Domain of the sample people (`alice@...`) and of `device-01`.         |
| `PKI_SERVER_NAME` | `drm.local`  | Name in the web server certificate and in the CRL and OCSP addresses. |

The server needs nothing but the directory: it reads `classical/` and `pq/` from wherever
`PKI_OUT` points (`PKI_DIR` in compose) and tells the two hierarchies apart by their
intermediate certificates, not by name.

## 1. Build the PKI

Git Bash on Windows, or any shell on Linux, from the repository root:

```sh
cd pki
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd):/pki" -e HOME=/tmp \
  -e PKI_OUT_DIR=out-example \
  -e "PKI_ORG=Example Corp" -e "PKI_CA_NAME=Example Corp" \
  -e PKI_USER_DOMAIN=example.com -e PKI_SERVER_NAME=drm.example.com \
  --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
```

(`MSYS_NO_PATHCONV=1` only matters in Git Bash; leave it off on Linux.) Check the names:

```sh
docker run --rm -v "$(pwd)/out-example:/p:ro" --entrypoint openssl alpine/openssl:latest \
  x509 -in /p/classical/users/alice.crt -noout -subject -issuer
# subject=O=Example Corp, CN=alice@example.com
# issuer=O=Example Corp, CN=Example Corp Classical Intermediate CA
```

## 2. Make your machine find and trust it

Map the server name, trust the classical root, and import a person's certificate. These are
the same steps as for the default PKI, with the new paths (details and the Linux versions:
[Certificates and the test PKI](/install/pki)). In an elevated PowerShell:

```powershell
Add-Content -Path "$env:windir\System32\drivers\etc\hosts" -Value "127.0.0.1 drm.example.com"
Import-Certificate -FilePath .\pki\out-example\classical\ca\root.crt -CertStoreLocation Cert:\CurrentUser\Root
Import-PfxCertificate -FilePath .\pki\out-example\classical\users\alice.p12 `
  -CertStoreLocation Cert:\CurrentUser\My `
  -Password (ConvertTo-SecureString -String "drm-dev" -AsPlainText -Force)
```

Both PKIs can be installed side by side; the browser's certificate picker lists the issuer, so
you can tell `Example Corp` from `RUDRM Test`.

## 3. Start RUDRM on it

From `deploy/`. `PKI_DIR` points the server at the new directory (`local.env` sets the default `../pki/out`; the shell variable below beats it),
`-p` gives the stack its own containers and `DRM_DATA_DIR` its own data directory, and `PROXY_HOST_PORT` moves its front door off 443
if the default stack is running (then browse to `https://<name>:8444`).

```powershell
$env:PKI_DIR = "../pki/out-example"
$env:DRM_DATA_DIR = "./data-example"
$env:PROXY_HOST_PORT = "8444"
docker compose -p drm-example up -d --build proxy nuxt-mtls
docker compose -p drm-example exec -T nuxt-mtls npm run db:migrate
docker compose -p drm-example exec -T -e PKI_USER_DOMAIN=example.com nuxt-mtls npm run db:seed
```

`PKI_USER_DOMAIN` tells the seed which domain `make-pki.sh` gave the sample people. Wait for
`RUDRM listening` in `docker compose -p drm-example logs nuxt-mtls` before migrating.

`PKI_DIR` is read by every `docker compose` command for this project, so keep it set in that
window. In a new window, without it, `up` would recreate the stack on the default PKI. (The
`proxy` service is started explicitly above: `nuxt-mtls` does not depend on it, and the
front-door URL in step 4 needs it.)

## 4. Check it

Open `https://drm.example.com:8444/api/whoami` and pick `alice@example.com`. The response
names the `classical` hierarchy and the user. The same URL with no certificate, or with a
certificate from the other PKI, is a 401.

Someone with a `Example Corp` certificate on the default stack (or the reverse) is refused:
`/api/session` answers `{"signedIn":false,"reason":...}` and every other route is a 401.

## 5. Add a person

`user-pki.sh` issues from this PKI's intermediate when it is given the same two variables:

```powershell
$env:PKI_OUT_DIR = "out-example"; $env:PKI_ORG = "Example Corp"
.\pki\user-pki.ps1 add dave@example.com
```

Enroll the `.crt` from `pki/out-example/classical/users/` in **Admin → People** as described in
[People and devices](/configure/people). Revoking works the same way (`... remove
dave@example.com`); the server rereads the CRL within seconds.

## What does not follow the names

- **rudrm-agent finds the person's certificate in the Windows store by issuer CNs derived
  from the configured CA bundle** (`agent/src/user_cert.rs`; `USER_CA_CN`, defaulting to
  `RUDRM Classical Intermediate CA`, is only the fallback when the bundle names none). With
  these CA names written into this example's bundle, Office clips work without a rebuilt
  agent.
- The browser auto-select policy takes the issuer as a parameter
  (`deploy/policy/browser-policy.ps1 -IssuerCn "Example Corp Classical Intermediate CA"`).
- `tests/` and the test VMs assume `@rudrm.test` and the default `pki/out`. Run them against
  the default stack.
- A new PKI means new fingerprints: re-seed (or re-enroll) after every `make-pki.sh`, as with
  the default one.

## Tear down

```powershell
docker compose -p drm-example down   # deletes this stack's containers, not its data
Remove-Item -Recurse -Force .\pki\out-example, .\data-example
```
