# Rebuild or remove the PKI

This applies to the **test PKI** only. Rebuilding it makes every certificate, fingerprint and license-signing key new, so everything that pinned the old ones goes stale. Do these five steps in order. To remove the PKI for good, go to [Removing everything](#removing-everything) instead.

1. **Build the new PKI.** `make-pki.sh` wipes and recreates the post-quantum half; `testkit`
   replaces everything in `pki/out/web`:

   ```sh
   cd pki
   MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
     alpine/openssl:latest /pki/make-pki.sh
   cd ../deploy
   docker compose -f docker-compose.pki.yml run --rm --build testkit
   ```

   (The same commands as [Build the test PKI](/install/pki#the-test-pki).)
2. **Remove the old certs** from the browser store. They have identical names, so the old and
   new ones are easy to confuse:

   ```powershell
   # Windows
   foreach ($store in "Root", "CA", "My") {
     Get-ChildItem "Cert:\CurrentUser\$store" |
       Where-Object Issuer -like "*TEST ONLY RUDRM*" |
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
3. **Re-import** the root and the `.p12` files ([Use a certificate](/install/pki-clients), steps 2 and 3), then fully restart the browser.
4. **Re-seed** (`docker compose exec nuxt-mtls npm run db:seed`). Fingerprints changed.
5. **Restart the front door, the server and the OCSP responder**:
   `docker compose restart proxy nuxt-mtls ocsp-pq`. The license-signing key and the
   trusted CA certificates are only read at boot. (The CRLs are reread on change, so they alone
   don't need a restart.)

## Removing everything

Run the removal commands from step 2 above, and delete the `drm.local` line from the hosts
file (`C:\Windows\System32\drivers\etc\hosts` or `/etc/hosts`). `pki/out/` can simply be
deleted. On Linux, if it was built without `--user`, it's root-owned: `sudo rm -rf pki/out`.
