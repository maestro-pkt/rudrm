# Production with SoftHSM, file keys and a local PKI

Use this setup for a pilot, a lab, or a small deployment without HSM hardware or an enterprise
CA. It's honest about one thing: **a software "HSM" or "TPM" is as strong as the host it runs
on.** It gives you the same interfaces as setup 2, so you can move to hardware later without code
changes. It doesn't give you hardware protection. Record that in your risk register.

## KEK and license signing: SoftHSM2

SoftHSM2 is a PKCS#11 token that stores keys encrypted on disk.

```sh
apt install softhsm2                                  # in the server image
softhsm2-util --init-token --free --label rudrm --so-pin <so-pin> --pin <user-pin>
# AES-256 KEK, non-extractable:
pkcs11-tool --module /usr/lib/softhsm/libsofthsm2.so --login --pin <user-pin> \
  --keygen --key-type AES:32 --label rudrm-kek --id 01 --sensitive
```

- RUDRM doesn't talk PKCS#11 itself. Run Eviden KMS with `--hsm-model softhsm2` in front of the
  token ([Key backends](/install/key-backends)); moving to a hardware HSM is then
  a KMS setting. The official KMS image lacks the SoftHSM2 library, and this hasn't been tried.
- SoftHSM2's ML-DSA support depends on the version (check `softhsm2-util --version` and the
  mechanism list). If it doesn't have ML-DSA, keep the license-signing key as an encrypted PEM
  (next point) until you have an HSM that does.
- Keep the token directory (`/var/lib/softhsm/tokens`) on its own volume.
- The user PIN is a secret: put it in the encrypted `.env` or the orchestrator's secret store.
- Back the token up with the database, never in the same place as the database backup.

**Without an HSM,** Eviden KMS on its own (profile `kms`, `KMS_PROVIDER=kmip`) still takes both
keys out of the server process and its backups. **If you use neither,** the minimum is the file
KEK with these controls:

- `KMS_KEK_PATH` on its own volume, readable only by the server's user (`0600`).
- Not inside the image and not inside the database backup.
- Its own backup, kept offline.

This is threat model T-11, still open for the file KEK. Say so in your risk register.

## Device keys: no TPM, or a TPM simulator

The agent keeps the device key in a TPM 2.0 (setup 2, step 2). A machine without one makes a key
in a file by itself and waits for an administrator to approve it
([Enroll a device](/configure/devices)). For test machines there are two more ways:

- **File key you provide (test machines only):**
  - Pass the MSI's `DEVICEID` and `DEVICEKEY` properties (see
    [Windows install](/install/windows-msi)); the device service then reads that PEM file
    instead of making its own keys, and still enrolls itself (fleet enrollment made the MSI
    properties unnecessary on real PCs — this path exists for the dev harness).
  - Keep the key under `C:\ProgramData\RUDRM\` with an ACL for SYSTEM only: the
    `RudrmDevice` service is what reads it.
  - Turn on BitLocker, so a stolen disk doesn't hand over the key.

  Copying the file copies the device (T-15). Retire a lost device under Admin → Devices
  quickly, and leave `DEVICE_REQUIRE_TPM` unset.

- **TPM simulator (for developing the TPM code):**
  - Microsoft's TPM 2.0 reference simulator, or `swtpm` on Linux, lets you build and test TPM
    sealing without hardware.
  - It's a test tool. Don't run it on production endpoints: its "TPM" state is an ordinary
    file.

## Local PKI, run properly

`pki/make-pki.sh` is **not** for production: it wipes and recreates every CA on each run, and
leaves every key unencrypted on disk. For a local PKI:

1. **Generate the hierarchies once** on an offline machine. You can adapt `make-pki.sh` and
   `openssl-ca.cnf` there, with OpenSSL ≥ 3.5 in `alpine/openssl`. Set real CRL/OCSP URLs (not
   `drm.local`), and encrypt each CA key with a passphrase (`-aes256`).
2. **Keep the two roots offline.** Copy only the intermediates' keys to the machine that issues
   certificates. That machine is the CA host, not the server: the server holds no CA key, as in
   dev.
3. **Issue and revoke people** on the CA host with `pki/user-pki.sh` or `user-pki.ps1`. These
   work against the classical intermediate. Copy the new CRL to the server's `PKI_OUT`; the
   server picks up changes in about 2 seconds. Enroll the `.crt` under Admin → People
   ([people and devices guide](/configure/people)).
4. **Use a CA product for the classical side**, if you want auto-enrollment and ACME. step-ca or
   EJBCA Community can be the classical hierarchy: point `mtls.ts` and `user-certs.ts` at it
   (setup 2, step 2). Keep the PQ hierarchy on OpenSSL 3.5 until your CA product signs ML-DSA.
5. **Serve the CRLs** over HTTP. Run OCSP with `openssl ocsp`, as the compose `ocsp-*` services
   do, but behind real DNS.
6. **Server TLS:** Let's Encrypt if the server is reachable from the internet, otherwise your
   local classical CA. Distribute its root by GPO, Intune or configuration management, never by
   asking people to import it.

## Run it

Run the server as in [the hardware setup, steps 3 to 5](/install/production-hardware), with these differences:

- **Docker Compose on one host is acceptable here.** The main compose file already publishes
  only the front door (`PROXY_BIND`/`PROXY_HOST_PORT`) and OpenSearch Dashboards (loopback). Never use `docker-compose.debug.yml` in production. Use a
  production override that:
  - stops the plain-HTTP dev server (`nuxt`);
  - sets your own passwords;
  - drops the source bind mounts;
  - runs a prebuilt image.

  For example (not tested yet):

  ```yaml
  # deploy/docker-compose.prod.yml  (docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d)
  services:
    postgres:
      environment: { POSTGRES_PASSWORD_FILE: /run/secrets/pg_password }
    nuxt:
      profiles: ['dev-only'] # don't start the plain-HTTP dev server
    nuxt-mtls:
      image: rudrm-server:1.0 # built once from server/Dockerfile + npm run build
      command: ['node', 'server.mjs']
      volumes: !override
        - /srv/rudrm/pki:/pki:ro # server cert/key, CA bundles, current CRLs; no CA keys
        - /srv/rudrm/kms:/kms # KEK file or SoftHSM token, own backup
      environment:
        PKI_OUT: /pki
        KMS_KEK_PATH: /kms/kek.bin
  ```

- **Firewall the host.** Only the front door (443, or your `PROXY_HOST_PORT`) is open from outside, and 80 if you serve CRLs from it.
  OpenSearch Dashboards stays on loopback, or behind your SSO; the metrics port (9464) is never published.
- **Back up three things together:** the Postgres and RustFS data, and the KEK: the
  file, or the KMS's own backup (and the HSM's, behind it). Test a restore: content opens only if all three match.

---
