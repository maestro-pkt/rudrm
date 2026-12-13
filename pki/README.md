# Test PKI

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
[`docs/user-management.md`](../docs/user-management.md). `make-pki.sh` wipes `out/`, and with it
every certificate issued this way.

### Devices added later: `device-pki.sh`

`device-pki.sh` (and `device-pki.ps1`) issues a device certificate against the PQ intermediate from
the ML-DSA-65 public key that `rudrm-agent enroll` made on the machine, so the private key never
travels:

```powershell
.\pki\device-pki.ps1 issue pc-042.example.com out\pc-042.spki.der   # the .crt in out/pq/devices/
```

The admin then enrols it with `POST /api/admin/devices`. The whole procedure is in
[`docs/user-management.md`](../docs/user-management.md#enrol-a-device-tier-e).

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

The Node helper `tests/manual/drm-client.mjs` (see `docs/test-plan.md`) works the same on both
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

## After rebuilding the PKI

`make-pki.sh` creates entirely new CAs, so everything that pinned the old ones goes stale:

1. **Remove the old certs** from the browser store. They have identical names, so the old and
   new ones are easy to confuse:

   ```powershell
   # Windows
   foreach ($store in "Root", "CA", "My") {
     Get-ChildItem "Cert:\CurrentUser\$store" |
       Where-Object Subject -like "*O=RUDRM Test*" |
       Remove-Item
   }
   ```

   (Add the same loop over `Cert:\LocalMachine\...` from an elevated shell if you trusted the
   root machine-wide.)

   ```sh
   # Linux - delete every RUDRM cert by nickname (the root, chain certs, and user certs)
   nss="sql:$HOME/.pki/nssdb"
   certutil -d "$nss" -L |
     awk '/RUDRM|rudrm\.test/ { sub(/[[:space:]]+[[:alpha:]]*,[[:alpha:]]*,[[:alpha:]]*[[:space:]]*$/, ""); print }' |
     while IFS= read -r nick; do certutil -d "$nss" -D -n "$nick"; done
   ```

   This leaves the old private keys behind in NSS. They're harmless without their certs, and
   `certutil -d "$nss" -K` lists them if you want to remove them with `certutil -F -k <id>`.
   If you added the root to the Linux *system* store, remove that file from
   `/usr/local/share/ca-certificates/` (or `/etc/pki/ca-trust/source/anchors/`) and re-run
   `update-ca-certificates --fresh` / `update-ca-trust`.
2. **Re-import** the root and the `.p12` files (steps 2-3 above), then fully restart the browser.
3. **Re-seed** (`docker compose exec nuxt-mtls npm run db:seed`). Fingerprints changed.
4. **Restart the server and OCSP responders**:
   `docker compose --profile pki restart nuxt-mtls ocsp-classical ocsp-pq`. The CRLs and the
   license-signing key are only read at boot.

## Removing everything

Run the removal commands from step 1 above, and delete the `drm.local` line from the hosts
file (`C:\Windows\System32\drivers\etc\hosts` or `/etc/hosts`). `pki/out/` can simply be
deleted. On Linux, if it was built without `--user`, it's root-owned: `sudo rm -rf pki/out`.

## Production: what to keep, what to replace

**Nothing under `out/` goes to production.** `make-pki.sh` itself doesn't either. It keeps
every CA key unencrypted on disk, root and intermediate are online at the same time, and each
run wipes the hierarchy. What carries over is the *shape*: two hierarchies (classical for
browsers, PQ for agents/devices/licenses), a server leaf that's always classical, client certs
mapped to users by fingerprint, and CRL + OCSP per issuer.

**Platform note:** Tier E (`rudrm-agent`, capture blocking, attestation) is Windows-only per
plan.md, so Linux endpoints can only ever be **Tier D** users. Linux needs browser client
certs and trust distribution, but never device certs.

### Summary

| Piece | Dev (this folder) | Production |
|---|---|---|
| Server TLS cert (`:8443` leaf) | `classical/server/server.crt` | **Replace**: public CA (internet-facing) or enterprise CA (internal-only) |
| Trust for the server cert | Manual import (Windows store / NSS) | **Replace**: nothing for a public CA; for an enterprise CA, managed distribution (below) |
| Browser client certs (users) | `classical/users/*.p12`, manual import | **Replace**: existing enterprise PKI with auto-enrollment |
| Classical root/intermediate | Self-run, keys on disk | **Replace**: the enterprise CA *is* the classical hierarchy |
| PQ root/intermediate (ML-DSA) | Self-run, keys on disk | **Keep your own, run properly**: offline root, HSM-backed issuing CA |
| License-signing key | `pq/license/license-signing.key` on disk | **Keep, move into an HSM/KMS** |
| Device certs (`rudrm-agent`, Windows only) | `pq/devices/device-01` | **Keep your own hierarchy**, issued by an enrollment flow, TPM-bound keys |
| CRL / OCSP | Generated files + `openssl ocsp` containers | **Replace**: served by the CA products themselves at real URLs |
| `drm.local` hosts entry | Hosts file | **Replace**: real DNS |

### Server TLS certificate → public or enterprise CA

- **Internet-facing:** any public CA (Let's Encrypt/ACME, DigiCert, Sectigo...). Browsers on
  every OS already trust it, so there's nothing to distribute. Use an ECDSA P-384 (or P-256)
  key to match the current design. The hybrid `X25519MLKEM768` key exchange works with any
  server cert.
- **Internal-only:** a server-auth template on the enterprise CA (e.g. AD CS "Web Server"),
  with the enterprise root already distributed to clients (below).
- Either way it stays **classical**. No browser validates an ML-DSA server cert, and no public
  CA issues one.
- Code impact: only file paths. `server.mjs` reads the cert/key from `PKI_OUT`; point it at the
  real files, or change it to read from wherever your secret store mounts them.

### Distributing an enterprise root

**Windows:** GPO (Computer Configuration → Public Key Policies → Trusted Root Certification
Authorities), or an Intune "Trusted certificate" profile. Chrome and Edge pick it up from the
Windows store automatically.

**Linux:** push the root through configuration management (Ansible/Puppet/Salt, or
FreeIPA/IdM clients, which install their CA automatically):

- Put it in the **system store** (`/usr/local/share/ca-certificates/` +
  `update-ca-certificates`, or `/etc/pki/ca-trust/source/anchors/` + `update-ca-trust`).
- **Also** get it to the browser. Chrome/Edge on Linux read user NSS DBs, not the system
  bundle. Either:
  - run `certutil -A` into each user's `~/.pki/nssdb` at login, or
  - make the system NSS DB trust it via `p11-kit` trust (default on Fedora/RHEL, where
    `update-ca-trust` already feeds NSS). On Debian/Ubuntu you can install `p11-kit-modules`
    and point NSS at `p11-kit-trust.so`.

  Test on your target distro. This is the most common Linux rollout gap.

### Browser client certificates → existing enterprise PKI

You don't need a public CA here: the *server* decides which CAs it trusts for client certs, so
browser trust doesn't matter. Public CAs are also dropping the TLS Client Auth EKU (extended
key usage), so they're no longer an option for client certs anyway. Use what the organization
already runs:

**Windows endpoints:**
- **AD CS** (Active Directory Certificate Services) with a user template (ECDSA P-384,
  Client Authentication EKU) and GPO **auto-enrollment**. Certs appear in users' Personal
  stores with no `.p12` handling.
- **Microsoft Cloud PKI / Intune** PKCS or SCEP certificate profiles, for Entra-joined /
  Intune-managed devices. This fits Tier E ("managed Windows machine").
- **Smart cards / PIV / Windows Hello for Business** certs, if the organization already
  issues them.

**Linux endpoints:**
- **FreeIPA / Red Hat IdM**: its CA (Dogtag) issues user certs, and `ipa-getcert` /
  **certmonger** handle renewal.
- **AD CS from Linux**: certmonger with the `cepces` plugin, which talks to AD CS's
  enrollment web services. Samba's `samba-gpupdate` can apply the auto-enrollment policy.
- **SCEP/EST/ACME-capable private CAs** (EJBCA, step-ca, Venafi, DigiCert/Sectigo private PKI)
  with their Linux agent or certmonger.
- **Smart cards / PIV** via OpenSC. Register it as a PKCS#11 module in NSS
  (`modutil -dbdir sql:$HOME/.pki/nssdb -add OpenSC -libfile opensc-pkcs11.so`) so
  Chrome/Edge can see the card.

These tools write PEM files to disk, but Chrome/Edge on Linux only present client certs from
NSS or a PKCS#11 token. Make sure the enrollment flow also lands the cert in the user's NSS DB
(certmonger can target an NSS DB directly with `-d sql:...`). Otherwise the cert exists but the
browser never offers it.

**Code that has to change** when you switch (it's written for the test PKI):

- `server/server/middleware/mtls.ts` → `hierarchyFor()` matches the **issuer CN** against the
  hard-coded test names (`"RUDRM Classical Intermediate CA"`, ...). Replace this with
  configuration: a list of trusted issuers, ideally matched by issuer key ID or cert
  fingerprint rather than CN. A mixed fleet may have several issuers (AD CS for Windows,
  IdM for Linux), and all of them need to be listed.
- `server.mjs` → `ca:` must hold the enterprise issuing CA chain(s) instead of
  `classical/ca-bundle.pem`.
- **Enrollment**: `server/server/db/seed.ts` only knows the four sample users. Production
  needs a real way to register a cert fingerprint against a user. Either:
  - map automatically, by trusting the enterprise CA and looking up the user from the cert's
    UPN / email SAN on first use, or
  - add an explicit enrollment step.

  Auto-enrolled certs (AD CS, Intune, certmonger) renew on their own schedule and every
  renewal changes the fingerprint, so pure fingerprint pinning without a remapping path will
  lock users out at renewal time.
- **Revocation**: `crl.ts` reads CRL files from disk once at boot. Production needs
  periodic CRL fetches from the CA's CDP (CRL distribution point) URLs and/or live OCSP
  queries. Live OCSP is already open milestone-1 work (root `CLAUDE.md`).

### PQ hierarchy → keep your own, but run it properly

No enterprise or public CA offering can replace this today. AD CS, Intune Cloud PKI, and
FreeIPA don't issue ML-DSA certs. It only needs to be trusted by your own components (server,
`rudrm-agent`, license verifiers), so a private hierarchy is the right design, not a dev
shortcut. Harden it:

- **Root**: generated and kept **offline** (air-gapped machine or HSM partition). Used only to
  sign intermediates and the root CRL.
- **Issuing intermediate**: a CA product or HSM with ML-DSA support. Check the vendor's
  current docs; support is new and uneven. Options include EJBCA/Keyfactor, recent Thales
  Luna, Entrust nShield, and Utimaco firmware, or a cloud KMS with ML-DSA signing. Don't run
  production issuance with `openssl ca` and an on-disk key.
- **License-signing key**: the server signs every license with it, so it's the highest-value
  key in the system. Move it into the same HSM/KMS and sign through its API. Swap the loader
  in `license-token.ts` for the KMS call, like `kms.ts`'s `wrapKey`/`unwrapKey` boundary for
  content keys. (Plan.md §2's file-backed dev KEK has the same production requirement.)
- **Device certs** (Windows `rudrm-agent` only): issued per install through an enrollment API.
  The private key should be generated in or sealed to the **TPM** and never exported
  (plan.md §6). Bind issuance to device attestation, not just "someone asked".
- **Revocation**: real CRL distribution points and an OCSP responder for the PQ issuer,
  matching the classical side.

### Operational basics either way

- Validity periods: the dev script uses 825 days for leaves. Use whatever the enterprise
  policy says for user certs. Keep server certs short (public CAs are heading to ≤ 47 days,
  so automate renewal).
- The CRL/OCSP URLs baked into certs (`http://drm.local/...` here) must be real and reachable
  by everything that validates the cert.
- Distribute trust anchors only through managed channels (GPO/Intune on Windows,
  configuration management or IdM on Linux), never by asking users to import a root.
- Separate roles: the people who can issue certs shouldn't also be the people who can edit
  `certs`/`users` rows, or one insider can mint a working identity on their own.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `NET::ERR_CERT_AUTHORITY_INVALID` | Root not imported, imported from an older PKI build, or browser not fully restarted since importing. **Linux:** imported into the system store or the wrong NSS DB (Snap/Flatpak) instead of the browser's NSS DB |
| `NET::ERR_CERT_COMMON_NAME_INVALID` | Using a hostname other than `drm.local` / `localhost` / `127.0.0.1` |
| No certificate prompt at all | You're on `:3000` (plain HTTP, no mTLS), no `.p12` imported (into the right store/DB), or the browser is reusing an earlier choice (see [Switching identities](#switching-identities)) |
| `pk12util: PKCS12 decode ... failed` (Linux) | Wrong password (it's `drm-dev`), or a very old NSS that can't read OpenSSL 3's AES/PBKDF2 PKCS#12. Update `libnss3-tools` / `nss-tools` |
| `401 client certificate required` | No cert was sent: the prompt was cancelled, or the CLI command has no `--cert` |
| `401 client certificate not trusted: ...` | Cert is from an older PKI build than the one the server loaded |
| `401 client certificate not enrolled` | DB not seeded since the last PKI rebuild |
| `401 client certificate revoked` | Expected for mallory. For anyone else, the server is running with a stale CRL: restart it |
| Connection works but DevTools shows `X25519`, not `X25519MLKEM768` | Old browser version, or a client-side OpenSSL < 3.5 |
| `s_client` can't connect from Docker (Linux) | `host.docker.internal` doesn't exist by default on Linux. Use `--network host` + `localhost` as shown above |
| Permission denied deleting/rebuilding `out/` (Linux) | It was built as root (no `--user`). `sudo rm -rf pki/out`, then rebuild with `--user` |

## OCSP / CRL

Each hierarchy's intermediate has its own OCSP responder identity and CRL. They're separate
because they're separate issuers; one OCSP process can't answer for both.
`deploy/docker-compose.yml` has `ocsp-classical` (`:8888`) and `ocsp-pq` (`:8889`) under the `pki`
compose profile. Their ports aren't published to the host by default; for the host-side check
below, add `-f docker-compose.yml -f docker-compose.debug.yml`, which publishes them on
127.0.0.1:

```sh
docker compose --profile pki up -d ocsp-classical ocsp-pq
```

Manual check without compose. It needs `openssl` on the host; any version works for OCSP on the
classical hierarchy. On Windows, use Git Bash's `openssl`:

```sh
openssl ocsp -CAfile out/classical/intermediate/intermediate.crt \
  -issuer out/classical/intermediate/intermediate.crt \
  -cert out/classical/users/mallory.crt -url http://127.0.0.1:8888 -noverify
# -> out/classical/users/mallory.crt: revoked
```

Note: the server itself does not query OCSP per request yet. `mtls.ts` only checks the CRL file
loaded at boot (see the root `CLAUDE.md`, "mTLS enforcement").
