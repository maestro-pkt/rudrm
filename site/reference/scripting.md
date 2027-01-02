# Scripts

Your own scripts and editors can send content into RUDRM and see who has read it. They sign in the way your browser does, with your **client certificate**: there is no API key and no password for the server.

The routes are described in OpenAPI 3.1 at `GET /api/openapi.json`; open `/api-docs` on your server to read and try them. Working examples are in `examples/integration/`:

| Script        | Does                                     |
| ------------- | ---------------------------------------- |
| `send.py`     | Sends a text file, held, to one person.  |
| `readers.mjs` | Lists your items and who has read each.  |
| `check.sh`    | Asks whether people can be sent content. |

## What your tools need

- **OpenSSL 3.5 or later.** The server accepts only the post-quantum key exchange `X25519MLKEM768`. Node 24.7 or later has it built in; Python and curl must be built against it. The TLS that Windows provides (and the `curl` shipped with Windows, PowerShell and .NET on Windows) can't connect.
- **Your certificate and key**: the `.p12` file and password you got with your certificate. Node and curl read it directly. For Python, make a PEM file, and give it a new passphrase when asked:

```sh
openssl pkcs12 -in me.p12 -out me.pem
chmod 600 me.pem
```

- Send bodies as `application/json`, and no `Origin` header.

## Keep the key safe

Whoever has the file and its password **is you**: they can send content as you, change who gets it, and open what was sent to you. Keep it readable only by you, don't put it in a repository or a shared folder, and don't write the password into the script. If it leaks, ask an administrator to revoke the certificate.

## Good habits

- Check people first with `POST /api/recipients/check`.
- To send to the same people often, keep them in a group (`/api/groups`, or **Groups** in the console) and address `{ "groupId": ... }`. Read `skipped` in the reply.
- Give each item an `externalRef`, so a script run twice makes one item.
- Send with `hold: true` when a person should look before anyone can open it.
- To correct something already sent, replace it (`PUT /api/content/:id/body`) instead of sending a second item. It ends every open copy; see [the API](/reference/api#replacing-content).
- Honor `Retry-After` on a 429. Creating is limited to 10 at once and 20 a minute.
