# Fleet device enrollment (part 1 of the Windows install package)

Status: **built and shipped (2026-12-14)** — fleet enrollment (`/api/enroll*`, migrations
0012–0014) is live code. The "draft, waiting for approval" framing and the part-2 sketch at
the end are the original design record; the part-2 form was superseded by
[single-installer-design](/history/single-installer-design). Live guidance:
[Enroll a device](/configure/devices). Date: 2026-12-14.

## Why

IT must be able to roll RUDRM out to many Windows PCs without touching each one. Today a device
takes five manual steps: run `enroll`, copy files off, issue a certificate with `device-pki.sh`,
call `POST /api/admin/devices`, then set the device id on the machine. Some users are local
administrators and will install it themselves; that must work too.

## Decided with the project owner

- IT deploys a per-machine MSI. Local administrators can also run it themselves.
- A machine proves it belongs to the company with its **machine certificate**. An **approval
  queue** is the fallback.
- **Any enrolled person** can use any enrolled PC. A device no longer belongs to a person.

## Goals

- A managed PC with a company machine certificate enrolls with no human step.
- Any other PC lands in a queue, and an admin approves it in the console.
- Admins can see, approve, reject and retire devices.
- Re-imaged, retired and no-longer-managed machines lose access without manual bookkeeping.

Non-goals: TPM attestation (EK chain, `TPM2_Certify`, PCR quote); enrolling user certificates;
non-Windows devices; the installer itself (part 2).

Anti-goals: a shared enrollment secret; a CA private key on the web server; anything a person
without admin rights can use to enrolla device.

## Approaches

**Proving the machine is the company's**

| Option                                    | For                  | Against                                                               |
| ----------------------------------------- | -------------------- | --------------------------------------------------------------------- |
| Machine certificate (**chosen**, primary) | No secret, no clicks | Needs AD CS or Intune certificates, and the server must trust that CA |
| Enrollment token in the MSI command line   | Works anywhere       | A leaked token enrolls any machine. Rejected                           |
| Approval queue (**chosen**, fallback)     | Simple, no secret    | A person has to approve; names can be faked                           |

**What the server keeps for a device**

| Option                                                     | For                                                                       | Against                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The public keys only, no device certificate (**proposed**) | No issuer service, no CA key online, no certificate renewal or device CRL | Changes plan.md's "device certs are ML-DSA-65 from the PQ CA" |
| A PQ CA certificate per device, from a new issuer service  | Keeps plan.md as written                                                  | A new service holding a CA key, plus renewal                  |

Why the first: device authentication is application-layer (rustls can't present ML-DSA client
certificates). The server verifies signatures with the public key in its own database, so a
device certificate adds nothing a database row doesn't. Signatures stay ML-DSA-65.

## Design

### Data

- `devices`: drop `user_id`. Add the ML-DSA public key (copied from the existing device rows in
  `certs`), hostname, method (`machine-cert` | `approval` | `seed`), machine identity (the DNS
  name from the machine certificate), `verified_at`, and `approved_by`.
- New `device_enrollments`: pending and rejected requests, kept apart from `devices` so that
  unauthenticated input never sits in the trusted table. Unapproved requests expire after 30 days.
- The device binding (`cnf["dev#S256"]`, attestation `cnf`) becomes the SHA-256 of the ML-DSA
  public key.

### Enrollment

1. The `RudrmDevice` service starts with a server address and no device id. It creates the keys as
   `enroll` does today (TPM ECDSA and sealing keys, sealed ML-DSA seed).
2. It asks for a nonce, then sends `POST /api/enroll`: both public keys, hostname, and ML-DSA and
   TPM signatures over the nonce and a digest of the request.
3. If the `MachineCertIssuer` setting names a certificate in `LocalMachine\My`, it adds that
   certificate chain and a signature from its key (CNG, key never exported).
4. The server enrolls at once if the chain reaches a configured company CA, the certificate has
   client-authentication use and a DNS name, it is in date and not revoked, and the signature
   verifies. Otherwise the request is queued, with the reason.
5. The service writes the device id. While queued, it checks again every few minutes, signing the
   check with its new keys.

A queued machine shows a short code derived from its public key (`rudrm-agent enrollstatus`, and
the tray). The console shows the same code, so the admin approves the right request.

Server settings: a folder of company CA certificates and their CRLs. The server reads the files
and fetches nothing. A missing or out-of-date CRL means queue, not enroll.

The endpoint is unauthenticated, so: rate limit per client address, a cap on pending requests,
size limits, single-use nonces.

### Lifecycle

- **Re-image:** a new enrollment with the same machine identity retires the old device.
- **Still managed?** A machine-certificate device signs with that certificate again every 30 days.
  After `DEVICE_REVERIFY_DAYS` (default 90) without it, the device is refused.
- **Retire:** a console action. Takes effect on the next request and revokes that device's
  licenses.
- **Queue-approved devices** have no re-check. The console shows when each was last seen.

### What changes because devices have no owner

- `utils/tier-e.ts` and `utils/lease-core.ts`: drop the "device belongs to the caller" checks. The
  attestation token names a device only. The license stays bound to the person's certificate, and
  each lease still needs that device's signature.
- `utils/device-auth.ts`: drop the "owner is active" check (threat model T-05). Every route that
  acts for a person already needs that person's certificate; tests must show a disabled person
  gets nothing.
- Removing a person no longer revokes any device.
- `POST /api/admin/devices`, `device-pki.sh` and `device-pki.ps1` are removed; the queue replaces
  them. The dev seed still creates device-01.

### Console and audit

Admin → Devices: pending requests (approve, reject, bulk), enrolled devices (retire), last seen.
Audit events: `device.enroll_requested`, `device.enrolled` (with method), `device.rejected`,
`device.retired`.

## Limits to document

- **The server can't tell a key is in a TPM.** A local administrator can use their machine
  certificate to enrolla software key and copy it elsewhere. Self-installers are local
  administrators. Tier E still doesn't resist the recipient who controls the PC (T-20).
- **Any person on any device:** a copied user certificate works for Tier E on any enrolled PC, and
  one stolen device key serves everyone until it is retired.

## Testing

- Vitest (`tests/api`): every accept and refuse path of `/api/enroll` with test machine CAs, the
  queue, retirement, re-image, re-verify expiry, shared-device Tier E and clips, disabled person.
- `cargo test`: request signing and machine-certificate selection.
- Test VM: silent enrollment with a certificate, and the queue without one.
- Update `docs/message-flows.html`, [threat model](/security/threat-model), [people and devices guide](/configure/people).

## Left to the builder

Route and column names, console layout, polling intervals, nonce reuse of the existing store.

## Part 2 (installer), decided so far; to be designed next

- One per-machine MSI with three choices: Tier D; plus Office; plus Tier E. `ADDLOCAL` for silent
  deployment, a setup screen for self-install that asks for the server address if not supplied.
- The browser extension stays, published to the Chrome and Edge stores. Open: its manifest only
  accepts `localhost:8443` and `drm.local:8443`, so it needs a way to learn each customer's server.
- The user certificate is imported in the person's own session, not by the installer.
