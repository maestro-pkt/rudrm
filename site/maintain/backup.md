# Backup and restore

Content opens only if **three** things survive together. Back them up on a schedule and test a restore.

1. **Postgres.** It holds users, certificates, policies, licenses, the audit chain and each segment's wrapped key. Use point-in-time recovery.
2. **The object store bucket.** It holds the encrypted segments. Turn on versioning.
3. **The key store.** The KEK file, or the KMS or OpenBao behind it (and the HSM behind that). Without the KEK no segment key can be unwrapped, and without the database the keys' names are lost.

In the Compose stack, stop the stack and copy these directories under `DRM_DATA_DIR` (default
`deploy/data`) to **two separate places**:

| Backup | Directories |
| --- | --- |
| Data | `postgres_data`, `rustfs_data` |
| Keys | OpenBao: `openbao_data`, `openbao_init`. Eviden KMS: `kms_data`. File key: `server/.kms/kek.bin`, which is not in the data directory |

Don't copy the whole data directory as one backup: it holds the content and, with OpenBao or the KMS,
the keys that open it (`openbao_init` has the unseal key and root token).

::: danger
Keep the key store backup apart from the database backup, offline, and never in the same place. For OpenBao, back the init token up with the key store, not with the database.
:::

Also keep, outside any of these: the PKI (CA keys offline), `server/.env.keys`, and the license-signing certificate.

## Test a restore

1. Restore the three into a scratch environment.
2. Run `npm run db:migrate` (it should do nothing).
3. Open an item as a recipient.
4. Run the audit verify: `GET /api/admin/audit/verify` as an administrator. It walks the hash chain and names the first bad row.

The details for each setup are in the [production setups](/install/production-hardware) and the [key backends](/install/key-backends).
