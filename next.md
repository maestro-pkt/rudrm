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
| `example.rudrm.org` | Live, but with its own CA, so **certificates from `pki.rudrm.org` don't sign in there** |
| Merging (step 1 of Part 1) | Done on 25 December 2026, in both repositories, PKI `phase-4` included. Start at step 2 |

---

# Part 1: Get the PKI and RUDRM live

The demo's Services CA may only certify `demo.rudrm.org`, and that list can't be changed. So the demo PKI gets a new ceremony, and the example is reinstalled on top of it. **Everything in both is thrown away**: demo certificates people already have, and anything in the example.

I rehearsed steps 2 to 5 on 2026-12-24 with a throwaway copy, except the portal parts: ceremony, import, server certificates, `setup.ps1`, administrator sign-in and renewal all worked.

## 1. Merge the branches

Merge normally. **Don't squash or rebase**: RUDRM builds from a specific PKI commit (`7f3a393`), which must stay in the history.

First let the other Claude sessions finish and commit what they are doing in these repositories.

PKI:

```sh
cd /home/me/dev/PKI
git status                      # must be clean, on phase-5
git push origin phase-5
git switch main
git merge --ff-only phase-5
git merge --no-edit demo-mode   # merged cleanly in a test
git push origin main
git switch phase-5
```

RUDRM. Your checkout has uncommitted changes in `HOWTO.md`, which the branch changes too, so commit those first:

```sh
cd /home/me/dev/rudrm
git add HOWTO.md TODO.md next.md
git commit -m "docs: notes and next steps"
git pull --no-rebase
git merge --no-edit site-try-rudrm      # contains pki-phase-3 too
git push origin main
```

**Don't rebuild `rudrm.org` until step 9.** Its new Try RUDRM page describes what works only after step 6.

- [ ] CI passes on both `main` branches: <https://git.thegoobs.com/pest/pki/actions>, <https://git.thegoobs.com/pest/rudrm/actions>

## 2. New ceremony for the demo PKI

This takes `pki.rudrm.org` down for a few minutes. The old state is moved aside, not deleted.

```sh
cd /home/me/rudrm-pki-demo
docker compose down
OLD=/home/me/rudrm-pki-demo-old
mkdir -m 700 "$OLD"
mv data secrets ceremony/copy-a ceremony/copy-b ceremony/root-out ceremony/bundles "$OLD"/

scripts/pki.sh init-host
ceremony/run.sh
```

`run.sh` asks for your name, the date, and a new passphrase of at least 16 characters, then that passphrase several more times. The Services CA will now cover `demo.rudrm.org`, `example.rudrm.org`, `rudrm.internal` and `logs.localhost`.

Import the CAs and start:

```sh
FP=$(openssl x509 -in ceremony/root-out/root.crt -noout -fingerprint -sha256 | cut -d= -f2)
echo "$FP"                      # you need this in step 5
scripts/pki.sh import ceremony/bundles/users-g1-p384.bundle.age --root-sha256 "$FP"
scripts/pki.sh import ceremony/bundles/services-g1-p384.bundle.age --root-sha256 "$FP"

docker compose up -d --wait postgres users-ca services-ca
scripts/pki.sh portal init
docker compose up -d --wait
```

- [ ] <https://pki.rudrm.org> shows the new fingerprint

## 3. Get your administrator certificate

Use the address you want to be administrator with:

```sh
scripts/pki.sh portal admin add you@example.com
scripts/pki.sh portal invite you@example.com
```

1. Open the link it prints. Save the `.p12` and its password, and import it into your browser.
2. Open <https://pki-login.rudrm.org/me>, choose that certificate, and select **Download .crt**. Copy the `.crt` to this server, for example to `/home/me/admin.crt`.

## 4. Issue the example's server certificates

```sh
mkdir -m 700 /home/me/rudrm-example-tls
cd /home/me/rudrm-pki-demo
scripts/pki.sh cert service example.rudrm.org --out /home/me/rudrm-example-tls
scripts/pki.sh cert service logs.rudrm.internal logs.localhost --out /home/me/rudrm-example-tls

cd /home/me/rudrm-example-tls
mv example.rudrm.org.crt server.crt
mv example.rudrm.org.key server.key
mv logs.rudrm.internal.crt admin.crt
mv logs.rudrm.internal.key admin.key
```

## 5. Reinstall the example

Setup can't convert an instance that has the old built-in CA, so start with a new one:

```sh
cd /home/me/rudrm-example/deploy && docker compose down
mv /home/me/rudrm-example /home/me/rudrm-example-old

git clone https://git.thegoobs.com/pest/rudrm.git /home/me/rudrm-example
cd /home/me/rudrm-example

# Without this, RustFS stops with "permission denied", as it did last time.
mkdir -p deploy/data/{rustfs_data,rustfs_logs,prometheus_data,grafana_data}
docker run --rm -v "$PWD/deploy/data:/d" alpine sh -c \
  'chown 10001:10001 /d/rustfs_data /d/rustfs_logs; chown 65534:65534 /d/prometheus_data; chown 472:472 /d/grafana_data'

COMPOSE_PROJECT_NAME=rudrm-example pwsh ./setup.ps1
```

| Question | Answer |
|---|---|
| Pull the latest version first? | `n` |
| Where do certificates come from? | `2`, a running RUDRM PKI |
| Organization name | `RUDRM Demo` |
| PKI address | `http://pki.rudrm.org` |
| Fingerprint of the root | the one from step 2 |
| Address of the certificate portal | `https://pki.rudrm.org` |
| Folder holding `server.crt`… | `/home/me/rudrm-example-tls` |
| Administrator email | the address from step 3 |
| Other administrators | Enter |
| That person's `.crt` file | `/home/me/admin.crt` |
| Key storage | `1`, OpenBao |
| Should other computers reach this server? | `y` |
| **HTTPS port** | **`8446`** (Traefik sends `example.rudrm.org` there) |
| Data folder, OpenBao's keys | Enter, Enter |
| OpenSearch | `n` |
| Prometheus and Grafana | `n`, or `y` if you want them |
| Which PCs may use Tier E | `1` |
| Refuse PCs without a TPM key | `y` |

It prints the address with `:8446`. Visitors use <https://example.rudrm.org>, without a port.

## 6. Let visitors in by themselves

By default an administrator must enroll each person. For the demo, turn that off:

```sh
cd /home/me/rudrm-example/deploy
echo 'DEMO_ENROLL_DOMAIN=demo.rudrm.org' >> .env
docker compose up -d
```

Anyone with a certificate from the `pki.rudrm.org` start page is now added the first time they sign in. They can create and receive items, but are never administrators.

> **This lets strangers store files on your server**, up to 200 new people a day. Keep nothing of value in the example, look at its content and disk space now and then, and remove the line and run `docker compose up -d` again to stop new sign-ups.

## 7. Keep it running

Start the example at boot:

```sh
sudo cp /home/me/docker2/config/rudrm-example/rudrm-example.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable rudrm-example
```

Renew its server certificates every week (they last 90 days). Run `crontab -e` and add:

```
0 3 * * 1  PKI_REPO=/home/me/rudrm-pki-demo /home/me/rudrm-example/deploy/renew-certs.sh
```

Your own certificate lasts **one week** too, like everyone's from this PKI. Before it expires: make a new one at <https://pki-login.rudrm.org/me>, download its `.crt`, and add it at `https://example.rudrm.org/certificate` while still signed in with the old one. If you miss it, invite yourself again as in step 3, then:

```sh
cp /home/me/admin.crt /home/me/rudrm-example/pki/out/trust/
cd /home/me/rudrm-example/deploy
docker compose exec -T -e SEED_ADMIN_CERT=/trust/admin.crt nuxt-mtls npm run db:seed
```

## 8. Check it

- [ ] <https://example.rudrm.org> signs you in as administrator. Trust `http://pki.rudrm.org/root.crt` in your browser first, or accept its warning
- [ ] Without a certificate, it doesn't sign you in
- [ ] In another browser profile, get a certificate from the `pki.rudrm.org` start page. It signs in at the example without your help, and can't open **Admin**
- [ ] The example opens from a phone hotspot, with Wi-Fi off
- [ ] From the hotspot, Forgejo refuses the direct route. This must print `403`; if it prints `200`, remove the port forward for 443:

  ```sh
  curl -sk -o /dev/null -w '%{http_code}\n' --connect-to git.thegoobs.com:443:example.rudrm.org:443 https://git.thegoobs.com/
  ```

- [ ] After a reboot, all five `rudrm.org` names come back
- [ ] After a week without problems, delete `/home/me/rudrm-pki-demo-old` and `/home/me/rudrm-example-old` (the second needs `sudo`)

## 9. Publish the Try RUDRM page

Only when the visitor check above passes. The sites are built from `/home/me/dev/rudrm` and `/home/me/dev/PKI`, as they are checked out, so both must be on `main` (`git switch main`):

```sh
cd /home/me/docker2
./scripts/up.sh --build rudrm-site rudrm-pki-docs
```

- [ ] Follow <https://rudrm.org/try> yourself, as a visitor would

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

Open the link, import the `.p12`, then download your `.crt` from <https://id.rudrm.org/me> and copy it to the server.

## 10. Install RUDRM

```sh
mkdir -m 700 /srv/rudrm/tls
cd /opt/pki
scripts/pki.sh cert service drm.rudrm.org --out /srv/rudrm/tls
scripts/pki.sh cert service logs.rudrm.internal logs.localhost --out /srv/rudrm/tls
cd /srv/rudrm/tls
mv drm.rudrm.org.crt server.crt; mv drm.rudrm.org.key server.key
mv logs.rudrm.internal.crt admin.crt; mv logs.rudrm.internal.key admin.key

git clone https://git.thegoobs.com/pest/rudrm.git /srv/rudrm/app
cd /srv/rudrm/app
mkdir -p deploy/data/{rustfs_data,rustfs_logs,prometheus_data,grafana_data}
docker run --rm -v "$PWD/deploy/data:/d" alpine sh -c \
  'chown 10001:10001 /d/rustfs_data /d/rustfs_logs; chown 65534:65534 /d/prometheus_data; chown 472:472 /d/grafana_data'
COMPOSE_PROJECT_NAME=rudrm pwsh ./setup.ps1
```

Answer as in the [table in Part 1](#5-reinstall-the-example), except:

| Question | Answer |
|---|---|
| Organization name | your organization |
| PKI address | `http://crl.rudrm.org` |
| Fingerprint of the root | from your paper |
| Address of the certificate portal | `https://id.rudrm.org` |
| Folder holding `server.crt`… | `/srv/rudrm/tls` |
| Folder for OpenBao's keys | a folder on **another disk** than the data, such as `/srv/rudrm-keys` |

Then:

- [ ] Move `openbao/recovery/recovery.key` out of the keys folder to offline storage. A RUDRM upgrade or a certificate change may ask for it
- [ ] Copy `/home/me/docker2/config/rudrm-example/rudrm-example.service` to the new server, change its description, user and `WorkingDirectory` (`/srv/rudrm/app/deploy`), and enable it, so RUDRM starts at boot

## 11. Automate the upkeep

`crontab -e` on the new server, as the same user:

```
15 2 * * *    cd /opt/pki && scripts/pki.sh backup
*/15 * * * *  cd /opt/pki && scripts/pki.sh status >/dev/null || scripts/pki.sh status
0 3 * * 1     PKI_REPO=/opt/pki /srv/rudrm/app/deploy/renew-certs.sh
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
- Step 6 of Part 1 on a running instance. The feature's own tests pass, with the rest of the API suite
- Portal steps in Part 1 after the new ceremony. They are the same commands that set up today's demo
- Anything on Windows by hand, and a move of an existing instance with real data (`site/maintain/move-to-rudrm-pki.md`)
