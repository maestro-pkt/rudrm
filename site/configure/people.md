# Add and remove people

How an admin gives someone access to RUDRM, and takes it away again. You need:

- the admin console (alice is the admin after a seed);
- the CA machine, meaning a checkout of this repo with `pki/out/` built by `make-pki.sh`, and
  Docker.

In this test setup both are the same machine. The PKI scripts run in the `alpine/openssl`
container, so nothing beyond Docker is needed on the host.

## Why there are two halves

The console creates the account. The CA issues the certificate. The server never holds a CA private
key, so a compromised server can't mint a certificate for anyone. The server checks every
certificate you enroll against the CA certificate and its CRL, but it can't create one. The cost is a
second step: you run a script on the CA machine and upload its output in the console.

Every person also gets a **user number**: seven random digits, unique, assigned when the account is
created and never changed. People can read it in the console and in the recipient picker. It isn't a
secret and nothing signs in with it.

## Add a person

1. In the console, open **Admin**, then **People**, then **Add person…**. Enter their email and
   display name and choose their roles: **Can create**, **Can receive**, **Admin**. The email
   becomes the name on their certificate, so it may use only letters, digits and `. _ + -`.

   Select **Add person**. The console creates the account, shows its user number, and opens
   **Enroll a certificate**. Keep that dialog open.

2. On the CA machine, from the repo root, issue the certificate with the command the dialog shows:

   ```powershell
   .\pki\user-pki.ps1 add dave@rudrm.test
   ```

   From Git Bash or Linux, run the script in the container directly:

   ```sh
   cd pki
   MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd):/pki" -e HOME=/tmp --entrypoint sh \
     alpine/openssl:latest /pki/user-pki.sh add dave@rudrm.test
   ```

   It prints the serial, the SHA-256 fingerprint, the expiry, and a one-time password. It writes
   three files to `pki/out/classical/users/`:

   | File                  | What it is                                                     | Who gets it                                      |
   | --------------------- | -------------------------------------------------------------- | ------------------------------------------------ |
   | `dave@rudrm.test.crt` | the certificate (public)                                       | you enroll it in the console                      |
   | `dave@rudrm.test.p12` | key + certificate + chain, encrypted with the printed password | the person                                       |
   | `dave@rudrm.test.key` | the private key, unencrypted                                   | no one; delete it once the person has the `.p12` |

   The certificate is ECDSA P-384, client authentication only, valid for 825 days. Pass
   `-Days N` (or `--days N` to the `.sh`) for less. To choose the `.p12` password, set
   `$env:P12_PASSWORD` first. The script refuses to issue a second certificate while the person
   still has a valid one. To replace one, see [Replace a certificate](#replace-a-certificate).

3. Back in the dialog, choose the `.crt` file, or paste its contents, and select **Enroll
   certificate**. The console refuses:
   - a file with a private key in it;
   - a certificate from another CA;
   - a certificate for a different email;
   - an expired or revoked certificate;
   - a certificate that's already enrolled.

   If you closed the dialog, the person's row has **Enroll certificate…**.

4. Give the person the `.p12`, and send the password by a different channel. They import it
   themselves. Nothing in this flow imports a certificate into any browser. On Windows:

   ```powershell
   Import-PfxCertificate -FilePath .\dave@rudrm.test.p12 -CertStoreLocation Cert:\CurrentUser\My `
     -Password (Read-Host -AsSecureString "Password")
   ```

   Double-clicking the `.p12` does the same through a wizard. The browser also needs the test root
   trusted ([Use the test certificates](/install/pki-clients#2-trust-the-classical-root)). Then they restart the
   browser and choose their certificate when it asks.

Once the certificate is enrolled, the person can sign in. If **Can receive** is on, they appear in
step 3, **People**, of **New item**, and in **Share with**. The picker also finds them by user number.

## Remove a person

1. In **Admin**, then **People**, select **Remove…** on their row and confirm. At once:
   - the account is disabled, with every role off;
   - their user certificates and their devices are revoked in the database, so their next request
     gets a 401 and their devices can't attest;
   - every license they hold is revoked, and any viewer they have open is wiped (the SSE revoke
     push).

   Their content, the shares they made, and their audit history stay. The console then shows the
   command for the CA.

2. On the CA machine, revoke the certificate at the CA:

   ```powershell
   .\pki\user-pki.ps1 remove dave@rudrm.test
   ```

   This revokes every valid certificate issued for that email and reissues
   `pki/out/classical/intermediate/intermediate.crl`. It also deletes the person's `.key`, `.csr`
   and `.p12` from `pki/out`, and keeps the revoked `.crt` for the record.

3. No restart is needed: the server rereads the CRL when the file changes (checked at most
   every 2 s; see [Revocation and the CRL](/maintain/revocation-crl)). The database revocation
   from step 1 already locks the person out. The CRL makes the certificate fail anywhere else
   that trusts this CA, and in the server's TLS check if the database row is ever lost.

Removed and disabled people are hidden in **People**. Select **Show disabled and removed people**
to see them. **Enable** turns an account back on with its roles still off. It needs a new
certificate, issued and enrolled as in [Add a person](#add-a-person) steps 2 and 3.

## Replace a certificate

When a certificate is about to expire, or its `.p12` was lost:

1. Run `.\pki\user-pki.ps1 remove <email>`, then `.\pki\user-pki.ps1 add <email>`.
2. Enroll the new `.crt` from the person's row (**Enroll certificate…**). The account stays as it
   is. The old certificate stops working at the server within seconds: `remove` reissues the
   CRL and the server rereads it on change, so — like in [Remove a person](#remove-a-person)
   step 3 — no restart is needed.

## List what the CA has issued

```powershell
.\pki\user-pki.ps1 list
```

This prints each user certificate's state (`valid`, `revoked`, `expired`), serial, expiry and
subject, from the CA's own database (`pki/out/classical/intermediate/index.txt`).

## Limits

- **Rebuilding the PKI** (`make-pki.sh`) wipes `pki/out`, which destroys every certificate issued
  here, and starts serials again at 1000. Re-issue and re-enroll each person. If an old row in the
  database has the same serial, enrollment refuses with "left from an earlier PKI build". Reset the
  database, or delete that `certs` row, first.
- **The console trusts its admins.** An admin can enroll any certificate the CA issued for a
  person's email. The CA key is safe from the server, not from whoever runs the CA.
- **The `.key` file is unencrypted** until you delete it. The `.p12` is encrypted only by its
  password.
- **Revocation at the TLS layer is by CRL file, not OCSP.** The server rereads the CRL when it
  changes (at most every 2 s) and doesn't query OCSP per request (threat model T-08). Step 1
  of removal covers this server immediately; the reissued CRL covers anywhere else that
  trusts this CA.
- The API behind the console is `POST /api/admin/users`, `POST /api/admin/users/:id/certs` and
  `DELETE /api/admin/users/:id`. Their checks are tested by `tests/api/p8-users.test.ts`
  (P8-50 to P8-58), and the console steps by `tests/manual/creator-browser.mjs` (P8-31 to P8-34).

## Replacing a certificate

A person replaces their own, without an admin: signed in with the old one, they open
**My certificate** and add the new `.crt`. It must be for their email, from a trusted user CA,
and they can add one a day. The old one keeps working until it expires or is revoked. The first
certificate is still enrolled by an admin.
