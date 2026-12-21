# Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Every request is 401 "client certificate not enrolled" | The PKI was rebuilt, so fingerprints changed. Re-run `npm run db:seed`, then restart `nuxt-mtls`. |
| The browser never offers a certificate | It was started before the certificate was imported. Close every browser window and reopen. |
| 401 right after revoking a certificate | Expected. The server rereads the CRL when the file changes, within a few seconds. |
| A person can't be found by the picker | The person is disabled, or is not allowed to receive. Check **Admin → People**. |
| 429 Too Many Requests | The caller hit `RATE_LIMIT_BURST` or `RATE_LIMIT_PER_MIN`. See [Server settings](/configure/settings). |
| `db:migrate` can't connect from the host | Postgres isn't published. Run it with `docker compose exec -T nuxt-mtls npm run db:migrate`. |
| `docker compose` fails to bind a port on Windows | Windows can reserve ranges. Check `netsh int ipv4 show excludedportrange protocol=tcp`; `POSTGRES_HOST_PORT` moves Postgres in the debug override. |
| Items made under KMS or OpenBao won't open after stopping it | Run `KMS_PROVIDER=file npm run kms:rewrap` **before** stopping that backend. See [Key backends](/install/key-backends). |
| OpenBao is sealed after a restart | Run `up` again so `openbao-init` unseals it. |
| The audit check reports a break | A row was edited, or concurrent appends forked the chain. The report names the row. See [Logs and audit events](/monitor/logs-and-audit). |
| Tier E item shows "opens in the protected viewer" | The extension or agent isn't installed or the device isn't enrolled. See [Install on a Windows PC](/install/windows-msi). |
| Protected viewer: "this PC hasn't finished enrolling yet…" | Enrolment is pull-based: the device service re-asks the server every 5 minutes, so an approval takes effect on the PC up to 5 minutes later, with no restart needed. Restart the `RudrmDevice` service to check immediately. If it has not been approved yet, approve the tray code under **Admin → Devices**. See [Enroll a device](/configure/devices). |
