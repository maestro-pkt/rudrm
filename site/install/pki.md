# Certificates and the test PKI

The development and test PKI for RUDRM. Never use these roots, intermediates, or sample
identities outside local development - private keys live unencrypted under `out/` and the
hierarchy has no real-world trust anchoring. For what replaces each piece in a real deployment,
see [PKI for production](/install/production-pki).

Instructions cover **Windows** (PowerShell, plus Git Bash for the Docker commands) and **Linux**
(any shell, Debian/Ubuntu and Fedora/RHEL package names given). Both target Chrome and Edge.
Firefox keeps its own trust store and isn't a target for this project.

## Quick start

Each step is explained in detail further down.

```mermaid
flowchart TB
  s1["1. Build the PKI<br/>Windows: Git Bash · Linux: any shell"]
  s2["2. Map drm.local → 127.0.0.1<br/>Windows: hosts file · Linux: /etc/hosts"]
  s3["3. Trust the classical root<br/>Windows: cert store · Linux: browser NSS database"]
  s4["4. Import a user .p12 (password drm-dev)<br/>Windows: cert store · Linux: browser NSS database"]
  s5["5. Start the mTLS stack, seed the DB<br/>same on both"]
  s6["6. Open https://drm.local/api/whoami<br/>and pick an identity"]
  s1 --> s2 --> s3 --> s4 --> s5 --> s6
```

Step 1 is [Build it](#build-it) below. Steps 2 to 6 are in [Use the test certificates](/install/pki-clients):
[hosts entry](/install/pki-clients#1-hosts-entry),
[start the mTLS server and seed](/install/pki-clients#4-start-the-mtls-server-and-seed) and
[check it works](/install/pki-clients#5-check-it-works).

Steps 3 and 4 are [Trust the classical root](/install/pki-clients#2-trust-the-classical-root) and
[Install a client certificate](/install/pki-clients#3-install-a-client-certificate). If you rebuild the
PKI later, you must redo steps 3 to 5: see [Rebuild or remove the PKI](/maintain/rebuild-pki).

## Build it

**Windows (Git Bash):**

```sh
cd pki
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
  alpine/openssl:latest /pki/make-pki.sh
```

`MSYS_NO_PATHCONV=1` stops Git Bash from rewriting the container-side `/pki` path. From
PowerShell, use `${PWD}` instead of `$(pwd)` and drop the variable.

**Linux:**

```sh
cd pki
docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --user "$(id -u):$(id -g)" \
  --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
```

`--user` makes `out/` owned by you rather than root, so you can delete or edit it without
`sudo`. (Docker Desktop on Windows doesn't need it.)

This wipes and regenerates `pki/out/` (gitignored) every time, so every key, cert, and
fingerprint changes. There is no official `openssl:3.5` image on Docker Hub; `alpine/openssl` is
what actually ships a recent enough OpenSSL (ML-DSA/ML-KEM landed in 3.5).

## What you get

Everything lands in `out/`. Arrows mean "signs".

```mermaid
flowchart TB
  subgraph classical["out/classical/ : ECDSA P-384 hierarchy, for browsers"]
    croot["ca/root.crt<br/>self-signed root CA"]
    cint["intermediate/intermediate.crt<br/>+ intermediate.crl (mallory is on it, see below)"]
    cocsp["intermediate/{ocsp.key,.crt}<br/>OCSP responder identity"]
    csrv["server/server.crt<br/>drm.local TLS leaf<br/>SAN: drm.local, localhost, 127.0.0.1"]
    cusers["users/{alice,bob,carol,mallory}.{key,crt,p12}"]
    cbundle["ca-bundle.pem<br/>intermediate + root, for verifying client certs"]
    croot --> cint
    cint --> cocsp
    cint --> csrv
    cint --> cusers
  end

  subgraph pq["out/pq/ : ML-DSA hierarchy, for licenses and the test device key"]
    proot["ca/root.crt<br/>ML-DSA-87 self-signed root CA"]
    pint["intermediate/intermediate.crt<br/>ML-DSA-65 + intermediate.crl"]
    pocsp["intermediate/{ocsp.key,.crt}"]
    psrv["server/server.crt<br/>ML-DSA-65 service cert (rudrm-agent-svc.local)<br/>reserved for a future PQ-only listener"]
    plic["license/license-signing.crt<br/>ML-DSA-65: signs licenses<br/>(server/utils/license-token.ts)"]
    pdev["devices/device-01.{key,crt}<br/>test stand-in device key (dev/tests only; fleet devices have no certificate)"]
    pbundle["ca-bundle.pem"]
    proot --> pint
    pint --> pocsp
    pint --> psrv
    pint --> plic
    pint --> pdev
  end
```

The Nuxt HTTPS entry presents the **classical** server cert, not `pq/server/server.crt`:
browsers validate TLS leaf signatures classically, even over the hybrid-PQ key exchange.

### What uses which file

| File | Who uses it | Install it anywhere? |
|---|---|---|
| `classical/ca/root.crt` | Your browser, to trust the server's TLS cert | **Yes**, browser trust store (step 3) |
| `classical/users/*.p12` | Your browser, to present a client cert for mTLS | **Yes**, browser cert store, one per identity you want to use (step 4) |
| `classical/users/*.{crt,key}` | CLI clients (curl, Node scripts) - same identities in PEM form | No, pass them on the command line |
| `classical/server/server.{crt,key}` | `server/server.mjs` - the TLS leaf it presents | No |
| `classical/generations.json` | the server - which CAs may sign a person in, and where their certificate and CRL are | No |
| `{classical,pq}/ca-bundle.pem` | `server.mjs` - which CAs it accepts *client* certs from | No |
| `{classical,pq}/intermediate/intermediate.crl` | `server/middleware/mtls.ts` - revocation check, reread when the file changes (checked at most every 2 s) | No |
| `pq/license/license-signing.{key,crt}` | the server, to sign ML-DSA licenses | No |
| `pq/devices/device-01.{key,crt}` | stand-in for a `rudrm-agent` install (CLI/Node only - browsers can't present ML-DSA certs) | No |
| `*/intermediate/ocsp.{key,crt}` | the `ocsp-classical` / `ocsp-pq` services of `docker-compose.pki-local.yml` | No |

The PQ root never needs to go in any OS or browser store. Nothing in a browser validates ML-DSA
chains. The server trusts it directly via `pq/ca-bundle.pem`.

### Sample identities

| Identity | Role (plan.md §9) | Expected `/api/whoami` result |
|---|---|---|
| **alice** | creator | `200`, her user JSON |
| **bob** | recipient | `200`, his user JSON |
| **carol** | never granted anything - a *valid* cert with no rights, not an invalid one | `200`. She's only refused at `/api/license` etc., not at the mTLS layer |
| **mallory** | revoked - on `classical/intermediate/intermediate.crl`, and OCSP returns `revoked` | `401 client certificate revoked` |
| **device-01** | test stand-in device identity (PQ hierarchy; fleet devices enroll without a certificate) | `200` with `ownerType: "device"` (CLI only) |

PKCS#12 export password for the sample `users/*.p12` files is `drm-dev`.

### People added later: `user-pki.sh`

`user-pki.sh` (and `user-pki.ps1`, which runs it in the same container) issues and revokes
certificates for people added in the admin console, against the same classical intermediate:

```powershell
.\pki\user-pki.ps1 add dave@rudrm.test      # key, .crt and .p12 in out/classical/users/, password printed once
.\pki\user-pki.ps1 remove dave@rudrm.test   # revoke at the CA, reissue the CRL, delete key and .p12
.\pki\user-pki.ps1 list                      # every user certificate the CA has issued
```

The server holds no CA key; the admin enrolls the `.crt` in the console. The whole procedure is in
[people and devices guide](/configure/people). `make-pki.sh` wipes `out/`, and with it
every certificate issued this way.

### Devices

A device needs no certificate from this PKI. The device service on each PC makes its own keys in
the TPM and asks the server to enroll them; the administrator approves it, or a company machine
certificate admits it at once. See [Enroll a device](/configure/devices). `device-01` in `pq/devices/`
exists only so the development machine and the tests have a device key in a file.

## Next

[Use the test certificates](/install/pki-clients) in a browser or from the command line.
