# Adding and removing people

How an admin gives someone access to RUDRM, and takes it away again. You need:

- the admin console (alice is the admin after a seed);
- the CA machine, meaning a checkout of this repo with `pki/out/` built by `make-pki.sh`, and
  Docker.

In this test setup both are the same machine. The PKI scripts run in the `alpine/openssl`
container, so nothing beyond Docker is needed on the host.

## Why there are two halves

The console creates the account. The CA issues the certificate. The server never holds a CA private
key, so a compromised server can't mint a certificate for anyone. The server checks every
certificate you enrol against the CA certificate and its CRL, but it can't create one. The cost is a
second step: you run a script on the CA machine and upload its output in the console.

Every person also gets a **user number**: seven random digits, unique, assigned when the account is
created and never changed. People can read it in the console and in the recipient picker. It isn't a
secret and nothing signs in with it.

## Add a person

1. In the console, open **Admin**, then **People**, then **Add person…**. Enter their email and
   display name and choose their roles: **Can create**, **Can receive**, **Admin**. The email
   becomes the name on their certificate, so it may use only letters, digits and `. _ + -`.

   Select **Add person**. The console creates the account, shows its user number, and opens
   **Enrol a certificate**. Keep that dialog open.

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

   | File | What it is | Who gets it |
   |---|---|---|
   | `dave@rudrm.test.crt` | the certificate (public) | you enrol it in the console |
   | `dave@rudrm.test.p12` | key + certificate + chain, encrypted with the printed password | the person |
   | `dave@rudrm.test.key` | the private key, unencrypted | no one; delete it once the person has the `.p12` |

   The certificate is ECDSA P-384, client authentication only, valid for 825 days. Pass
   `-Days N` (or `--days N` to the `.sh`) for less. To choose the `.p12` password, set
   `$env:P12_PASSWORD` first. The script refuses to issue a second certificate while the person
   still has a valid one. To replace one, see [Replace a certificate](#replace-a-certificate).

3. Back in the dialog, choose the `.crt` file, or paste its contents, and select **Enrol
   certificate**. The console refuses:

   - a file with a private key in it;
   - a certificate from another CA;
   - a certificate for a different email;
   - an expired or revoked certificate;
   - a certificate that's already enrolled.

   If you closed the dialog, the person's row has **Enrol certificate…**.

4. Give the person the `.p12`, and send the password by a different channel. They import it
   themselves. Nothing in this flow imports a certificate into any browser. On Windows:

   ```powershell
   Import-PfxCertificate -FilePath .\dave@rudrm.test.p12 -CertStoreLocation Cert:\CurrentUser\My `
     -Password (Read-Host -AsSecureString "Password")
   ```

   Double-clicking the `.p12` does the same through a wizard. The browser also needs the test root
   trusted ([`pki/README.md`](../pki/README.md), "Trust the classical root"). Then they restart the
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

3. Restart the server so it loads the new CRL:
   `docker compose --profile pki restart nuxt-mtls ocsp-classical`. The database revocation from
   step 1 already locks the person out. The CRL makes the certificate fail anywhere else that trusts
   this CA, and in the server's TLS check if the database row is ever lost.

Removed and disabled people are hidden in **People**. Select **Show disabled and removed people**
to see them. **Enable** turns an account back on with its roles still off. It needs a new
certificate, issued and enrolled as in [Add a person](#add-a-person) steps 2 and 3.

## Replace a certificate

When a certificate is about to expire, or its `.p12` was lost:

1. Run `.\pki\user-pki.ps1 remove <email>`, then `.\pki\user-pki.ps1 add <email>`.
2. Enrol the new `.crt` from the person's row (**Enrol certificate…**). The account stays as it
   is. The old certificate stops working at the server only after the restart in
   [Remove a person](#remove-a-person) step 3, since the console has no per-certificate revoke yet.

## List what the CA has issued

```powershell
.\pki\user-pki.ps1 list
```

This prints each user certificate's state (`valid`, `revoked`, `expired`), serial, expiry and
subject, from the CA's own database (`pki/out/classical/intermediate/index.txt`).

## Limits

- **Rebuilding the PKI** (`make-pki.sh`) wipes `pki/out`, which destroys every certificate issued
  here, and starts serials again at 1000. Re-issue and re-enrol each person. If an old row in the
  database has the same serial, enrolment refuses with "left from an earlier PKI build". Reset the
  database, or delete that `certs` row, first.
- **The console trusts its admins.** An admin can enrol any certificate the CA issued for a
  person's email. The CA key is safe from the server, not from whoever runs the CA.
- **The `.key` file is unencrypted** until you delete it. The `.p12` is encrypted only by its
  password.
- **No live revocation at the TLS layer.** The server reads the CRL at start-up and doesn't query
  OCSP (threat model T-08). Step 1 of removal covers this server; the restart covers the rest.
- The API behind the console is `POST /api/admin/users`, `POST /api/admin/users/:id/certs` and
  `DELETE /api/admin/users/:id`. Their checks are tested by `tests/api/p8-users.test.ts`
  (P8-50 to P8-58), and the console steps by `tests/manual/creator-browser.mjs` (P8-31 to P8-34).

## Enrol a device (Tier E and Office clips)

Installing the agent on a PC (the MSI, `docs/installing.md`) comes first.

A device belongs to no one. Any enrolled person can use any enrolled device, and is proven by
their own certificate; the device is proven by its key. The machine needs a TPM 2.0 and the RUDRM
MSI. **Nobody runs a command on the machine.** The device service makes the key in the TPM the
first time it starts, asks the server to enrol it, and keeps asking until it is admitted. The
tray menu shows where it stands ("Device: Enrolled", "Waiting for approval. Code: AB12-CD34-EF56").

There are two ways in:

1. **A company machine certificate (nobody approves).** If your fleet already gets a certificate
   per PC (Intune SCEP or PKCS, AD CS auto-enrolment), RUDRM accepts it. The server needs your CA:

   - export the CA certificate (and any intermediates) as PEM into one folder as `*.crt`;
   - export its CRL as PEM into the same folder as `*.crl` (`certutil -urlcache` or the CDP
     address in the certificate; AD CS publishes it on a schedule). **Keep the CRL current:** an
     expired CRL sends every machine to the approval queue;
   - set `DEVICE_ENROL_CA_DIR` to that folder (`deploy/README.md`);
   - set `MachineCertIssuer` on the PCs to your CA's common name (Group Policy or Intune, the RUDRM
     ADMX; or the registry value under `HKLM\SOFTWARE\RUDRM\Agent`).

   The certificate needs the client-authentication purpose and a DNS name, and must be in the
   Local Computer personal store with a key the service (SYSTEM) can use. The DNS name is the
   machine's identity: enrolling a new key under the same name (a re-image) retires the old device.
   Such a PC shows its certificate again every 30 days, and the server stops accepting it after
   90 days without one (`DEVICE_REVERIFY_DAYS`).

2. **The approval queue.** A PC with no usable certificate waits. **Admin → Devices** lists it with
   its name, a code and the key fingerprint. Check that the code matches the one on the machine
   (the tray menu, or `C:\ProgramData\RUDRM\enrolment.json`), tick it and choose **Approve
   selected**. The machine picks the answer up within 5 minutes. Several can be ticked at once.
   Requests that nobody decides expire after 30 days, and the queue holds 1000.

**Retiring a device.** **Admin → Devices → Retire…** ends it: it can't attest or lease, and every
license it holds is revoked. To enrol the machine again, delete
`C:\ProgramData\RUDRM\device\seed.sealed` and `device.json` and restart the `RudrmDevice` service.

**What this does not prove.** The server cannot tell that the keys really are in a TPM. A local
administrator with a valid company certificate could enrol a software key and copy it to another
PC, and anyone who can read an approval code off a machine could be tricked into approving the
wrong one. TPM attestation (an endorsement-key chain) would close the first and isn't built
(`docs/threat-model.md` T-15, T-23). Because a device has no owner, a copied person certificate
can be used for Tier E on any enrolled PC: that person's own certificate is still needed, and
the content must be addressed to them.
