# PKI troubleshooting

| Symptom | Likely cause |
|---|---|
| Connection refused on port 443 | The front door (`proxy`) isn't running, which happens if you named services in `docker compose up`. Run `docker compose up -d` in `deploy/`, then check `docker compose ps` |
| `NET::ERR_CERT_AUTHORITY_INVALID` | Root not imported, imported from an older PKI build, or browser not fully restarted since importing. **Linux:** imported into the system store or the wrong NSS DB (Snap/Flatpak) instead of the browser's NSS DB |
| `NET::ERR_CERT_COMMON_NAME_INVALID` | Using a hostname other than `drm.local` / `localhost` / `127.0.0.1` |
| No certificate prompt at all | You're on `:3000` (plain HTTP, no mTLS), no `.p12` imported (into the right store/DB), or the browser is reusing an earlier choice (see [Switching identities](/install/pki-clients#switching-identities)) |
| `pk12util: PKCS12 decode ... failed` (Linux) | Wrong password (it's `drm-dev`), or a very old NSS that can't read OpenSSL 3's AES/PBKDF2 PKCS#12. Update `libnss3-tools` / `nss-tools` |
| Everyone gets `401` after some days with `trust-sync` | It can't reach the PKI and a CRL ran out: `docker compose logs trust-sync` |
| `401 client certificate required` | No cert was sent: the prompt was canceled, or the CLI command has no `--cert` |
| `401 client certificate not trusted: ...` | Cert is from an older PKI build than the one the server loaded |
| `401 client certificate not enrolled` | DB not seeded since the last PKI rebuild |
| `401 client certificate revoked` | Expected for mallory. For anyone else, the CRL on disk lists their serial: the server rereads the CRL on change (no restart needed), so check the person in the certificate portal (or `testkit user add <email>`) |
| Connection works but DevTools shows `X25519`, not `X25519MLKEM768` | Old browser version, or a client-side OpenSSL < 3.5 |
| `s_client` can't connect from Docker (Linux) | `host.docker.internal` doesn't exist by default on Linux. Use `--network host` + `localhost` as shown in [command-line checks](/install/pki-clients#openssl-s_client) |
| Permission denied deleting/rebuilding `out/` (Linux) | `make-pki.sh` ran as root. `sudo rm -rf pki/out`, then rebuild |
