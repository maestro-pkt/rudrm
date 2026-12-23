# Use the test certificates

You built the test PKI in [Certificates and the test PKI](/install/pki). This page puts its
certificates to use: first in Chrome or Edge (the normal way to sign in), then from the command
line (for scripts and checks). Run the commands from the `pki/` directory unless a step says
otherwise.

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
`https://localhost` instead.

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

Same on both OSes. Everything goes through the front door on port 443, which passes the TLS
connection to the server untouched, so the server still asks for the client certificate. The
`nuxt` dev service (plain HTTP, no cert prompt) is not published unless you add the debug file.

On Windows (PowerShell; use `cp local.env .env` in `sh` on Linux):

```powershell
cd deploy
Copy-Item local.env .env     # PKI_DIR=../pki/out plus the optional OCSP add-on file
docker compose up -d --build nuxt-mtls ocsp-classical ocsp-pq
docker compose exec nuxt-mtls npm run db:migrate
docker compose exec nuxt-mtls npm run db:seed
```

Seeding maps each cert's SHA-256 fingerprint to a user/device row. Without it, every request is
`401 client certificate not enrolled`. (Running `npm run build && npm run start` and
`npm run db:seed` from `server/` on the host also works. That needs Node ≥ 24.7 and
`DATABASE_URL` pointing at `localhost:5432`, and Postgres's port published, which it isn't by
default: add `-f docker-compose.debug.yml` to the compose command. See the root `CLAUDE.md`.)

### 5. Check it works

Open <https://drm.local/api/whoami> (add `:<PROXY_HOST_PORT>` if you changed the port). The browser shows a "Select a certificate" dialog
listing the installed RUDRM identities. Pick one, and the response should match the table
under [Sample identities](/install/pki#sample-identities).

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
  https://localhost/api/whoami
```

(All through the front door on 443; `localhost:8443` is not published by the default stack —
see [Single front door](/install/front-door).) A curl built against OpenSSL < 3.5 **cannot
connect at all**: the server accepts only the hybrid `X25519MLKEM768` key exchange (plain
X25519 is re-allowed only with `TLS_ALLOW_CLASSICAL_KEX=1`), so there is no downgrade path.
Check your curl's OpenSSL version with `curl -V`.

If you'd rather not pass `--cacert` every time, add the root to the **system** store. CLI
tools use this store; the browsers mostly don't:
- **Linux Debian/Ubuntu:**
  `sudo cp out/classical/ca/root.crt /usr/local/share/ca-certificates/rudrm-classical-root.crt && sudo update-ca-certificates`
- **Linux Fedora/RHEL:**
  `sudo cp out/classical/ca/root.crt /etc/pki/ca-trust/source/anchors/rudrm-classical-root.crt && sudo update-ca-trust`
- **Windows:** step 2 already covers it (Schannel-based tools read the Windows store).

**Node** (≥ 24.7, which gets the hybrid group and can also present the ML-DSA test device cert):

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
    port: 443, // the front door; 8443 is published only with docker-compose.debug.yml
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
container reaches the host's front door (`:443`, TCP passthrough) differently per OS:

```sh
# Windows (Git Bash) - Docker Desktop provides host.docker.internal
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd)/out:/pki:ro" alpine/openssl:latest \
  s_client -connect host.docker.internal:443 -groups X25519MLKEM768 \
  -CAfile /pki/classical/ca-bundle.pem \
  -cert /pki/classical/users/alice.crt -key /pki/classical/users/alice.key \
  -brief </dev/null

# Linux - share the host's network namespace instead
docker run --rm --network host -v "$(pwd)/out:/pki:ro" alpine/openssl:latest \
  s_client -connect localhost:443 -groups X25519MLKEM768 \
  -CAfile /pki/classical/ca-bundle.pem \
  -cert /pki/classical/users/alice.crt -key /pki/classical/users/alice.key \
  -brief </dev/null
```

Look for `X25519MLKEM768` as the negotiated group and `Verification: OK`.
