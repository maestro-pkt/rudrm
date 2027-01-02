# Certificates and the test PKI

RUDRM holds no classical CA. The certificates that browsers, people and the web server use come from
the [RUDRM PKI](https://git.thegoobs.com/pest/pki), a separate system with its own CA hierarchy,
certificate portal and revocation lists. RUDRM keeps its post-quantum hierarchy, for devices and
licenses.

|                          | For real use                                                               | For trying RUDRM on one computer |
| ------------------------ | -------------------------------------------------------------------------- | -------------------------------- |
| People's certificates    | the PKI's portal; the key never leaves the person's browser                | `testkit`, password `drm-dev`    |
| CA certificates and CRLs | `trust-sync` fetches them from the PKI                                     | written by `testkit`             |
| Web server certificate   | issued by the PKI, renewed by [`renew-certs.sh`](/install/front-door)      | written by `testkit`             |
| Post-quantum hierarchy   | `make-pki.sh`, or your own ([PKI for production](/install/production-pki)) | `make-pki.sh`                    |

**The test PKI's keys are readable by anyone. Never use it for real data or let other computers
reach a server that trusts it.**

[`setup.ps1`](/install/quick-start) asks which of the two you want and does the rest.

## A running RUDRM PKI

**If it runs on the same computer**, choose "A running RUDRM PKI on this computer" in `setup.ps1` and
give it the PKI's folder. It reads the address and the root's fingerprint, has the PKI issue the
server certificates into `deploy/tls`, and gets each administrator's certificate from the portal, or
prints an invitation link for one who has none. The PKI needs its portal, and its Services CA must be
allowed to certify the server's name, `rudrm.internal` and `logs.localhost`.

**If it runs elsewhere**, RUDRM needs three things from it:

1. **Its public address**, and **the SHA-256 fingerprint of its root** from the ceremony record.
   Add `docker-compose.trust-sync.yml` to `COMPOSE_FILE` and set `PKI_URL`, `PKI_ROOT_SHA256` and
   `CLASSICAL_TRUST_DIR` in `deploy/.env`. `trust-sync` fetches the CA certificates and revocation
   lists every minute and believes only what the pinned root signed. It holds no key.
2. **The web server's certificate and the admin tools'.** On the PKI's machine:

   ```sh
   scripts/pki.sh cert service drm.example.com --out /srv/rudrm/tls
   scripts/pki.sh cert service logs.rudrm.internal logs.localhost --out /srv/rudrm/tls
   ```

   RUDRM reads `server.crt`, `server.key`, `admin.crt` and `admin.key` from `SERVER_TLS_DIR` and
   `PROXY_TLS_DIR`, so rename the two pairs to those names. The PKI refuses a name outside its
   constraints; adding one needs a ceremony there.

3. **The first administrator's `.crt`**, from the portal, for `SEED_ADMIN_CERT`
   ([Quick start](/install/quick-start)).

The image `trust-sync` runs is built from a commit of the PKI's repository pinned in the Compose
file. Set `PKI_SOURCE` to a checkout's `images/pki` directory to build from there instead.

## The test PKI

`setup.ps1` puts your organization in the names of the browser-facing CAs, such as
`TEST ONLY Goobnet Users CA`, when it is at most 23 letters, digits, spaces and `. _ -` (testkit:
`TESTKIT_ORG`). Existing certificates keep their names: delete the `web` folder to make new ones.

There are two ways to do this. Pick one:

- **Option 1:** [`setup.ps1`](/install/quick-start), the quick way. Choose **A test PKI**; it does most of the work for you.
- **Option 2:** manual commands, below.

For option 2, from the repository root:

```sh
cd pki
# first, so that it is yours: the next container runs as root
mkdir -p out/web
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
  alpine/openssl:latest /pki/make-pki.sh
cd ../deploy
docker compose -f docker-compose.pki.yml run --rm --build testkit
```

`MSYS_NO_PATHCONV=1` is for Git Bash on Windows; from PowerShell, use `${PWD}` instead of `$(pwd)`.
On Linux, set `PKI_UID=$(id -u) PKI_GID=$(id -g)` for the last command so the files are yours.

`make-pki.sh` writes the post-quantum hierarchy to `pki/out/pq/`, with a sample device key, and the
TPM makers' certificates to `pki/out/ek-ca/`. `testkit` writes `pki/out/web/`:

| File                                   | What it is                                                             |
| -------------------------------------- | ---------------------------------------------------------------------- |
| `root.crt`                             | the test root: import this one into your browser                       |
| `issuers/users-g1-p384.crt`, `.crl`    | the CA that issues people's certificates, and its revocation list      |
| `issuers/services-g1-p384.crt`, `.crl` | the CA that issues server certificates                                 |
| `generations.json`                     | which CA may sign a person in, and where its certificate and list are  |
| `ca-bundle.pem`                        | the issuing CAs and the root, for the agent and scripts                |
| `server/server.{crt,key}`              | the web server's certificate: `drm.local`, `localhost`, `127.0.0.1`    |
| `server/admin.{crt,key}`               | the admin tools' certificate                                           |
| `users/<name>.{crt,key,p12}`           | alice, bob, carol and mallory (revoked); `.p12` password `drm-dev`     |
| `state/`                               | the test Users CA itself, kept so that people can be added and revoked |

Add or revoke a test person, from `deploy/`:

```sh
docker compose -f docker-compose.pki.yml run --rm testkit testkit user add dave@rudrm.test
docker compose -f docker-compose.pki.yml run --rm testkit testkit user revoke dave@rudrm.test
```

Running `testkit` again without arguments replaces the whole of `web/`: every certificate changes.
Restart the stack and seed again afterwards.

## Sample identities

| Identity               | Expected `/api/whoami` result                                      |
| ---------------------- | ------------------------------------------------------------------ |
| **alice@rudrm.test**   | `200`; a creator, and the administrator after a seed               |
| **bob@rudrm.test**     | `200`; a recipient                                                 |
| **carol@rudrm.test**   | `200`; a valid certificate with no rights                          |
| **mallory@rudrm.test** | `401 client certificate revoked`                                   |
| **device-01**          | `200` with `ownerType: "device"` (command line only; post-quantum) |

## Devices

A device needs no certificate from either PKI. The device service on each PC makes its own keys in
the TPM and asks the server to enroll them; the administrator approves it, or a company machine
certificate admits it at once. See [Enroll a device](/configure/devices).

## Next

[Use a certificate](/install/pki-clients) in a browser or from the command line.
