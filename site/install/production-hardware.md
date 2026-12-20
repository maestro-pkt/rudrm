# Production with an HSM, TPMs and an enterprise PKI

Use this setup when keys must stay in hardware and people's certificates come from the
organization's existing CA, such as AD CS, Intune Cloud PKI or FreeIPA. This page is the operator's
runbook, step by step. [PKI for production](/install/production-pki) explains why each piece goes
where it does; read it first if you haven't chosen your CA yet. Before you start, check
[what each setup still needs](/install/production-gaps): some parts of this setup are not built.

## Architecture

```mermaid
flowchart LR
  net["Internet / intranet"] -- "TCP passthrough" --> srv["Server host<br/>(1 process, :8443)"]
  srv --> pg[("Postgres<br/>private network, TLS, own credentials")]
  srv --> s3[("S3 bucket<br/>private endpoint, server-side encryption on")]
  srv -- "KMIP, mTLS" --> hsm["KMS (KMIP), keys in an HSM<br/>KEK + license-signing key"]
  srv -- "HTTP" --> crl["CRL / OCSP<br/>of each issuing CA"]
  pcs["Managed Windows PCs<br/>MSI: agent + add-ins + native host<br/>GPO / Intune policy, TPM-bound device key"] --> net
```

## Step 1: Prepare the PKI

| Piece                 | Source                                                                                                                     | Notes                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Server TLS cert       | Public CA (internet-facing) or enterprise web-server template                                                              | **Classical** ECDSA P-256/P-384. Browsers don't validate ML-DSA server certs. Automate renewal. |
| People's certificates | Enterprise CA with auto-enrolment (AD CS + GPO, Intune PKCS/SCEP, FreeIPA + certmonger)                                    | ECDSA P-384, Client Authentication EKU, subject CN or email SAN = the person's email            |
| PQ root               | **Offline**: air-gapped machine or HSM partition                                                                           | ML-DSA-65; used only to sign intermediates and its own CRL                                      |
| PQ issuing CA         | CA product or HSM with ML-DSA (EJBCA/Keyfactor, Thales Luna, Entrust nShield, Utimaco; check the vendor's current support) | Certifies the license-signing key                                                            |
| License-signing key   | **In the HSM**, non-exportable                                                                                             | Signs every license and clip grant; the most valuable key in the system                         |
| CRL / OCSP            | Served by the CA products at real CDP/AIA URLs                                                                             | Must be reachable from the server                                                               |

## Step 2: Change the code (not done yet)

| Change                                            | File                                                                        | What to do                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ~~KEK in the HSM (T-11)~~ **Built for KMIP**      | `server/server/utils/kms.ts`, `kmip.ts`                                     | `KMS_PROVIDER=kmip`: a KMIP server wraps the DEKs; put it in front of the HSM. `npm run kms:rewrap` moves existing content. See [Key backends](/install/key-backends). A direct PKCS#11 backend isn't built.                                                                                   |
| ~~License signing in the HSM~~ **Built for KMIP** | `server/server/utils/license-signer.ts`                                     | The KMS signs (ML-DSA-65); the server verifies against `LICENSE_SIGNING_CERT`. Your HSM must do ML-DSA for the key to be in hardware.                                                                                                                                                                          |
| Trusted issuers by config                         | `server/server/middleware/mtls.ts` (`hierarchyFor()`), `server.mjs` (`ca:`) | The issuer CNs of the test PKI are hard-coded. Read a list of trusted issuing CAs, matched by key ID or fingerprint, from configuration.                                                                                                                                                                       |
| People's cert enrolment                           | `server/server/utils/user-certs.ts`                                         | Checks against `classical/intermediate/intermediate.crt`. Point it at the enterprise issuers, or map certs to people by email SAN on first use. Auto-renewal changes the fingerprint, so add remapping or people get locked out at renewal.                                                                    |
| Revocation from the CA                            | `server/server/utils/crl.ts`                                                | Reads CRL files from `PKI_OUT`. Fetch from each issuer's CDP on a schedule, and/or query OCSP.                                                                                                                                                                                                                 |
| TPM key attestation (T-15)                        | `agent/src/enroll.rs`, `server/api/enrol/index.post.ts`                     | Keys are made in the TPM by the device service (ECDSA P-256 to sign, RSA to seal the ML-DSA seed, since **TPM 2.0 has no ML-DSA**), but enrolment trusts the administrator that they are. Verify the EK certificate chain and a key attestation claim at enrolment, and a PCR quote at attestation. Not built. |
| Signed agent binaries                             | `deploy/msi`                                                                | The MSI installs the `RudrmDevice` service and the per-user pipe server, but neither the exe nor the MSI is Authenticode-signed. Sign both with the organisation's certificate.                                                                                                                                |

## Step 3: Run the server

Don't use `deploy/docker-compose.yml` as it is. It builds at start-up, bind-mounts the source,
publishes Postgres and RustFS on every interface, and uses fixed passwords. Instead:

1. **Build an image once:** `npm ci && npm run build`, and an entrypoint that runs
   `node server.mjs`. Publish only 8443.
2. **Configuration.** It goes in the encrypted `server/.env` through `dotenvx set`, or in your
   orchestrator's secret store.

   | Variable                                                     | Value                                                                                                                   |
   | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
   | `DATABASE_URL`                                               | Postgres with its own user and `sslmode=require`                                                                        |
   | `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | A private bucket; turn on versioning and server-side encryption                                                         |
   | `PKI_OUT`                                                    | Directory holding the server cert/key and CA bundles, in the layout `server.mjs` expects (until step 2's config change) |
   | `PORT` / `HOST`                                              | 8443 / 0.0.0.0                                                                                                          |
   | `RATE_LIMIT_BURST`, `RATE_LIMIT_PER_MIN`                     | Defaults 60 / 120 per cert and route group                                                                              |
   | `KMS_PROVIDER`                                               | `kmip` ([Key backends](/install/key-backends))                                                          |
   | `KMIP_URL`, `KMIP_CLIENT_CERT`, `KMIP_CLIENT_KEY`, `KMIP_CA` | The KMS, and the server's certificate for it                                                                            |
   | `KMIP_KEK_ID`, `KMIP_LICENSE_KEY_ID`, `LICENSE_SIGNING_CERT` | The two key ids, and the signing key's certificate from your PQ CA                                                      |
   | `KMS_KEK_PATH`                                               | Only while content wrapped by the old file KEK remains; remove it after `npm run kms:rewrap`                            |

   Don't set `TLS_ALLOW_CLASSICAL_KEX`. It's for debugging only.

3. **Schema:** `npm run db:migrate` as a release step, before the new version starts.
4. **First admin:** `db:seed` loads the _test_ people, so don't run it in production. Insert the
   first admin user and their certificate fingerprint once, by SQL or a one-off script that
   calls `insertUserWithNumber()`. Add everyone else under Admin → People.
5. **Single replica**, restarted by the orchestrator on failure. Health check: a TCP check on
   8443, or the log line `RUDRM listening`.

## Step 4: Install the endpoints

1. Install the MSI with the server and CA bundle (`deploy/msi/README.md`).
2. Enroll each PC's device ([Enroll a device](/configure/devices)). Nobody runs a command: the
   device service makes its keys in the TPM and asks the server to enroll them. A valid company
   machine certificate admits the PC at once; any other PC waits for approval under Admin → Devices.
3. Push `deploy/policy`:
   - the ADMX for agent settings;
   - `browser-policy.ps1` for the Chrome/Edge lockdown;
   - `ExtensionInstallForcelist` for the helper extension;
   - `AutoSelectCertificateForUrls` so people's certs are chosen without a prompt.
4. Sign the add-ins with a real code-signing certificate, and push it to Trusted Publishers.

## Step 5: Operate

| Task                           | How                                                                                                                                                                                                                                                        |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a person                   | The enterprise CA issues the cert (auto-enrolment). The admin adds the person and enrols the cert under Admin → People, or the mapping does it on first use (step 2).                                                                                      |
| Remove a person                | Admin → People → Remove (disables them, revokes their certs, devices and licenses in the database). Also revoke the cert at the CA.                                                                                                                        |
| Lost or stolen PC              | Retire the device under Admin → Devices. It can no longer attest or lease, and its licenses are revoked at once. If it had a company machine certificate, revoke that at your CA too.                                                                                                                                          |
| Rotate the license-signing key | Create a new key in the KMS, issue its cert from the PQ CA, set `KMIP_LICENSE_KEY_ID` and `LICENSE_SIGNING_CERT`, restart. The server verifies against the current cert only, so licenses signed by the old key stop verifying and clients fetch new ones. |
| Rotate the KEK                 | Create a new key in the KMS and set `KMIP_KEK_ID`. Old DEKs keep opening (each records its key id); `npm run kms:rewrap -- --all` moves them, then retire the old key.                                                                                     |
| Check the audit chain          | Admin → Audit log, or `GET /api/admin/audit/verify`                                                                                                                                                                                                        |
| Back up                        | Postgres (PITR), the bucket (versioned), the HSM (vendor backup or a second HSM in the same security domain). All three restore together.                                                                                                                  |
| Upgrade                        | Build the image → `db:migrate` → replace the single replica. Open viewers reconnect and renew.                                                                                                                                                             |

---
