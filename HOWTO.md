## add a new pki user

Invite the email in the certificate portal, then in RUDRM: Admin > People > Add person..., and enroll the `.crt`
downloaded from the portal (site/configure/people.md).

With the test PKI, from `deploy/`:

```
docker compose -f docker-compose.pki.yml run --rm testkit testkit user add goober@pq-drm.test
```

## To start the agent for alice (PowerShell, with the server running; its container was up when I checked):

```
cd S:\DRM\agent
cargo run -- pipe-server --config target\release\rudrm-agent-config.json --user alice@rudrm.test --tray
```

It should print listening on \\.\pipe\rudrm-agent.<you> and then acting for alice@rudrm.test. Stop it with Ctrl+C or Quit on the tray icon. --user locks it to alice, so the tray menu can't switch users.

That starts the background server that Word and PowerPoint talk to. For them to accept an agent run from the source tree, you need a Debug build of the add-in and this registry value, which isn't set on this machine:

```
New-ItemProperty HKCU:\Software\RUDRM -Force -Name TestAgentPath -Value S:\DRM\agent\target\debug\rudrm-agent.exe
```

If you meant the protected viewer window instead:

```
cargo run -- viewer --content <content-id> --user alice@rudrm.test --config target\release\rudrm-agent-config.json
```

To build and test, from S:\DRM\agent:

```
cargo build
cargo test
```

## since we are using mTLS, why isn't that enough for Tier E? Why do we need a device key too?

mTLS tells the server who is asking. Tier E also needs to know what is asking, because Tier E is a promise about the software that will show the content: its window is excluded from capture, it has no DevTools, and it keeps the keys itself.

The client certificate on the connection is the person's. Alice's cert looks the same to the server whether it comes from:

- the protected viewer on a managed machine,
- ordinary Edge on that same machine,
- a script on Alice's home PC, after copying the key or enrolling the cert there.

Alice may well be the one you're defending against, since a DRM recipient is authorized to read but not to copy. Without a second credential, she could request Tier E with her own valid cert from any client, decrypt the content herself and ignore every protection.

The device key supplies the missing half:

- It belongs to the machine. The ML-DSA seed is sealed in the TPM, and a second TPM key signs alongside it, so copying files to another PC doesn't bring the identity along.
- The user can't use it directly. The RudrmDevice service runs as SYSTEM and signs only for the installed agent, and only for the purposes that role is allowed.
- It controls where the content keys go. Every Tier E lease needs a device signature over that lease's ML-KEM public key. Only the agent holds the matching private key, so a browser can't substitute its own key and receive the content keys.

Couldn't the TLS client cert be the device's instead? A connection carries one client cert, so you would lose the person's identity, which access, sharing, revocation and audit all depend on. Also, rustls can't present an ML-DSA client cert. So the person authenticates with mTLS, and the device signs at the application layer.

What the device key doesn't prove:

- There is no TPM quote or EK chain, so it doesn't show that the machine booted clean or is unmodified. You are trusting the admin who enrolled it.
- The signed-in user can still tamper with the page inside the protected viewer using their own root cert and proxy (T-20). Tier E raises the cost a lot, but it doesn't make the content safe from a determined recipient.
- In dev, the key is a PEM file (DeviceKey), so there it proves only that someone has the file.

## Manually re-register a device to the server

To send a fresh join request (the service posts automatically — there is no manual join command; a restart makes it ask immediately instead of within 5 minutes):

1. Open an elevated PowerShell, delete the orphaned seed so fresh TPM keys and a new device identity are created:

```powershell
Stop-Service RudrmDevice
Remove-Item C:\ProgramData\RUDRM\device\seed.sealed -Force
Remove-Item C:\ProgramData\RUDRM\enrollment.json, C:\ProgramData\RUDRM\enrolment.json -Force -ErrorAction SilentlyContinue
Start-Service RudrmDevice
# expect status "pending" + a code
Get-Content C:\ProgramData\RUDRM\enrollment.json
```

2. Approve that code under Admin → Devices on the server. If it still errors, the detail is in C:\ProgramData\RUDRM\device\service.log.

## Why does RUDRM require a TPM?

In RUDRM the TPM is what makes a “device” a physical machine instead of a copyable file — but only the parts the server actually checks count. There are three separate uses, and they’re often conflated:

1. The device keys can’t be copied off the machine (always, when the agent enrolls via TPM)

- Finding (T-15) this fixes: with a PEM file, “copying the file copies the device” — anyone with the file can attest as that machine from anywhere (site/security/threat-model.md:80).
- The agent creates two non-exportable TPM keys via PCP: an ECDSA P-256 signing key, and an RSA-2048 key that seals the ML-DSA seed, because a TPM can’t hold an ML-DSA key itself (agent/src/tpm.rs:1-4, agent/src/enroll.rs:141-142). Only the SYSTEM service RudrmDevice can unseal/sign, and only for the installed viewer/pipe-server.
- Every device-authenticated request (Tier E attest/lease, clip redeem/lease) then needs both signatures: ML-DSA (PQ half) + TPM ECDSA over the same nonce\npurpose (server/server/utils/device-auth.ts:224-232). DEVICE_REQUIRE_TPM=1 refuses devices with no TPM key at all.
- Value: exfiltrating/cloning a device identity now requires the physical TPM (or compromising the SYSTEM service on that machine), not copying a file over a share/backup. Retiring the device actually retires the identity.

2. The server can prove the key really is in a genuine TPM (only when DEVICE_ATTESTATION is on)

- Before this, the server accepted any P-256 public key as a “TPM key” — software could fake it (site/history/tpm-attestation-design.md:5-9).
- At enrollment the agent proves possession via MakeCredential to the TPM endorsement key, and TPM2_Certify shows the signing key is restricted/fixedTPM/fixedParent inside a TPM whose EK certificate chains to a maker root in DEVICE_EK_CA_DIR with the TCG purpose OID (server/server/utils/attestation.ts:106-166). Result is stored as devices.hardware = verified|unverified|exempt.
- This is also why “TPM present/verified” locally can differ from the Admin → Devices queue: the MSI/agent can see a TPM exists, but the server only marks verified after the EK chain checks pass. With an empty EK CA dir, nothing verifies.

3. The server can check how the machine booted (only under DEVICE_ATTESTATION=require)

- Every request carries a TPM2_Quote over PCRs 0,2,4,7,11–14, bound to that request’s nonce+purpose so it can’t be replayed (device-auth.ts:143-162,236-244). The server replays the TCG boot log to the quoted digest and enforces: Secure Boot on, Windows-authorized boot manager, no kernel/boot debugging, no test-signing, code integrity on (server/server/utils/boot-log.ts:187-245).
- authenticateDevice is the single gate, so attest, Tier E leases, and clip routes all get it (device-auth.ts:196-198). Modes: off = nothing checked, require (default) = refuse, report = record only, require = unverified or bad-boot devices refused (admin exempt excepted).
  Posture delta: Tier E and Office clipping move from “possession of a copyable software key” to “this specific TPM, on this machine, booted with these settings, signing this exact request.” That’s what justifies giving Tier E the longer lease / capture-protected viewer / clip rights that Tier D doesn’t get.
  What it does not buy (honest limits):
- The ML-DSA key is still software — only its seed is sealed; the unsealed seed lives in the service’s memory. TPM evidence is classical RSA/ECDSA, not PQ (tpm-attestation-design.md:14-16).
- A boot quote proves how it started, not what ran since: later malware, a vulnerable signed driver, or the signed-in user’s own root CA/proxy (T-20) are unaffected.
- It stops cloning a device, not misuse on the device: an enrolled person on an enrolled machine can still view/clip within their rights, and a phone camera / kernel capture tool remains out of scope.
- Default is require, so out of the box the server refuses unverified devices and bad boots unless an admin exempts them — a software key still works unless DEVICE_REQUIRE_TPM=1. VMs without a maker EK cert, ECC-only EKs, and PCs whose boot manager isn’t Windows-authorized will fail require until an admin exempts them (audited, site/configure/devices.md:65-76).
  Rollout implication: report first across the fleet, populate DEVICE_EK_CA_DIR, then require.

## Start a windows runner in forgejo

- is there any way to save the windows runners state so that it doesn't install from scratch everytime? or would that be a bad idea?

```
It already saves its state, and keeping it isn't a bad idea. The VM's disk lives in the docker2_windows_runner_storage volume. But it's only treated as installed once a file called windows.boot exists, and the runner's image writes that only when the container stops cleanly after Windows has booted. Yours has no such file, so the next start installed Windows again.

This affects what you just did. Today's start created a new disk and is reinstalling now, so the old install is gone. This one also won't register itself: the registration token file, runner.env, was removed after the first install, as the script advises. I'd start over with a new token:

cd /home/me/docker2
docker rm -f windows-runner
docker volume rm docker2_windows_runner_storage     # deletes the VM disk; Windows downloads again
scripts/forgejo-runners.sh prepare-windows          # writes a new runner.env
scripts/compose.sh up -d windows-runner

Wait until scripts/forgejo-runners.sh list shows win11 with a current time. Then do the one clean stop that makes it stick:

docker stop -t 120 windows-runner && docker start windows-runner
docker run --rm -v docker2_windows_runner_storage:/s:ro alpine ls /s    # should list windows.boot
rm /home/me/appdata2/windows-runner/oem/runner.env

After that, reboots and restarts should reuse the installed system. You may see the old win11 entry left over in Forgejo, which you can delete.

The tradeoff with a persistent runner: whatever one job leaves behind, the next one sees. That's fine while only you can run code on it. Sign-up is disabled on your Forgejo, which matters now that the repos are public. Keep it that way, because these runners serve every repo on the instance.
```

## How to start the demo RUDRM over?

```

To start again from the beginning, run this in a normal terminal:

cd /home/me/docker2
./scripts/rudrm-demo.sh

What you do
1. Give your email address, then type start over. That clears the current PKI and example, so both are offline until they're rebuilt.
2. Open the link it prints, make your certificate, save the .p12 and its password, and import it into your browser. The script notices and carries on. Remove the certificate you made earlier, because it stops working.
3. Type your sudo password at the end, so the example starts at boot.

Everything else is automatic: the ceremony, the server certificates, fetching your certificate, installing RUDRM, letting visitors in and renewing the server certificates every week. In rehearsal, the part after your certificate took only a few minutes.

Worth knowing
- The old folders aren't deleted. They're moved to /home/me/rudrm-demo-old.
- You don't type a ceremony passphrase any more. The script makes one and keeps it on this server beside the root key. That's fine for a throwaway demo, but not for a real PKI, so Part 2 of next.md still does it by hand.
- Your own certificate lasts a week. next.md explains how to renew it.
- If it stops with an error, send me the last lines. Running it again starts from the beginning.

Not tested: making the certificate by hand in a browser (a script did that in rehearsal), the sudo and weekly renewal steps at the end, and the new setup option on Windows. CI will run on the new commits; I haven't checked it yet.

When it finishes, open https://example.rudrm.org and sign in with your new certificate. The browser will warn you unless you first trust http://pki.rudrm.org/root.crt.

Worked for 22s · done 11:08 AM

recap: We're getting your RUDRM demo and its PKI live from a clean start, now rebuilt by one tested, pushed command. Next, run ./scripts/rudrm-demo.sh in /home/me/docker2, then make your certificate from the link it prints.

❯ does it use the same passwords as before?

No. Everything is made new, and none of the old demo's passwords carry over.

┌────────────────────────────┬────────────────────────────────────────────────────────────────────────────────────┐
│      Password or key       │                                 After the rebuild                                  │
├────────────────────────────┼────────────────────────────────────────────────────────────────────────────────────┤
│ Your .p12 password         │ New. Your browser makes it and shows it once, so save it with the file             │
├────────────────────────────┼────────────────────────────────────────────────────────────────────────────────────┤
│ Ceremony passphrase        │ New and random, saved in /home/me/rudrm-pki-demo/ceremony/passphrase. The one you  │
│                            │ typed this morning only opens the old root key                                     │
├────────────────────────────┼────────────────────────────────────────────────────────────────────────────────────┤
│ The PKI's database         │                                                                                    │
│ passwords, CA PINs and     │ New and random, in /home/me/rudrm-pki-demo/secrets/                                │
│ keys                       │                                                                                    │
├────────────────────────────┼────────────────────────────────────────────────────────────────────────────────────┤
│ RUDRM's database and       │ New and random, in /home/me/rudrm-example/deploy/.env                              │
│ storage passwords          │                                                                                    │
├────────────────────────────┼────────────────────────────────────────────────────────────────────────────────────┤
│ RUDRM's encryption keys    │ New, in /home/me/rudrm-example/deploy/keys/                                        │
│ (OpenBao)                  │                                                                                    │
└────────────────────────────┴────────────────────────────────────────────────────────────────────────────────────┘

The only one you need to keep is your .p12 password. The scripts read the rest from those files, so you never type them.

The old passwords stay with the old folders in /home/me/rudrm-demo-old. That's also why the new example can't open anything stored in the old one.

These don't change: your sudo password, the passwords for your other docker2 apps, and the Let's Encrypt certificate that pki.rudrm.org uses.

```

## Restarting the agent

You don't need to reboot or sign out.

1. Close Word, PowerPoint and Outlook first, so any open clips close cleanly.
2. Right-click the RUDRM icon near the clock (it may be behind the ^ arrow) and choose Quit.
3. Press Win+R and run this, adjusting the path if you installed it elsewhere:

"C:\Program Files\RUDRM\rudrm-agent.exe" pipe-server --hide-console --tray

Start it this way rather than from an administrator window, so it runs with your normal permissions. If there's no tray icon, the agent probably isn't running, so just do step 3. Don't use taskkill or Stop-Process from a normal window: the agent protects itself and Windows will refuse.

If the problem is the device key or enrollment, restart the separate background service instead, from PowerShell as administrator:

Restart-Service RudrmDevice

# Next steps: PKI and RUDRM

Written 2026-12-24, together with the sessions working on the PKI and on RUDRM's `pki-phase-3` branch.

- **[Part 1](#part-1-get-the-pki-and-rudrm-live)** finishes the public demo on this server: `pki.rudrm.org` and `example.rudrm.org`, working together.
- **[Part 2](#part-2-start-from-scratch-for-real-use)** sets up a new PKI and a new RUDRM for real use, later.

Run commands as yourself, in a normal terminal (some ask questions). Stop at the first error rather than going on.

## Where things stand

| Thing                                  | State                                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `rudrm.org`, `pki-docs.rudrm.org`      | Live                                                                                         |
| `pki.rudrm.org`, `pki-login.rudrm.org` | Live: anyone can get a one-week certificate                                                  |
| `example.rudrm.org`                    | Live, and takes certificates from `pki.rudrm.org`. Its own certificate is from Let's Encrypt |
| Merging into `main`                    | Done on 25 December 2026, in both repositories                                               |
| <https://rudrm.org/try>                | Live                                                                                         |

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

| Decision                                     | Fixed for                                                 | Suggestion                                                                        |
| -------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Public address of the PKI (`PKI_PUBLIC_URL`) | As long as the certificates. It is written into every one | `http://crl.rudrm.org`. Plain `http` is right                                     |
| DNS names the Services CA may certify        | 5 years. Another name needs another ceremony              | `rudrm.org,rudrm.internal,logs.localhost`. `rudrm.org` covers every name under it |
| Root's name                                  | 15 years                                                  | Your organization's name and `Root CA`                                            |
| Root CRL address (`--root-crl`)              | The life of that CA                                       | Leave it out. Browsers check it only with a special policy                        |

One-label names such as `openbao` are refused, and aren't needed: RUDRM's key server has its own small CA.

Names used below. Change them if you like:

| Name            | For                    | Route                         |
| --------------- | ---------------------- | ----------------------------- |
| `crl.rudrm.org` | The PKI's public files | Cloudflare tunnel, plain HTTP |
| `id.rudrm.org`  | The certificate portal | Direct, TLS passthrough       |
| `drm.rudrm.org` | RUDRM                  | Direct, TLS passthrough       |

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
         tls: { passthrough: true }
         middlewares: [rudrm-conns]
         service: rudrm-live-id
       rudrm-live-drm:
         rule: HostSNI(`drm.rudrm.org`)
         entryPoints: [lan]
         tls: { passthrough: true }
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

| Question                                  | Answer                                                                |
| ----------------------------------------- | --------------------------------------------------------------------- |
| Pull the latest version first?            | `n`                                                                   |
| Where do certificates come from?          | `2`, a running RUDRM PKI on this computer                             |
| Organization name                         | your organization                                                     |
| Folder of the PKI                         | `/opt/pki`. Compare the fingerprint it shows with your paper          |
| Name people will open this server by      | `drm.rudrm.org`                                                       |
| Administrator email                       | the address from step 9                                               |
| Other administrators                      | Enter                                                                 |
| Key storage                               | `1`, OpenBao                                                          |
| Should other computers reach this server? | `y`                                                                   |
| HTTPS port                                | **`8446`** (step 7 sends the name there)                              |
| Data folder                               | Enter                                                                 |
| Folder for OpenBao's keys                 | a folder on **another disk** than the data, such as `/srv/rudrm-keys` |
| OpenSearch, Prometheus and Grafana        | as you like                                                           |
| Which PCs may use Tier E                  | `1`                                                                   |
| Refuse PCs without a TPM key              | `y`                                                                   |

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
