# Move to the RUDRM PKI

For an instance that still has the built-in classical CA (`pki/<folder>/classical/`, `user-pki.sh`).
From this version RUDRM holds no classical CA: the [RUDRM PKI](/install/pki) issues the certificates
of people, browsers and the web server.

It is a clean break. After the switch every old certificate is refused, so everyone needs their new
one beforehand. The post-quantum PKI, the content, the accounts and the audit log all stay.

Commands run from the repository root unless they say otherwise. The examples call the PKI folder
`pki/out`, and keep the new files outside the checkout, in `/srv/rudrm/`.

## Before you start

- The PKI is running, its ceremony done, and it has passed its own checks. Its public address and
  the root's SHA-256 fingerprint are to hand.
- Your server's name is one its Services CA may certify.
- You have the recovery key if you use OpenBao. The switch gives OpenBao a new CA for its link with
  RUDRM, which needs `openbao/recovery/recovery.key` in the keys folder.
- You have [backed up](/maintain/backup) and tried a restore.

## Days or weeks before

None of this changes what works today.

1. **Send the new root to every browser**, by GPO, Intune or configuration management. It is the
   PKI's `root.crt`. Keep the old root in place.
2. **Fetch the new CA certificates** into the trust folder the server will read. Take the new
   version's code in a second checkout so the running one isn't touched. Make the folder yourself:
   on Linux the old PKI folder belongs to root.

   ```sh
   git clone https://github.com/maestro-pkt/rudrm.git rudrm-new && cd rudrm-new
   sudo mkdir -p /srv/rudrm/trust /srv/rudrm/tls && sudo chown $(id -u):$(id -g) /srv/rudrm/trust /srv/rudrm/tls
   PKI_URL=http://pki.example.com:8080 PKI_ROOT_SHA256=<fingerprint> CLASSICAL_TRUST_DIR=/srv/rudrm/trust \
     PKI_UID=$(id -u) PKI_GID=$(id -g) \
     docker compose -f deploy/docker-compose.trust-sync.yml run --rm --build trust-sync trust-sync once
   ```

3. **Reinstall the agent on every PC**, with the new version and a CA bundle holding both the old and
   the new CAs:

   ```sh
   cat /srv/rudrm/trust/ca-bundle.pem rudrm/pki/out/classical/ca-bundle.pem > both.pem
   ```

   Build the [MSI](/install/msi-build) with `-CaBundle both.pem`. The new agent takes the newest
   certificate the server signs a person in with: the old one until the switch, the new one after.

4. **Invite everyone in the certificate portal.** They import their `.p12` beside their old
   certificate, and keep picking the old one until the switch. Download each person's `.crt`.
5. **Issue the server's certificates** on the PKI's machine, and copy them to the RUDRM host as
   `server.crt`, `server.key`, `admin.crt` and `admin.key` in `/srv/rudrm/tls`:

   ```sh
   scripts/pki.sh cert service drm.example.com --out /srv/rudrm/tls
   scripts/pki.sh cert service logs.rudrm.internal logs.localhost --out /srv/rudrm/tls
   ```

## The switch

Allow an hour, and tell people. Run these in the checkout that serves the instance.

1. **Stop it and back it up.** Data is kept.

   ```sh
   cd deploy
   docker compose down
   cp .env .env.before-pki
   git rev-parse HEAD > ../before-pki.commit
   ```

   Copy the data folder and the keys as in [Backup and restore](/maintain/backup). This copy is the
   way back.

2. **Take the new version** (`git pull`, or check out its tag).

   ::: danger
   Don't run `make-pki.sh`. It would replace the post-quantum PKI, and with it every device
   certificate and license signature.
   :::

3. **Edit `deploy/.env`:**

   ```ini
   CLASSICAL_TRUST_DIR=/srv/rudrm/trust
   SERVER_TLS_DIR=/srv/rudrm/tls
   PROXY_TLS_DIR=/srv/rudrm/tls
   PKI_URL=http://pki.example.com:8080
   PKI_ROOT_SHA256=<fingerprint>
   PKI_PORTAL_URL=https://pki.example.com
   PKI_UID=<id -u>
   PKI_GID=<id -g>
   COMPOSE_FILE=docker-compose.yml,docker-compose.trust-sync.yml
   ```

   Keep any other files your `COMPOSE_FILE` already lists, and add `docker-compose.trust-sync.yml`
   to them.

4. **Start it and migrate:**

   ```sh
   docker compose up -d --build
   docker compose run --rm migrate
   ```

5. **Mark the old certificates revoked**, so the console shows them as what they are. Certificates
   enrolled before the switch have the issuer `classical`:

   ```sh
   docker compose exec -T postgres psql -U drm -d drm -c \
     "update certs set revoked_at = now() where issuer = 'classical' and revoked_at is null"
   ```

6. **Enroll the first administrator.** Put their `.crt` in the trust folder, which the server reads,
   and seed it:

   ```sh
   cp /path/to/admin@example.com.crt /srv/rudrm/trust/
   docker compose exec -T -e SEED_ADMIN_CERT=/trust/admin@example.com.crt nuxt-mtls npm run db:seed
   ```

7. **Enroll everyone else.** The administrator signs in with the new certificate and uses
   **Admin → People → Enroll certificate…** on each row. A person with no `.crt` enrolled can't sign in.

## Check it

- An old certificate gets a `401`; a new one signs in.
- `docker compose logs trust-sync` shows no errors. It stays quiet while nothing has changed.
- The agent on one PC signs in and opens a protected item (Tier E).
- Office clips still work.

## Going back

Possible for as long as you keep the old PKI folder. Whatever was created or changed after the
switch is lost, content included, because the database goes back.

```sh
cd deploy
docker compose down
git checkout "$(cat ../before-pki.commit)"
cp .env.before-pki .env
# Put back the data folder copied in step 1 of the switch, keeping file owners (sudo cp -a).
docker compose up -d --build
```

The database must be restored: this version adds a column the old one doesn't fill. The links to
OpenBao or the KMS get certificates from the old CA again by themselves; OpenBao needs the recovery
key for that too. Reinstalled agents keep working, since their bundle holds both.

## After 30 days

Once nobody needs to go back:

1. Delete `pki/out/classical/`, which holds the old CA keys and, for a test-built PKI, people's keys.
2. Delete backups that contain it.
3. Remove the old root from browsers, and rebuild the MSI with only the new bundle.
4. Run [`renew-certs.sh`](/install/front-door) weekly from cron, if you haven't already.
