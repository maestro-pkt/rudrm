# Key backends (KEK and license signing)

The two most valuable keys in RUDRM are the **KEK**, which wraps every segment's DEK, and the
**license-signing key**, which signs licenses, clip grants and attestation tokens. One setting
picks where both live:

| `KMS_PROVIDER`                             | KEK                                                                                                      | License-signing key                                                                                                                                           | Use it for                                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `file` (unset; not offered by `setup.ps1`) | `server/.kms/kek.bin` (`KMS_KEK_PATH`), made on first use                                                | `pki/out/pq/license/license-signing.key`, in the server's memory                                                                                              | Development                                                                                   |
| `kmip`                                     | A non-exportable AES-256 key in a KMIP 2.1 server (`KMIP_KEK_ID`, default `rudrm-kek`)                   | A non-exportable ML-DSA-87 key in the same server (`KMIP_LICENSE_KEY_ID`, default `rudrm-license-87`), certified by the PQ intermediate (`KMIP_LICENSE_CERT`) | Testing the move to an enterprise KMS or HSM; KMIP is what Thales, Entrust and Fortanix speak |
| `openbao`                                  | A non-exportable `aes256-gcm96` key in OpenBao's Transit engine (`OPENBAO_KEK_KEY`, default `rudrm-kek`) | A non-exportable `mldsa-87` Transit key (`OPENBAO_LICENSE_KEY`, default `rudrm-license-87`), certified the same way (`OPENBAO_LICENSE_CERT`)                  | An open-source key server with no usage limits (MPL-2.0); Vault-style API                     |

`LICENSE_SIGNING_CERT` overrides the certificate path for either key server.
`LICENSE_SIGNER=file|kmip|openbao` overrides the provider for the signing key alone, for example a KMS
for the KEK while the signing key waits for an HSM with ML-DSA.

With `kmip` or `openbao`, the keys never reach the RUDRM server: it sends a DEK and gets it back
wrapped, and sends the bytes to sign and gets the signature back (`server/server/utils/kmip.ts`,
KMIP JSON over HTTPS; `openbao.ts`, OpenBao's Transit REST API; both over mTLS). Verification stays in the server, against the certificate, and every
signature the KMS returns is checked before it's used, so a key that doesn't match its
certificate fails the first request rather than a client later.

## Which one?

- **Developing or testing RUDRM:** `file`. Nothing to set up.
- **Trying a key server on your machine:** `openbao` (open source, MPL-2.0) or `kmip` (Eviden KMS). Both
  run in Compose below. They use the local test PKI, so start from `deploy/local-openbao.env` or
  `deploy/local-kms.env` ([Pick a scenario file](/configure/settings#pick-a-scenario-file)).
- **Real use:** an enterprise KMS, HSM or your own OpenBao, reached with the `KMIP_*` or `OPENBAO_*`
  settings in `deploy/production.env`. See [Moving to an enterprise KMS or HSM](#moving-to-an-enterprise-kms-or-hsm).

Whatever you choose, run `npm run kms:rewrap` before you switch away from a backend, or content
wrapped under it won't open. [Either key server](#either-key-server) has the details.

## Try it: Eviden KMS (profile `kms`)

[Eviden KMS](https://docs.cosmian.com/key_management_system/) (formerly Cosmian KMS) 5.30.0
stands in for an enterprise KMS. It speaks KMIP, does ML-DSA-87 signing, and can itself keep
keys in a PKCS#11 HSM.

```powershell
# from deploy/
$env:KMS_PROVIDER = "kmip"
docker compose --profile kms up -d
# then, from tests/: npm test   (P9-58 to P9-62 cover the backend)
```

The profile adds four services, none published to the host:

| Service                       | What it does                                                                                                                                                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kms-certs` (one-shot)        | Makes a CA for this link alone, issues the KMS's TLS certificate (`DNS:kms`) and the server's client certificate (`CN=rudrm-server`) from it, and destroys the CA's key (`deploy/kms/make-kms-certs.sh tls`). No certificate of your PKI is accepted on the link |
| `kms`                         | `ghcr.io/cosmian/kms:5.30.0`, SQLite in the `kms_data` directory under `DRM_DATA_DIR`. Accepts only client certificates from the link's CA; the certificate's CN is the KMS user, so the keys belong to `rudrm-server`                                           |
| `kms-init` (one-shot)         | Creates `rudrm-kek` and the `rudrm-license-87` key pair, both marked Sensitive (not exportable), and exports the public half (`deploy/kms/kms-init.sh`). Safe to rerun                                                                                           |
| `kms-license-cert` (one-shot) | Certifies that public key with the PQ intermediate (`make-kms-certs.sh license`). There's no CSR, because the private key can't leave the KMS to sign one                                                                                                        |

## Try it: OpenBao (profile `openbao`)

[OpenBao](https://openbao.org) is the Linux Foundation's MPL-2.0 fork of HashiCorp Vault. Its
Transit engine has ML-DSA-87 keys (`type=mldsa-87`), which sign plain ML-DSA-87 with an empty
context, so `node:crypto` verifies them unchanged (checked against 2.7.3).

```powershell
# from deploy/
$env:KMS_PROVIDER = "openbao"
docker compose --profile openbao up -d
```

| Service                           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openbao-certs` (one-shot)        | Same script as `kms-certs`, for `DNS:openbao`, into the `openbao_certs` directory under `DRM_DATA_DIR`                                                                                                                                                                                                                                                                                                                                                                                        |
| `openbao-keys` (one-shot)         | Makes the unseal key on first start, in `RUDRM_KEYS_DIR`                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `openbao`                         | `ghcr.io/openbao/openbao:2.7.3`, one-node raft storage in `openbao_data` (2.x has no `file` storage). TLS 1.3 only, and every client must present a certificate from the link's CA (`deploy/openbao/openbao.hcl`)                                                                                                                                                                                                                                                                             |
| `openbao-init` (one-shot)         | Initializes OpenBao on first start; creates `rudrm-kek` and `rudrm-license-87` (not exportable); enables certificate login with role `rudrm-server` (only that CN); writes a policy that allows encrypt and decrypt on the KEK and sign on the license key, nothing else, except the server's own database password, which OpenBao [changes daily](/configure/settings#database-and-object-store-passwords) (`deploy/openbao/openbao-init.sh`). Then it revokes the root token. Safe to rerun |
| `openbao-license-cert` (one-shot) | Certifies the license key's public half with the PQ intermediate                                                                                                                                                                                                                                                                                                                                                                                                                              |

The server logs in with its certificate and gets a one-hour token, renewed by logging in again.
P9-60 checks that the token can't export, read or reconfigure the keys, and that alice's
certificate, from another CA, can't log in.

The link's certificates last 90 days. The `-certs` jobs make new ones, with a new CA, when under
30 days remain; `deploy/renew-certs.sh` runs them and restarts both ends.

### OpenBao's own keys

OpenBao encrypts everything it stores and unseals itself at start with a key file. Two files live in
`RUDRM_KEYS_DIR` (default `deploy/keys`), outside the data directory:

| File                            | What it does                                                     | Where to keep it                                                                    |
| ------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `openbao/unseal/unseal.key`     | Opens OpenBao's storage at every start                           | It must stay there. Keep a backup apart from the data. **Without it nothing opens** |
| `openbao/recovery/recovery.key` | Makes a new root token while OpenBao runs. It can't open storage | Offline. Put it back only when `openbao-init` asks                                  |

No root token is kept. `openbao-init` needs a new one only when its configuration changes: after you
rebuild the PKI, or when a RUDRM version changes the setup. It makes one from `recovery.key`, uses it and
revokes it. OpenBao accepts that only from inside its own container's network.

This protects a copied data directory or backup. It doesn't protect a stolen server, which has both
folders. For that, production uses [an HSM](#an-hsm-for-the-unseal-key) or cloud KMS seal and three raft
nodes.

**Upgrading from a version that kept the unseal key in the data directory.** `setup.ps1` does it: it
copies OpenBao's data, moves it to the new key, restarts OpenBao, checks that content opens and deletes the
copy. By hand: stop the stack, copy `openbao_data` and `openbao_init` somewhere safe, run `docker compose
up -d`, then `docker compose restart openbao` and open an item. Delete the copy afterwards, and older
backups once you have a new one: they contain the old key.

### An HSM for the unseal key

RUDRM's OpenBao can unseal itself with a key held in an HSM, through PKCS#11, in place of `unseal.key`.
Two forms:

- **Simulated (SoftHSM2).** A software token, made on first start. It shows that RUDRM runs with an HSM and
  lets you rehearse the setup. It **protects no better than the key file**: token and PIN are files in
  `RUDRM_KEYS_DIR`.
- **External.** A hardware or network HSM, through the vendor's PKCS#11 library. **Tested only with SoftHSM
  standing in for the vendor, not with any hardware HSM.**

The HSM holds the unseal key only. The content-encryption key (`rudrm-kek`) and the license-signing key
stay in OpenBao's Transit engine: they are encrypted on disk by that seal, and are in OpenBao's memory while
it runs. Someone who takes the server while it can reach the HSM can still use them.

**Choose it when you create the instance.** `setup.ps1` asks only when there is no data yet. There is no way
to move an existing store to or from an HSM; OpenBao refuses to start if you try.

With `setup.ps1`, choose `openbao`, then the simulated or external HSM. For an external one, have ready:

| Asked                            | What it is                                                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Folder with the HSM client files | The vendor's Linux x86-64 PKCS#11 library, with its configuration and client certificates. Mounted read-only at `/hsm` |
| Library file                     | The `.so`, as a path inside that folder                                                                                |
| Token label                      | The token or partition on the HSM                                                                                      |
| Key label and kind               | A key you made on the HSM with its own tools: AES-256 (recommended), or RSA used with OAEP                             |
| PIN                              | Saved to `openbao/hsm/pin` in `RUDRM_KEYS_DIR`, never to `deploy/.env`                                                 |

If the library needs environment variables (to find its configuration, say), put them in an `hsm.env` file of
`VAR=value` lines in the same folder. A library that needs other system libraries needs them added to
`deploy/openbao/hsm/Dockerfile`, which is based on Debian (glibc). If it writes state or logs, point it at
`/tmp` or `/hsm-keys` (`openbao/hsm` in `RUDRM_KEYS_DIR`). The containers reach a network HSM
through the `keys` network.

By hand, for a new instance, in `deploy/.env` (start from `local-openbao.env`):

```sh
COMPOSE_FILE=docker-compose.yml,docker-compose.pki-local.yml,docker-compose.hsm.yml
HSM_MODE=softhsm            # or: external, with the lines below
#HSM_VENDOR_DIR=/srv/hsm-client
#HSM_LIB=/hsm/libvendor.so
#HSM_TOKEN_LABEL=rudrm
#HSM_KEY_LABEL=rudrm-unseal
#HSM_MECHANISM=CKM_AES_GCM  # or CKM_RSA_PKCS_OAEP
```

For `external`, also write the PIN, with no newline, to `openbao/hsm/pin` in `RUDRM_KEYS_DIR`. Then
`docker compose --profile openbao up -d --build`.

Back up `openbao/hsm` (SoftHSM: the token is the key) apart from the data, or the HSM's key by the vendor's
method. **Without the key nothing opens.** `openbao/recovery/recovery.key` works as above.

## Either key server

Clients get the signing certificate from `GET /api/license/signer`; with a key server it isn't
`pki/out/pq/license/license-signing.crt` any more.

**Switching providers.** `segments.wrapped_dek` (and `content.wrapped_mark_key`, for the hidden marks) records which backend wrapped each key
(`kmip:<key id>:...`, `openbao:<key name>:vault:v<n>:...`, or no prefix for the file KEK), and unwrapping follows that, not the
current setting. Content made before a switch keeps opening as long as the old backend is still
there. To move it, run `docker compose exec -T nuxt-mtls npm run kms:rewrap` (add `--content <id>` for one item, `--all` to redo every row after a KEK rotation). The ciphertext in the object
store doesn't change. Going back to `file` works the same way: run the rewrap with
`KMS_PROVIDER=file` **before** stopping the key server, or every item made under it stops
opening. The rewrap also moves content directly between `kmip` and `openbao`, as long as both
are up.
Licenses already issued were signed by the old key and stop verifying; viewers just ask for a new
one.

**Dev only in the `kms` profile:**

- The link's certificates can't be revoked. Its CA's key is destroyed when they are made, so
  nothing else can be issued for the link; to replace them, delete the `kms_certs` or
  `openbao_certs` directory and run the `-certs` job again.
- The KMS stores its objects in SQLite without its own KEK, and its audit log is off.
- Its license is BSL 1.1: production use is free up to 2 vCPUs. Check the terms before
  bundling it.

## Moving to an enterprise KMS or HSM

| Target                                                       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another KMIP server with the JSON binding                    | `KMIP_URL`, the client certificate and CA, and the key ids. Create the two keys there (see `kms-init.sh` for the attributes), certify the public key with your PQ CA, set `LICENSE_SIGNING_CERT`                                                                                                                                                                                                                                                   |
| A KMIP server with the binary binding only (port 5696, TTLV) | `kmip.ts` needs a TTLV encoder. Its four calls (Encrypt, Decrypt, Sign, and the error format) are the whole surface                                                                                                                                                                                                                                                                                                                                |
| A PKCS#11 HSM                                                | Put Eviden KMS in front of it (`--hsm-model`, `--hsm-slot`, `--hsm-password`; keys are addressed as `hsm::<slot>::<label>`), so RUDRM still speaks KMIP. Eviden's docs list AES-GCM on HSM keys but not ML-DSA signing, so check the HSM's ML-DSA support and keep `LICENSE_SIGNER=kmip` on a KMS-held key until it has it. The official image doesn't include the SoftHSM2 library, so a SoftHSM2 test needs an image that adds it. Not tried yet |
| HashiCorp Vault                                              | The Transit API is the same as OpenBao's (`OPENBAO_ADDR` and friends), but check that your Vault edition has ML-DSA keys; if not, use it for the KEK only and keep `LICENSE_SIGNER` elsewhere                                                                                                                                                                                                                                                      |
| An HSM behind OpenBao                                        | An HSM can hold OpenBao's unseal key (check which auto-unseal types your version has); the Transit keys themselves still live in OpenBao's storage, encrypted under it. For keys inside the HSM, put a KMIP server in front of it (row above). Not tried                                                                                                                                                                                           |
| A cloud KMS (AWS, Azure, GCP)                                | No KMIP: a new backend in `kms.ts`/`license-signer.ts` with the same two functions each. Check ML-DSA support per provider                                                                                                                                                                                                                                                                                                                         |

A direct PKCS#11 backend in the server isn't built: it needs a native Node addon, and the KMS
already speaks PKCS#11 to HSMs.

---
