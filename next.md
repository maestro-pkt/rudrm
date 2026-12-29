# Next steps: PKI and RUDRM

Written 2026-12-24, together with the sessions working on the PKI and on RUDRM's `pki-phase-3` branch.

- **[Part 1](#part-1-get-the-pki-and-rudrm-live)** finishes the public demo on this server: `pki.rudrm.org` and `example.rudrm.org`, working together.
- **[Part 2](#part-2-start-from-scratch-for-real-use)** sets up a new PKI and a new RUDRM for real use, later.

Run commands as yourself, in a normal terminal (some ask questions). Stop at the first error rather than going on.

## Where things stand

| Thing | State |
|---|---|
| `rudrm.org`, `pki-docs.rudrm.org` | Live |
| `pki.rudrm.org`, `pki-login.rudrm.org` | Live: anyone can get a one-week certificate |
| `example.rudrm.org` | Live, and takes certificates from `pki.rudrm.org`. Its own certificate is from Let's Encrypt |
| Merging into `main` | Done on 25 December 2026, in both repositories |
| <https://rudrm.org/try> | Live |

---

# Part 1: Get the PKI and RUDRM live

One command clears the demo PKI and the example, and builds both again, already connected:

```sh
cd /home/me/docker2
./scripts/rudrm-demo.sh
```

**Everything in both goes**: certificates people already have stop working, and so does anything in the example. The old folders are moved to `/home/me/rudrm-demo-old`, not deleted.

You do three things:

1. Give your email address, and type `start over`.
2. Open the link it prints. Make your certificate, save the `.p12` and its password, and import it into your browser. The script notices by itself and goes on.
3. At the end, type your `sudo` password, so that the example starts at boot.

It does the rest: the ceremony, both CAs, the portal, the server's certificates, RUDRM itself, letting in visitors who have a certificate from `pki.rudrm.org`, and weekly renewal of the server's certificates.

**Every demo gets Let's Encrypt certificates for the names visitors open**, so that nobody sees a browser warning or has to install a demo root. The container `rudrm-pki-cert` in docker2 gets and renews them, and the script connects the example to its own. For a demo under another name, first add that name to `compose/apps/rudrm-edge.yml`. The demo's own PKI still issues the visitors' certificates.

If it stops, fix what it says and run it again. It starts from the beginning.

> **Visitors can store files on your server**, up to 200 new people a day. Look at the example's content and disk space now and then. To stop new sign-ups, empty `DEMO_ENROLL_DOMAIN` in `/home/me/rudrm-example/deploy/.env` and run `docker compose up -d` there.

**Sample files.** Each new visitor can be given four documents under **Shared with me**. Set this up once, following `deploy/demo/README.md`.

## Check it

- [ ] <https://example.rudrm.org> signs you in as administrator, without a warning: the server has a Let's Encrypt certificate
- [ ] Without a certificate, it doesn't sign you in
- [ ] In another browser profile, follow <https://rudrm.org/try> as a visitor would. The certificate signs in at the example without your help, and can't open **Admin**
- [ ] The example opens from a phone hotspot, with Wi-Fi off
- [ ] From the hotspot, Forgejo refuses the direct route. This must print `403`; if it prints `200`, remove the port forward for 443:

  ```sh
  curl -sk -o /dev/null -w '%{http_code}\n' --connect-to git.thegoobs.com:443:example.rudrm.org:443 https://git.thegoobs.com/
  ```

- [ ] After a reboot, all five `rudrm.org` names come back
- [ ] After a week without problems, delete `/home/me/rudrm-demo-old` (needs `sudo`)

## Your own certificate lasts a week

Like everyone's from this PKI. Before it expires, make a new one at <https://pki-login.rudrm.org/me>, download its `.crt`, and add it at `https://example.rudrm.org/certificate` while still signed in with the old one.

If you miss that, invite yourself again, make the certificate, and hand it to the example:

```sh
cd /home/me/rudrm-pki-demo
scripts/pki.sh portal invite you@example.com
scripts/pki.sh portal certificate you@example.com --out /home/me/rudrm-example/pki/out/admins/you@example.com.crt
cd /home/me/rudrm-example/deploy
docker compose exec -T -e SEED_ADMIN_CERT=/pki/admins/you@example.com.crt nuxt-mtls npm run db:seed
```

---

# Part 2: Start from scratch, for real use

For content and people that matter. Nothing from the demo is reused: not its root, its keys, its data or its `demo-mode` settings.

## 1. Before you start

These are still open. Do them first:

- [ ] **Independent security review** of the PKI portal and RUDRM's sign-in changes. Nobody but their builder has reviewed them
- [ ] **On Windows:** import a `.p12` into Windows, Chrome, Edge and Firefox and sign in with it; run `setup.ps1`; sign in and attest a PC by hand
- [ ] Read `site/install/production-pki.md` (the post-quantum keys that RUDRM's setup makes) and `site/guide/limits.md`
- [ ] Do a practice ceremony: `node ceremony-ui/server.mjs` in the PKI repository, then tick **Practice**

You don't need PKI phases 4 (failover), 5 (re-keying) or 6 (post-quantum certificates) to start. One machine can move to failover later through a backup and restore.

## 2. Decide what can't be changed later

| Decision | Fixed for | Suggestion |
|---|---|---|
| Public address of the PKI (`PKI_PUBLIC_URL`) | As long as the certificates. It is written into every one | `http://crl.rudrm.org`. Plain `http` is right |
| DNS names the Services CA may certify | 5 years. Another name needs another ceremony | `rudrm.org,rudrm.internal,logs.localhost`. `rudrm.org` covers every name under it |
| Root's name | 15 years | Your organization's name and `Root CA` |
| Root CRL address (`--root-crl`) | The life of that CA | Leave it out. Browsers check it only with a special policy |

One-label names such as `openbao` are refused, and aren't needed: RUDRM's key server has its own small CA.

Names used below. Change them if you like:

| Name | For | Route |
|---|---|---|
| `crl.rudrm.org` | The PKI's public files | Cloudflare tunnel, plain HTTP |
| `id.rudrm.org` | The certificate portal | Direct, TLS passthrough |
| `drm.rudrm.org` | RUDRM | Direct, TLS passthrough |

## 3. Gather

- [ ] **A server where you don't develop.** The PKI's development tests rebuild the image tags a live PKI uses (`rudrm-pki/*:dev`), so don't run the real one beside `/home/me/dev/PKI`. It needs Linux, Docker with Compose 2.20 or later, Git and PowerShell 7
- [ ] **A computer you can disconnect**, with Docker, an encrypted disk, and swap and hibernation off
- [ ] **Two USB drives** for the root key, to be stored in two places
- [ ] **A passphrase** of at least 16 characters, stored apart from both drives. It can't be recovered
- [ ] **Somewhere off the server for backups**, and two places for the two backup keys

Run the PKI and RUDRM on the same server: certificate renewal expects that.

## 4. Prepare the PKI server

```sh
sudo mkdir -p /opt/pki /srv/rudrm && sudo chown "$(id -u):$(id -g)" /opt/pki /srv/rudrm
git clone https://git.thegoobs.com/pest/pki.git /opt/pki
cd /opt/pki
docker build --target tools -t rudrm-pki/tools:dev images/pki
docker build --target ca -t rudrm-pki/ca:dev images/pki
scripts/pki.sh init-host        # write down the age1... key it prints
docker save rudrm-pki/tools:dev | gzip > pki-tools.tar.gz
```

Always run `pki.sh` as this same user. Copy `pki-tools.tar.gz` and a clone of the repository to the offline computer.

On a third computer (not this server), make the two backup keys, and store them in two different places:

```sh
docker run --rm rudrm-pki/tools:dev age-keygen > backup.key
docker run --rm rudrm-pki/tools:dev age-keygen > pins.key
```

Write `/opt/pki/.env`:

```ini
PKI_PUBLIC_URL=http://crl.rudrm.org
PKI_UID=1000
PKI_GID=1000
PKI_PUBLIC_PORT=18080
PKI_PORTAL_PORT=18443
PKI_PORTAL_URL=https://id.rudrm.org
PKI_BACKUP_RECIPIENT=<age1... public key from backup.key>
PKI_PINS_RECIPIENT=<age1... public key from pins.key>
```

Set `PKI_UID` and `PKI_GID` to what `id -u` and `id -g` print. Don't set `PKI_PORTAL_DEMO_DOMAIN`.

## 5. Hold the root ceremony

Full runbook: `docs/runbooks/ceremony.md`. On the offline computer, in the repository's folder:

```sh
docker load -i pki-tools.tar.gz
```

**Now disconnect it from every network.** Mount both USB drives, then:

```sh
scripts/pki.sh ceremony root --name "<your root's name>" \
  --copy-a /media/a/root --copy-b /media/b/root --out ./root-out
```

Make those three folders first; they must be empty. Then eject both drives, put them back, and check that both show the same fingerprint:

```sh
scripts/pki.sh ceremony verify --copy /media/a/root
scripts/pki.sh ceremony verify --copy /media/b/root
```

- [ ] **Write the fingerprint on paper**

Sign the two issuing CAs, with the `age1...` key from step 4. Read the list of names it shows before you type the passphrase:

```sh
mkdir -p bundles
scripts/pki.sh ceremony issue --copy /media/a/root --id users-g1-p384 --role users \
  --recipient age1... --out ./bundles
scripts/pki.sh ceremony issue --copy /media/a/root --id services-g1-p384 --role services \
  --dns rudrm.org,rudrm.internal,logs.localhost --recipient age1... --out ./bundles
```

- [ ] Copy the `bundles` and `root-out` folders into `/opt/pki` on the server
- [ ] Store the two drives in two places, and the passphrase apart from both

## 6. Start the PKI

On the server, with the fingerprint **from your paper**:

```sh
cd /opt/pki
scripts/pki.sh import bundles/users-g1-p384.bundle.age --root-sha256 <fingerprint>
scripts/pki.sh import bundles/services-g1-p384.bundle.age --root-sha256 <fingerprint>
scripts/pki.sh import-root-crl root-out/root.crl
docker compose up -d --build --wait
scripts/pki.sh status           # only the backup alert is expected
```

Then the portal. Its certificate must exist before it starts:

```sh
mkdir -p secrets/portal
scripts/pki.sh cert service id.rudrm.org --out secrets/portal
scripts/pki.sh portal init
echo 'COMPOSE_PROFILES=portal' >> .env
docker compose up -d --build --wait
```

Make the first backups, and copy them off the server:

```sh
scripts/pki.sh backup
scripts/pki.sh backup-pins --out /media/pins    # a folder on a removable drive
```

- [ ] Delete the two `.bundle.age` files
- [ ] **Restore onto a spare machine once** before anyone depends on this: `docs/runbooks/backup-restore.md`

## 7. Route the names

On this server, in `/home/me/docker2`. Replace `<server>` with the new server's LAN address.

1. Add a file `config/traefik/dynamic/rudrm-live.yml`. It takes effect when you save it:

   ```yaml
   http:
     routers:
       rudrm-live-crl:
         rule: Host(`crl.rudrm.org`)
         entryPoints: [websecure]
         tls: {}
         middlewares: [chain-public]
         service: rudrm-live-crl
     services:
       rudrm-live-crl:
         loadBalancer:
           servers:
             - url: http://<server>:18080
   tcp:
     routers:
       rudrm-live-id:
         rule: HostSNI(`id.rudrm.org`)
         entryPoints: [lan]
         tls: {passthrough: true}
         middlewares: [rudrm-conns]
         service: rudrm-live-id
       rudrm-live-drm:
         rule: HostSNI(`drm.rudrm.org`)
         entryPoints: [lan]
         tls: {passthrough: true}
         middlewares: [rudrm-conns]
         service: rudrm-live-drm
     services:
       rudrm-live-id:
         loadBalancer:
           servers:
             - address: <server>:18443
       rudrm-live-drm:
         loadBalancer:
           servers:
             - address: <server>:8446
   ```

2. In `compose/apps/rudrm-edge.yml`, add the two direct names to `DOMAINS`: `example.rudrm.org,pki-login.rudrm.org,id.rudrm.org,drm.rudrm.org`. Then run `./scripts/recreate.sh rudrm-ddns`.
3. Nothing to do at Cloudflare or on the routers: the tunnel already takes `*.rudrm.org`, and port 443 is already forwarded.
4. On the new server, allow ports 18080, 18443 and 8446 only from this server. **Docker's published ports bypass `ufw`**, so use the router or Docker's `DOCKER-USER` chain.

- [ ] `curl http://crl.rudrm.org/crl/users-g1-p384.crl | openssl crl -inform DER -noout -nextupdate` works from another network (leave out `-inform DER` if it complains)

## 8. Hand out the root certificate

Every computer that will use RUDRM must trust `root-out/root.crt`: install it by GPO or Intune, or by hand. Tell people the fingerprint by another route, such as by phone or on paper.

Do this before inviting anyone. Until then, their browser warns about both `id.rudrm.org` and `drm.rudrm.org`.

## 9. Make yourself administrator

```sh
cd /opt/pki
scripts/pki.sh portal admin add you@example.com
scripts/pki.sh portal invite you@example.com
```

Open the link, make the certificate, save the `.p12` and its password, and import it. Setup gets the public part from the portal by itself.

## 10. Install RUDRM

```sh
git clone https://github.com/maestro-pkt/rudrm.git /srv/rudrm/app
cd /srv/rudrm/app
COMPOSE_PROJECT_NAME=rudrm pwsh ./setup.ps1
```

| Question | Answer |
|---|---|
| Pull the latest version first? | `n` |
| Where do certificates come from? | `2`, a running RUDRM PKI on this computer |
| Organization name | your organization |
| Folder of the PKI | `/opt/pki`. Compare the fingerprint it shows with your paper |
| Name people will open this server by | `drm.rudrm.org` |
| Administrator email | the address from step 9 |
| Other administrators | Enter |
| Key storage | `1`, OpenBao |
| Should other computers reach this server? | `y` |
| HTTPS port | **`8446`** (step 7 sends the name there) |
| Data folder | Enter |
| Folder for OpenBao's keys | a folder on **another disk** than the data, such as `/srv/rudrm-keys` |
| OpenSearch, Prometheus and Grafana | as you like |
| Which PCs may use Tier E | `1` |
| Refuse PCs without a TPM key | `y` |

It issues the server's certificates into `deploy/tls`.

Then:

- [ ] Move `openbao/recovery/recovery.key` out of the keys folder to offline storage. A RUDRM upgrade or a certificate change may ask for it
- [ ] Copy `/home/me/docker2/config/rudrm-demo/rudrm-example.service` to the new server, change its description, user and `WorkingDirectory` (`/srv/rudrm/app/deploy`), and enable it, so RUDRM starts at boot

## 11. Automate the upkeep

`crontab -e` on the new server, as the same user:

```
15 2 * * *    cd /opt/pki && scripts/pki.sh backup
*/15 * * * *  cd /opt/pki && scripts/pki.sh status >/dev/null || scripts/pki.sh status
0 3 * * 1     /srv/rudrm/app/deploy/renew-certs.sh
30 3 * * 1    cd /opt/pki && scripts/pki.sh cert renew secrets/portal/id.rudrm.org.crt secrets/portal/id.rudrm.org.key && docker compose restart portal
```

- [ ] Copy `/opt/pki/backups/` off the server every day
- [ ] Back up RUDRM as in `site/maintain/backup.md`: the data in one place; the keys folder, `pki/out` and `deploy/.env` in another. **Losing the keys loses all content**
- [ ] Make sure cron's mail reaches you. **If the PKI stops publishing its revocation lists, RUDRM locks everyone out within 72 hours**
- [ ] Put in your calendar: a new root CRL in 12 months (it expires after 400 days), and a restore test every quarter

## 12. Add people

1. In the portal, <https://id.rudrm.org/admin>: **Make a link**, and send it to the person by a route you trust.
2. They open it and import the `.p12`. You download their `.crt` from the same page.
3. In RUDRM: **Admin > People > Add person**, then enroll the `.crt`.
4. For the protected viewer (Tier E) and Office, build the MSI on Windows and install it on their PC, as in `site/install/msi-build.md`:

   ```powershell
   deploy/msi/build-msi.ps1 -Version 1.0.0 -Server https://drm.rudrm.org -CaBundle C:\ca\ca-bundle.pem
   ```

   `ca-bundle.pem` is in `/srv/rudrm/app/pki/out/trust/` on the server.

When someone leaves, disable them in **both** the portal and RUDRM.

## 13. Check before real use

- [ ] A person with a certificate opens an item shared with them; someone without one can't sign in
- [ ] Revoke a test certificate in the portal: RUDRM refuses it a few minutes later
- [ ] Both restores work: the PKI's and RUDRM's
- [ ] After a reboot, everything comes back

---

# Traps

- **Never run `make-pki.sh` on a running RUDRM.** It replaces the post-quantum PKI, and with it every device certificate and license signature.
- **`testkit` keys are public.** Use them only on your own computer.
- **A certificate that has expired can't be renewed**, only issued again. Keep the weekly cron jobs working.
- **A PKI restore needs both archives and both keys**, and the newest revocation lists. Without the lists, recent revocations are lost.
- **Never turn on either demo mode for real use**: `PKI_PORTAL_DEMO_DOMAIN` gives a certificate to anyone, and `DEMO_ENROLL_DOMAIN` lets them into RUDRM.

# What wasn't tested

- Part 2 as a whole. Its PKI and RUDRM steps come from the runbooks and from the Part 1 rehearsal; the routes in step 7 are modelled on the ones running now
- Making a certificate by hand in the browser during Part 1. The rehearsal, on throwaway copies, used a script for that. It then signed in as administrator and as a visitor
- `setup.ps1` with a PKI on the same computer, on Windows. It was tested on Linux
- Moving an existing instance with real data (`site/maintain/move-to-rudrm-pki.md`)
