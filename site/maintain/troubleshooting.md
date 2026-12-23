# Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Every request is 401 "client certificate not enrolled" | The PKI was rebuilt, so fingerprints changed. Re-run `npm run db:seed`, then restart `nuxt-mtls`. |
| The browser never offers a certificate | It was started before the certificate was imported. Close every browser window and reopen. |
| 401 right after revoking a certificate | Expected. The server rereads the CRL when the file changes, within a few seconds. |
| A person can't be found by the picker | The person is disabled, or is not allowed to receive. Check **Admin → People**. |
| 429 Too Many Requests | The caller hit `RATE_LIMIT_BURST` or `RATE_LIMIT_PER_MIN`. See [Server settings](/configure/settings). |
| `db:migrate` can't connect from the host | Postgres isn't published. Run it with `docker compose run --rm migrate`. |
| `docker compose` fails to bind a port on Windows | Windows can reserve ranges. Check `netsh int ipv4 show excludedportrange protocol=tcp`; `POSTGRES_HOST_PORT` moves Postgres in the debug override. |
| Items made under KMS or OpenBao won't open after stopping it | Run `KMS_PROVIDER=file npm run kms:rewrap` **before** stopping that backend. See [Key backends](/install/key-backends). |
| OpenBao stays sealed, or `openbao-keys` says the unseal key is missing | `RUDRM_KEYS_DIR` in `deploy/.env` points to the wrong folder, or `openbao/unseal/unseal.key` there isn't the one this data was made with. Restore it from your backup of the keys. |
| The server can't open database connections and OpenBao is down | With OpenBao, the server's database password comes from it. Start OpenBao; the server recovers by itself. |
| `openbao-init` asks for `recovery.key` | Put it back in `openbao/recovery` in `RUDRM_KEYS_DIR`, run `docker compose up -d`, then take it offline again. |
| The audit check reports a break | A row was edited, or concurrent appends forked the chain. The report names the row. See [Logs and audit events](/monitor/logs-and-audit). |
| Tier E item shows "opens in the protected viewer" | The extension or agent isn't installed or the device isn't enrolled. See [Install on a Windows PC](/install/windows-msi). |
| Protected viewer: "This PC hasn't been approved to open protected items yet" | The dialog names this PC's enrollment status. If it still needs approval, an administrator approves it under **Admin → Devices** using the code in the dialog or the agent tray menu. Approval is pull-based: the PC notices on its own within 5 minutes, with no restart needed; restarting its `RudrmDevice` service makes it check now. See [Enroll a device](/configure/devices). |
