# Upgrade

Upgrade with a single server replica. Revocation pushes and attestation nonces go through Postgres, but running two processes has not been tried (threat model T-12).

0. Back up first ([Backup and restore](/maintain/backup)). Migrations can't be undone, so the backup is your way back. An instance started by hand before 2027-01-01 may still run the dev server, which is now behind the `dev` profile: remove it with `docker compose rm -sf nuxt`.
   Passwords are no longer read from `deploy/.env`: each is a file in `RUDRM_SECRETS_DIR`
   ([Passwords](/configure/settings#passwords)). `setup.ps1` moves an existing instance's values there.
   By hand, write each value into its file, remove it from `deploy/.env`, and set `RUDRM_SECRETS_DIR`.
1. Build the new image: `docker compose up -d --build nuxt-mtls`. It installs the server's packages again when `package-lock.json` has changed, so that start takes longer and needs the npm registry.
2. Apply migrations: `docker compose run --rm migrate`. Run it in the container, because Postgres's port is not published to the host.
3. Wait for `RUDRM listening` in the container log. (`curl` on Windows cannot do `X25519MLKEM768`, so a curl check will fail even when the server is fine.)
4. Open viewers reconnect to the event stream and renew their leases.

An instance with the old built-in classical CA needs [Move to the RUDRM PKI](/maintain/move-to-rudrm-pki) first.

After rebuilding the test PKI you must re-seed and restart, because certificate fingerprints change. See [Rebuild or remove the PKI](/maintain/rebuild-pki).

## Windows clients

Upgrade the server before the MSI: an agent newer than the server shows no Office or email clips,
because it needs the viewer number the server sends for the "Shown to" line.

A new MSI upgrades the old one in place. The setup script runs on first install and upgrade only, and records only what it added. See [Install on a Windows PC](/install/windows-msi).
