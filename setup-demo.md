# Set up the public demo (one-week certificates)

The demo lets anyone try RUDRM without an administrator:

1. A visitor opens the PKI's portal, enters a name and gets a certificate for a made-up address such
   as `ada-1f2e3d4c@demo.example.com`, valid for one week.
2. The visitor imports it and opens RUDRM, which adds them as a person at their first sign-in.

It needs two repositories: the [RUDRM PKI](https://git.thegoobs.com/pest/pki) in **demo mode**
(`PKI_PORTAL_DEMO_DOMAIN`), and RUDRM with **demo enrollment** (`DEMO_ENROLL_DOMAIN`).

> **Warning.** Anyone who can reach the portal can get a certificate, and can then **store files on
> your server** (up to 200 new people a day). Use a throwaway PKI and a server with nothing of value on
> it. Never reuse its root, keys or data for anything real. Neither project has had an independent
> security review.

## What you need

- A Linux host with Docker Engine and Compose v2.20 or later.
- Git, `openssl` and PowerShell 7.3 or later (`pwsh`, which runs `setup.ps1`).
- Two DNS names that visitors can reach. This guide uses `pki.example.com` and `drm.example.com`.
  Replace them with yours, and `demo.example.com` with the domain for the made-up addresses (it needs
  no DNS records or mail).
- TLS certificates from a **public CA** (such as Let's Encrypt) for both names, so visitors see no
  browser warning and need not install your demo root.
- Open ports: 80 (CA certificates and CRLs), 443 (RUDRM) and 8443 (portal).

The visitor's browser must connect to the portal and to RUDRM **directly**. A proxy or tunnel that
ends TLS removes the client certificate. TCP (TLS passthrough) forwarding is fine.

## 1. Check out both repositories

```sh
mkdir -p ~/rudrm-demo && cd ~/rudrm-demo
git clone https://git.thegoobs.com/pest/pki.git pki
git clone https://github.com/maestro-pkt/rudrm.git rudrm
```

## 2. Get the public certificates

These two certificates and their keys don't come from the RUDRM PKI. You get them from a public CA.
This step uses [Let's Encrypt](https://letsencrypt.org) with [lego](https://go-acme.github.io/lego/),
which makes the private keys on your server and writes each certificate with its chain.

It proves you own the names with a **DNS challenge**, so it needs no open port. (An HTTP challenge
needs port 80, which the demo PKI uses.) The example is for a domain whose DNS is at Cloudflare: make an
API token that can edit DNS for your zone. For another provider, change `LEGO_DNS` and the token
variable as [lego's provider list](https://go-acme.github.io/lego/dns/) shows.

Save the token and then this script in `~/rudrm-demo`:

```sh
cd ~/rudrm-demo
(umask 077 && echo 'CF_DNS_API_TOKEN=your-token' > lego.env)
cat > get-certs.sh <<'EOF'
#!/bin/sh
# Gets the demo's two public certificates, or renews them when due, and puts them in place.
set -eu
cd "$(dirname "$0")"
umask 077
mkdir -p lego portal-tls drm-tls

# lego <host name>
lego() {
  docker run --rm --user "$(id -u):$(id -g)" --env-file lego.env -v "$PWD/lego:/lego-data" \
    -e LEGO_PATH=/lego-data -e LEGO_DNS=cloudflare -e LEGO_DOMAINS="$1" \
    -e LEGO_EMAIL=you@your-domain.com -e LEGO_ACCEPT_TOS=true goacme/lego:v5 run
}
# put <from> <to>: replace only when changed, in one rename
put() {
  cmp -s "$1" "$2" || { cp "$1" "$2.new" && mv "$2.new" "$2"; }
}

lego pki.example.com
lego drm.example.com
for part in crt key; do
  put "lego/certificates/pki.example.com.$part" "portal-tls/pki.example.com.$part"
  put "lego/certificates/drm.example.com.$part" "drm-tls/server.$part"
done
EOF
chmod +x get-certs.sh
./get-certs.sh
```

You now have:

```
~/rudrm-demo/portal-tls/pki.example.com.crt    # for the portal, named after the host in PKI_PORTAL_URL
~/rudrm-demo/portal-tls/pki.example.com.key
~/rudrm-demo/drm-tls/server.crt                # for RUDRM
~/rudrm-demo/drm-tls/server.key
```

Let's Encrypt certificates expire after a few months at most, so renew them from cron (`crontab -e`).
The portal and RUDRM pick up new files by themselves.

```
30 2 * * *  /home/<you>/rudrm-demo/get-certs.sh
```

If you already have certificates for these names from another public CA, skip the script and copy
them to the four paths above. The `.crt` files need the full chain, and the keys no passphrase.

## 3. Configure the PKI

```sh
cd ~/rudrm-demo/pki
cat > .env <<EOF
COMPOSE_PROJECT_NAME=rudrm-pki-demo
COMPOSE_FILE=compose.yml:compose.demo.yml
COMPOSE_PROFILES=portal
PKI_TOOLS_IMAGE=rudrm-pki/tools:demo
PKI_UID=$(id -u)
PKI_GID=$(id -g)
PKI_PUBLIC_URL=http://pki.example.com
PKI_PUBLIC_PORT=80
PKI_PORTAL_URL=https://pki.example.com:8443
PKI_PORTAL_PORT=8443
PKI_PORTAL_TLS_DIR=$HOME/rudrm-demo/portal-tls
PKI_USERS_CERT_DURATION=168h
PKI_PORTAL_DEMO_DOMAIN=demo.example.com
EOF
docker compose build
scripts/pki.sh init-host
```

`PKI_USERS_CERT_DURATION=168h` is what makes certificates last a week. `init-host` prints a transfer
public key (`age1...`); you need it in the next step.

`PKI_PUBLIC_URL` is written into every certificate, so choose it before the ceremony.

## 4. Make the CAs

This is a shortened [root ceremony](https://pki-docs.rudrm.org/runbooks/ceremony.html), acceptable
only because the demo is throwaway: it runs on the server itself, with both "drives" as folders.

```sh
mkdir -m 700 ceremony ceremony/copy-a ceremony/copy-b ceremony/root-out ceremony/bundles
echo '/ceremony/' >> .git/info/exclude

scripts/pki.sh ceremony root --name "RUDRM Demo Root CA (not for real use)" \
  --copy-a ceremony/copy-a --copy-b ceremony/copy-b --out ceremony/root-out
scripts/pki.sh ceremony issue --copy ceremony/copy-a --id users-g1-p384 --role users \
  --recipient age1... --out ceremony/bundles
scripts/pki.sh ceremony issue --copy ceremony/copy-a --id services-g1-p384 --role services \
  --dns demo.example.com,drm.example.com,rudrm.internal,logs.localhost \
  --recipient age1... --out ceremony/bundles
```

The list after `--dns` can't be changed without a new ceremony. Import both bundles, giving the
root's fingerprint:

```sh
fp=$(openssl x509 -in ceremony/root-out/root.crt -noout -fingerprint -sha256 | cut -d= -f2)
scripts/pki.sh import ceremony/bundles/users-g1-p384.bundle.age --root-sha256 "$fp"
scripts/pki.sh import ceremony/bundles/services-g1-p384.bundle.age --root-sha256 "$fp"
```

## 5. Start the PKI

```sh
docker compose up -d --wait postgres users-ca services-ca
scripts/pki.sh portal init
docker compose up -d --wait
scripts/pki.sh portal admin add you@your-domain.com
```

Check that `https://pki.example.com:8443` shows the portal's start page.

## 6. Set up RUDRM

```sh
cd ~/rudrm-demo/rudrm
pwsh ./setup.ps1 -SkipCheckout
```

| Question                                                  | Answer                                   |
| --------------------------------------------------------- | ---------------------------------------- |
| Where do certificates come from?                          | **A running RUDRM PKI on this computer** |
| Organization name                                         | such as `RUDRM Demo`                     |
| Folder of the PKI                                         | `/home/<you>/rudrm-demo/pki`             |
| Name people will open this server by                      | `drm.example.com`                        |
| Let those people in without an administrator?             | **y** (this turns on demo enrollment)    |
| Administrator email                                       | your address                             |
| Key storage                                               | **OpenBao**                              |
| Should other computers be able to reach this server?      | **y**                                    |
| HTTPS port                                                | `443`                                    |
| Data and keys folders                                     | the defaults                             |
| OpenSearch, Prometheus                                    | **n** unless you want them               |
| Which PCs may use Tier E? / Refuse PCs without a TPM key? | the recommended answers                  |

Setup asks you to make your administrator certificate with a link it prints. Open it, save the
`.p12` **and the password shown with it**, import it into your browser, then press Enter.

## 7. Give visitors the public certificate

Setup issued the server certificate from the demo PKI. Point RUDRM at the public one instead. In
`deploy/.env`, set:

```
SERVER_TLS_DIR=/home/<you>/rudrm-demo/drm-tls
```

```sh
cd deploy && docker compose up -d
```

Leave `PROXY_TLS_DIR` as it is.

## 8. Keep it running

The certificate for the admin tools comes from the demo PKI and lasts 90 days. Renew it weekly from
cron (`crontab -e`):

```
0 3 * * 1  SERVER_TLS_DIR=/home/<you>/rudrm-demo/rudrm/deploy/tls /home/<you>/rudrm-demo/rudrm/deploy/renew-certs.sh
```

Most RUDRM services have no restart policy. To start it at boot, create
`/etc/systemd/system/rudrm-demo.service`:

```ini
[Unit]
Description=RUDRM demo
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
User=<you>
WorkingDirectory=/home/<you>/rudrm-demo/rudrm/deploy
ExecStart=/usr/bin/docker compose up -d
TimeoutStartSec=30min

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload && sudo systemctl enable rudrm-demo
```

## Try it as a visitor

1. Open `https://pki.example.com:8443`, enter a name, and save the `.p12` and its password.
2. Import the `.p12` into your browser or operating system
   ([Use a certificate](site/install/pki-clients.md)).
3. Restart the browser, open `https://drm.example.com` and choose the certificate.

The certificate stops working after a week. To keep the same account, make a new certificate on the
portal's `/me` page **before the old one expires**, sign in to RUDRM with the old one, and add the new
`.crt` under **My certificate**. A new certificate from the start page is a new person.

Administrators' certificates also last a week. Renew yours the same way.

## Look after it

- **Stop new sign-ups:** empty `DEMO_ENROLL_DOMAIN` in `deploy/.env`, then run `docker compose up -d`.
  People already added can still sign in.
- **Watch** the content and disk space, and `scripts/pki.sh status` in the PKI folder. An expired
  revocation list locks everyone out.
- **Start over:** run `docker compose --profile '*' down` in `rudrm/deploy` and in `pki`, move both
  folders aside, and repeat from step 1. Every certificate from the old PKI stops working.
