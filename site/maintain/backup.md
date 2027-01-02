# Backup and restore

Content opens only if **three** things survive together. Back them up on a schedule and test a restore.

1. **Postgres.** It holds users, certificates, policies, licenses, the audit chain and each segment's wrapped key. Use point-in-time recovery.
2. **The object store bucket.** It holds the encrypted segments. Turn on versioning.
3. **The key store.** The KEK file, or the KMS or OpenBao behind it (and the HSM behind that). Without the KEK no segment key can be unwrapped, and without the database the keys' names are lost.

In the Compose stack, stop the stack and copy these directories under `DRM_DATA_DIR` (default
`deploy/data`) to **two separate places**:

| Backup | Directories                                                                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data   | `postgres_data`, `rustfs_data`, and with OpenBao `openbao_data`                                                                                                                             |
| Keys   | OpenBao: the whole `RUDRM_KEYS_DIR` folder (default `deploy/keys`). Eviden KMS: `kms_data`. File key: `server/.kms/kek.bin`. The keys folder and the file key are not in the data directory |

With OpenBao, a copy of the data directory can't be opened without `openbao/unseal/unseal.key` from the
keys folder. Lose that file and nothing opens it, the recovery key included. With the Eviden KMS, don't
copy the whole data directory as one backup: it holds the content and the keys that open it.

Backups made before OpenBao's unseal key moved out of the data directory (2026-12-23) contain the old
key in `openbao_init`. Delete them once you have a new backup.

::: danger
Keep the key store backup apart from the database backup, offline, and never in the same place.
:::

Also keep, outside any of these: the PKI (CA keys offline), `server/.env.keys`, and the license-signing certificate.

## Test a restore

1. Restore the three into a scratch environment.
2. Run `docker compose run --rm migrate` (it should do nothing). If only the database or only OpenBao was
   restored, their passwords differ; restart the server and it has OpenBao set a new one.
3. Open an item as a recipient.
4. Run the audit verify: `GET /api/admin/audit/verify` as an administrator. It walks the hash chain and names the first bad row.

The details for each setup are in the [production setups](/install/production-hardware) and the [key backends](/install/key-backends).
