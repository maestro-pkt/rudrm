# Certificates and the test PKI

Dev/test-only PKI for RUDRM (plan.md §9). Never use these roots, intermediates, or sample
identities outside local development - private keys live unencrypted under `out/` and the
hierarchy has no real-world trust anchoring. For what replaces each piece in a real deployment,
see [Production: what to keep, what to replace](#production-what-to-keep-what-to-replace).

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
  s6["6. Open https://drm.local:8443/api/whoami<br/>and pick an identity"]
  s1 --> s2 --> s3 --> s4 --> s5 --> s6
```

Sections: [Build it](#build-it) (1), [hosts entry](#1-hosts-entry) (2),
[Start the mTLS server and seed](#4-start-the-mtls-server-and-seed) (5),
[Check it works](#5-check-it-works) (6).

Steps 3-4 are covered in [Trust the classical root](#2-trust-the-classical-root) and
[Install a client certificate](#3-install-a-client-certificate). If you rebuild the PKI later,
you must redo steps 3-5. See [After rebuilding](#after-rebuilding-the-pki).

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

  subgraph pq["out/pq/ : ML-DSA hierarchy, for devices and licenses"]
    proot["ca/root.crt<br/>ML-DSA-87 self-signed root CA"]
    pint["intermediate/intermediate.crt<br/>ML-DSA-65 + intermediate.crl"]
    pocsp["intermediate/{ocsp.key,.crt}"]
    psrv["server/server.crt<br/>ML-DSA-65 service cert (rudrm-agent-svc.local)<br/>reserved for a future PQ-only listener"]
    plic["license/license-signing.crt<br/>ML-DSA-65: signs licenses<br/>(server/utils/license-token.ts)"]
    pdev["devices/device-01.{key,crt}<br/>one sample enrolled rudrm-agent device"]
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
| `{classical,pq}/ca-bundle.pem` | `server.mjs` - which CAs it accepts *client* certs from | No |
| `{classical,pq}/intermediate/intermediate.crl` | `server/middleware/mtls.ts` - revocation check, loaded once at boot | No |
| `pq/license/license-signing.{key,crt}` | the server, to sign ML-DSA licenses | No |
| `pq/devices/device-01.{key,crt}` | stand-in for a `rudrm-agent` install (CLI/Node only - browsers can't present ML-DSA certs) | No |
| `*/intermediate/ocsp.{key,crt}` | the `ocsp-classical` / `ocsp-pq` compose services | No |

The PQ root never needs to go in any OS or browser store. Nothing in a browser validates ML-DSA
chains. The server trusts it directly via `pq/ca-bundle.pem`.

### Sample identities

| Identity | Role (plan.md §9) | Expected `/api/whoami` result |
|---|---|---|
| **alice** | creator | `200`, her user JSON |
| **bob** | recipient | `200`, his user JSON |
| **carol** | never granted anything - a *valid* cert with no rights, not an invalid one | `200`. She's only refused at `/api/license` etc., not at the mTLS layer |
| **mallory** | revoked - on `classical/intermediate/intermediate.crl`, and OCSP returns `revoked` | `401 client certificate revoked` |
| **device-01** | enrolled `rudrm-agent` device (PQ hierarchy) | `200` with `ownerType: "device"` (CLI only) |

PKCS#12 export password for the sample `users/*.p12` files is `drm-dev`.

### People added later: `user-pki.sh`

`user-pki.sh` (and `user-pki.ps1`, which runs it in the same container) issues and revokes
certificates for people added in the admin console, against the same classical intermediate:

```powershell
.\pki\user-pki.ps1 add dave@rudrm.test      # key, .crt and .p12 in out/classical/users/, password printed once
.\pki\user-pki.ps1 remove dave@rudrm.test   # revoke at the CA, reissue the CRL, delete key and .p12
.\pki\user-pki.ps1 list                      # every user certificate the CA has issued
```

The server holds no CA key; the admin enrols the `.crt` in the console. The whole procedure is in
[people and devices guide](/configure/people). `make-pki.sh` wipes `out/`, and with it
every certificate issued this way.

### Devices added later: `device-pki.sh`

`device-pki.sh` (and `device-pki.ps1`) issues a device certificate against the PQ intermediate from
the ML-DSA-65 public key that `rudrm-agent enroll` made on the machine, so the private key never
travels:

```powershell
.\pki\device-pki.ps1 issue pc-042.example.com out\pc-042.spki.der   # the .crt in out/pq/devices/
```

The admin then enrols it with `POST /api/admin/devices`. The whole procedure is in
[people and devices guide](/configure/people#enrol-a-device-tier-e).

## Using the certs in Chrome / Edge

Where each OS keeps browser certificates:

- **Windows:** Chrome and Edge both use the **Windows certificate store**. Import with
  PowerShell (no extra tools).
- **Linux:** Chrome, Chromium, and Edge all use the per-user **NSS database** at
  `~/.pki/nssdb`. Import with `certutil` / `pk12util` from the NSS tools package. Copying the
  root into the *system* store (`update-ca-certificates`) does **not** reliably reach the
  browser. That's only for CLI tools (see [Command line](#using-the-certs-from-the-command-line)).

Run the commands below from the `pki/` directory.

### 1. Hosts entry

The server cert's SANs are `drm.local`, `localhost`, and `127.0.0.1`. To use the `drm.local`
name (which plan.md uses), map it to `127.0.0.1`. You can skip this step and use
`https://localhost:8443` instead.

**Windows** (elevated PowerShell):

```powershell
Add-Content -Path "$env:windir\System32\drivers\etc\hosts" -Value "127.0.0.1 drm.local"
```

**Linux:**

```sh
echo "127.0.0.1 drm.local" | sudo tee -a /etc/hosts
```

### 2. Trust the classical root

**Windows:**

```powershell
Import-Certificate -FilePath .\out\classical\ca\root.crt -CertStoreLocation Cert:\CurrentUser\Root
```

Windows shows a security warning asking you to confirm installing a root CA called "RUDRM
Classical Root CA". Click **Yes**. `CurrentUser\Root` avoids an admin prompt; use
`Cert:\LocalMachine\Root` (elevated) for machine-wide trust instead.

**Linux:**

```sh
# one-time: install the NSS tools
sudo apt install libnss3-tools        # Debian/Ubuntu
sudo dnf install nss-tools            # Fedora/RHEL

# create the DB if no Chromium-based browser has run yet (harmless if it already exists)
mkdir -p ~/.pki/nssdb && certutil -d sql:$HOME/.pki/nssdb -N --empty-password 2>/dev/null

certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n "RUDRM Classical Root CA" \
  -i out/classical/ca/root.crt
```

`-t "C,,"` means "trusted CA for TLS server certs" only, not for email or code signing.
**Snap/Flatpak browsers** use their own sandboxed NSS DB instead of `~/.pki/nssdb`:
- Snap Chromium: `~/snap/chromium/current/.pki/nssdb`
- Flatpak Chrome: `~/.var/app/com.google.Chrome/.pki/nssdb`
- Flatpak Edge: `~/.var/app/com.microsoft.Edge/.pki/nssdb`

Substitute the right path in every `-d sql:...` below.

Without this step, the browser shows `NET::ERR_CERT_AUTHORITY_INVALID`.

**Both OSes:** fully restart the browser after changing trusted roots. Chrome/Edge can keep
running in the background after the last window closes. On Windows quit from the tray icon or
Task Manager; on Linux check `pgrep -a chrome` / `pgrep -a msedge`.

### 3. Install a client certificate

**Windows:**

```powershell
Import-PfxCertificate -FilePath .\out\classical\users\alice.p12 `
  -CertStoreLocation Cert:\CurrentUser\My `
  -Password (ConvertTo-SecureString -String "drm-dev" -AsPlainText -Force)
```

**Linux:**

```sh
pk12util -d sql:$HOME/.pki/nssdb -i out/classical/users/alice.p12 -W drm-dev
```

Repeat for each identity you want available (`bob`, `carol`, `mallory`). It's fine to have
several installed at once. The browser asks which one to use. (The `.p12` also carries the
intermediate and root, which get imported as untrusted chain certs. That's expected.)

To check what's installed:

```powershell
# Windows
Get-ChildItem Cert:\CurrentUser\My | Where-Object Subject -like "*O=RUDRM Test*" |
  Format-Table Subject, Thumbprint, NotAfter
```

```sh
# Linux - client certs show trust "u,u,u", the root "C,,"
certutil -d sql:$HOME/.pki/nssdb -L
```

### 4. Start the mTLS server and seed

Same on both OSes. Only the built server on `:8443` asks for client certs. `npm run dev` / the
`nuxt` service on `:3000` is plain HTTP and never shows a cert prompt.

```sh
cd deploy
docker compose --profile pki up -d --build nuxt-mtls ocsp-classical ocsp-pq
docker compose exec nuxt-mtls npm run db:seed
```

Seeding maps each cert's SHA-256 fingerprint to a user/device row. Without it, every request is
`401 client certificate not enrolled`. (Running `npm run build && npm run start` and
`npm run db:seed` from `server/` on the host also works. That needs Node ≥ 24.7 and
`DATABASE_URL` pointing at `localhost:5432`, and Postgres's port published, which it isn't by
default: add `-f docker-compose.debug.yml` to the compose command. See the root `CLAUDE.md`.)

### 5. Check it works

Open <https://drm.local:8443/api/whoami>. The browser shows a "Select a certificate" dialog
listing the installed RUDRM identities. Pick one, and the response should match the table
under [Sample identities](#sample-identities).

To confirm the hybrid post-quantum key exchange, open DevTools → **Security** (Edge: **Privacy
and security** → Security panel). The connection should list key exchange
`X25519MLKEM768`.

### Switching identities

Chrome/Edge remember your client-cert choice for a host until the browser fully exits.
To pick a different identity:

- Open a new **Incognito / InPrivate** window. It has its own session and prompts again, or
- fully quit the browser (including background processes, as above) and reopen it.

Deleting the cert from the store isn't needed just to switch, only to stop it from appearing
in the picker.

## Using the certs from the command line

Use the PEM `.crt`/`.key` pairs directly. Nothing needs to be installed. Commands are run from
`pki/` (curl, s_client) or the repo root (Node).

**curl** needs an OpenSSL-backed build to use PEM cert/key files:
- **Linux:** the distro curl.
- **Windows:** WSL's curl. Windows' own `C:\Windows\System32\curl.exe` and, at least in recent
  Git for Windows releases, Git Bash's curl use **Schannel**, which won't take a PEM key. Check
  with `curl -V`: you need `OpenSSL` in the first line, not `Schannel`.

The Node helper `tests/manual/drm-client.mjs` (see [manual test plan](/verify/test-plan)) works the same on both
OSes and is the easier option on Windows.

```sh
curl --cacert out/classical/ca-bundle.pem \
  --cert out/classical/users/alice.crt --key out/classical/users/alice.key \
  https://localhost:8443/api/whoami
```

A curl built against OpenSSL < 3.5 still connects. The server accepts plain `X25519` as a
fallback group (`ecdhCurve: "X25519MLKEM768:X25519"`), so that connection is **not**
post-quantum. Check your curl's OpenSSL version with `curl -V`.

If you'd rather not pass `--cacert` every time, add the root to the **system** store. CLI
tools use this store; the browsers mostly don't:
- **Linux Debian/Ubuntu:**
  `sudo cp out/classical/ca/root.crt /usr/local/share/ca-certificates/rudrm-classical-root.crt && sudo update-ca-certificates`
- **Linux Fedora/RHEL:**
  `sudo cp out/classical/ca/root.crt /etc/pki/ca-trust/source/anchors/rudrm-classical-root.crt && sudo update-ca-trust`
- **Windows:** step 2 already covers it (Schannel-based tools read the Windows store).

**Node** (≥ 24.7, which gets the hybrid group and can also present the ML-DSA device cert):

```js
// whoami.mjs - run from the repo root: node whoami.mjs [alice|bob|carol|mallory|device-01]
import { request } from "node:https";
import { readFileSync } from "node:fs";

const who = process.argv[2] ?? "alice";
const base = who.startsWith("device")
  ? `pki/out/pq/devices/${who}`
  : `pki/out/classical/users/${who}`;

request(
  {
    host: "localhost",
    port: 8443,
    path: "/api/whoami",
    ca: readFileSync("pki/out/classical/ca-bundle.pem"), // verifies the *server* cert
    cert: readFileSync(`${base}.crt`),
    key: readFileSync(`${base}.key`),
    ecdhCurve: "X25519MLKEM768",
  },
  (res) => {
    console.log(res.statusCode, res.socket.getEphemeralKeyInfo?.());
    res.pipe(process.stdout);
  },
).end();
```

**openssl s_client** (a handshake-level check that doesn't need OpenSSL 3.5 on the host). The
container reaches the host's `:8443` differently per OS:

```sh
# Windows (Git Bash) - Docker Desktop provides host.docker.internal
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd)/out:/pki:ro" alpine/openssl:latest \
  s_client -connect host.docker.internal:8443 -groups X25519MLKEM768 \
  -CAfile /pki/classical/ca-bundle.pem \
  -cert /pki/classical/users/alice.crt -key /pki/classical/users/alice.key \
  -brief </dev/null

# Linux - share the host's network namespace instead
docker run --rm --network host -v "$(pwd)/out:/pki:ro" alpine/openssl:latest \
  s_client -connect localhost:8443 -groups X25519MLKEM768 \
  -CAfile /pki/classical/ca-bundle.pem \
  -cert /pki/classical/users/alice.crt -key /pki/classical/users/alice.key \
  -brief </dev/null
```

Look for `X25519MLKEM768` as the negotiated group and `Verification: OK`.
