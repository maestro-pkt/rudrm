# PKI for production: what to keep, what to replace

**Nothing under `out/` goes to production.** `make-pki.sh` itself doesn't either. It keeps
every CA key unencrypted on disk, root and intermediate are online at the same time, and each
run wipes the hierarchy. What carries over is the *shape*: two hierarchies (classical for
browsers, PQ for agents/devices/licenses), a server leaf that's always classical, client certs
mapped to users by fingerprint, and CRL + OCSP per issuer.

**Platform note:** Tier E (`rudrm-agent`, capture blocking, attestation) is Windows-only per
plan.md, so Linux endpoints can only ever be **Tier D** users. Linux needs browser client
certs and trust distribution, but never a device.

## Summary

| Piece | Dev (this folder) | Production |
|---|---|---|
| Server TLS cert (`:8443` leaf) | `classical/server/server.crt` | **Replace**: public CA (internet-facing) or enterprise CA (internal-only) |
| Trust for the server cert | Manual import (Windows store / NSS) | **Replace**: nothing for a public CA; for an enterprise CA, managed distribution (below) |
| Browser client certs (users) | `classical/users/*.p12`, manual import | **Replace**: existing enterprise PKI with auto-enrollment |
| Classical root/intermediate | Self-run, keys on disk | **Replace**: the enterprise CA *is* the classical hierarchy |
| PQ root/intermediate (ML-DSA) | Self-run, keys on disk | **Keep your own, run properly**: offline root, HSM-backed issuing CA |
| License-signing key | `pq/license/license-signing.key` on disk | **Keep, move into an HSM/KMS** |
| Device keys (`rudrm-agent`, Windows only) | `pq/devices/device-01` (a file, dev only) | **Replace**: no certificate; the device service makes TPM-bound keys and enrolls them ([Enroll a device](/configure/devices)) |
| CRL / OCSP | Generated files + `openssl ocsp` containers | **Replace**: served by the CA products themselves at real URLs |
| `drm.local` hosts entry | Hosts file | **Replace**: real DNS |

## Server TLS certificate → public or enterprise CA

- **Internet-facing:** any public CA (Let's Encrypt/ACME, DigiCert, Sectigo...). Browsers on
  every OS already trust it, so there's nothing to distribute. Use an ECDSA P-384 (or P-256)
  key to match the current design. The hybrid `X25519MLKEM768` key exchange works with any
  server cert.
- **Internal-only:** a server-auth template on the enterprise CA (e.g. AD CS "Web Server"),
  with the enterprise root already distributed to clients (below).
- Either way it stays **classical**. No browser validates an ML-DSA server cert, and no public
  CA issues one.
- Code impact: only file paths. `server.mjs` reads the cert/key from `PKI_OUT`; point it at the
  real files, or change it to read from wherever your secret store mounts them.

## Distributing an enterprise root

**Windows:** GPO (Computer Configuration → Public Key Policies → Trusted Root Certification
Authorities), or an Intune "Trusted certificate" profile. Chrome and Edge pick it up from the
Windows store automatically.

**Linux:** push the root through configuration management (Ansible/Puppet/Salt, or
FreeIPA/IdM clients, which install their CA automatically):

- Put it in the **system store** (`/usr/local/share/ca-certificates/` +
  `update-ca-certificates`, or `/etc/pki/ca-trust/source/anchors/` + `update-ca-trust`).
- **Also** get it to the browser. Chrome/Edge on Linux read user NSS DBs, not the system
  bundle. Either:
  - run `certutil -A` into each user's `~/.pki/nssdb` at login, or
  - make the system NSS DB trust it via `p11-kit` trust (default on Fedora/RHEL, where
    `update-ca-trust` already feeds NSS). On Debian/Ubuntu you can install `p11-kit-modules`
    and point NSS at `p11-kit-trust.so`.

  Test on your target distro. This is the most common Linux rollout gap.

## Browser client certificates → existing enterprise PKI

You don't need a public CA here: the *server* decides which CAs it trusts for client certs, so
browser trust doesn't matter. Public CAs are also dropping the TLS Client Auth EKU (extended
key usage), so they're no longer an option for client certs anyway. Use what the organization
already runs:

**Windows endpoints:**
- **AD CS** (Active Directory Certificate Services) with a user template (ECDSA P-384,
  Client Authentication EKU) and GPO **auto-enrollment**. Certs appear in users' Personal
  stores with no `.p12` handling.
- **Microsoft Cloud PKI / Intune** PKCS or SCEP certificate profiles, for Entra-joined /
  Intune-managed devices. This fits Tier E ("managed Windows machine").
- **Smart cards / PIV / Windows Hello for Business** certs, if the organization already
  issues them.

**Linux endpoints:**
- **FreeIPA / Red Hat IdM**: its CA (Dogtag) issues user certs, and `ipa-getcert` /
  **certmonger** handle renewal.
- **AD CS from Linux**: certmonger with the `cepces` plugin, which talks to AD CS's
  enrollment web services. Samba's `samba-gpupdate` can apply the auto-enrollment policy.
- **SCEP/EST/ACME-capable private CAs** (EJBCA, step-ca, Venafi, DigiCert/Sectigo private PKI)
  with their Linux agent or certmonger.
- **Smart cards / PIV** via OpenSC. Register it as a PKCS#11 module in NSS
  (`modutil -dbdir sql:$HOME/.pki/nssdb -add OpenSC -libfile opensc-pkcs11.so`) so
  Chrome/Edge can see the card.

These tools write PEM files to disk, but Chrome/Edge on Linux only present client certs from
NSS or a PKCS#11 token. Make sure the enrollment flow also lands the cert in the user's NSS DB
(certmonger can target an NSS DB directly with `-d sql:...`). Otherwise the cert exists but the
browser never offers it.

**Code that has to change** when you switch (it's written for the test PKI):

- `server/server/middleware/mtls.ts` → `hierarchyFor()` decides which hierarchy signed a
  client cert by comparing it with **one** intermediate certificate per hierarchy
  (`classical/intermediate/intermediate.crt`, matched by issuer name and key ID, not by CN).
  So one company issuing CA works as is - see [the step-ca example](/install/example-enterprise-pki).
  A mixed fleet with several issuers (AD CS for Windows, IdM for Linux) needs that
  list widened.
- `agent/src/user_cert.rs` finds the person's certificate in the Windows store by issuer CNs
  **derived from the configured CA bundle** (`USER_CA_CN`, defaulting to
  `"RUDRM Classical Intermediate CA"`, is only the fallback when the bundle names none).
  Needed only for Office clips; renaming your CA needs no rebuilt agent.
- `server.mjs` → `ca:` must hold the enterprise issuing CA chain(s) instead of
  `classical/ca-bundle.pem`.
- **Enrollment**: the console already enrolls certificates — an admin issues with the CA and
  enrolls the `.crt` (**Admin → People → Enroll certificate…**,
  `POST /api/admin/users/:id/certs`; see [people](/configure/people)). `seed.ts` only knows
  the four sample users. What production still needs is automatic mapping: trust the
  enterprise CA and look the user up from the cert's UPN / email SAN on first use.

  Auto-enrolled certs (AD CS, Intune, certmonger) renew on their own schedule and every
  renewal changes the fingerprint, so pure fingerprint pinning without a remapping path will
  lock users out at renewal time — remapping on renewal is still open.
- **Revocation**: `crl.ts` rereads CRL files from disk when they change (checked at most
  every 2 s), so no restart is needed after a revocation. Production still needs periodic
  CRL fetches from the CA's CDP (CRL distribution point) URLs and/or live OCSP queries —
  neither exists yet (the CRL file is the shipped mechanism; see
  [Revocation and the CRL](/maintain/revocation-crl)).

## PQ hierarchy → keep your own, but run it properly

No enterprise or public CA offering can replace this today. AD CS, Intune Cloud PKI, and
FreeIPA don't issue ML-DSA certs. It only needs to be trusted by your own components (server,
`rudrm-agent`, license verifiers), so a private hierarchy is the right design, not a dev
shortcut. Harden it:

- **Root**: generated and kept **offline** (air-gapped machine or HSM partition). Used only to
  sign intermediates and the root CRL.
- **Issuing intermediate**: a CA product or HSM with ML-DSA support. Check the vendor's
  current docs; support is new and uneven. Options include EJBCA/Keyfactor, recent Thales
  Luna, Entrust nShield, and Utimaco firmware, or a cloud KMS with ML-DSA signing. Don't run
  production issuance with `openssl ca` and an on-disk key.
- **License-signing key**: the server signs every license with it, so it's the highest-value
  key in the system. Move it into the same HSM/KMS and sign through its API. Swap the loader
  in `license-token.ts` for the KMS call, like `kms.ts`'s `wrapKey`/`unwrapKey` boundary for
  content keys. (Plan.md §2's file-backed dev KEK has the same production requirement.)
- **Devices** (Windows `rudrm-agent` only): no certificate. The device service makes its keys in
  the **TPM**, never exported (plan.md §6), and the server enrolls them. A PC with a
  verified TPM (`DEVICE_ATTESTATION`) or a company machine certificate is admitted at once; an
  administrator approves the others ([Enroll a device](/configure/devices)).
- **Revocation**: real CRL distribution points and an OCSP responder for the PQ issuer,
  matching the classical side.

## Operational basics either way

- Validity periods: the dev script uses 825 days for leaves. Use whatever the enterprise
  policy says for user certs. Keep server certs short (public CAs are heading to ≤ 47 days,
  so automate renewal).
- The CRL/OCSP URLs baked into certs (`http://drm.local/...` here) must be real and reachable
  by everything that validates the cert.
- Distribute trust anchors only through managed channels (GPO/Intune on Windows,
  configuration management or IdM on Linux), never by asking users to import a root.
- Separate roles: the people who can issue certs shouldn't also be the people who can edit
  `certs`/`users` rows, or one insider can mint a working identity on their own.
