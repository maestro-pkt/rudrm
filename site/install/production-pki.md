# PKI for production: what to keep, what to replace

**Nothing under `out/` goes to production.** Both `make-pki.sh` and the PKI's `testkit` leave
keys readable on disk. For certificates that browsers, people and the web server use, run the
[RUDRM PKI](/install/pki#a-running-rudrm-pki), or use a company CA; RUDRM holds no classical CA
key either way. The post-quantum hierarchy stays RUDRM's own.

**Platform note:** Tier E (`rudrm-agent`, capture blocking, attestation) is Windows-only per
plan.md, so Linux endpoints can only ever be **Tier D** users. Linux needs browser client
certs and trust distribution, but never a device.

## What to replace for production

| Piece                                     | Test                                      | Production                                                                                                                    |
| ----------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Server TLS cert                           | `web/server/server.crt`                   | **Replace**: the RUDRM PKI, a public CA (internet-facing) or enterprise CA (internal)                                         |
| Trust for the server cert                 | Manual import (Windows store / NSS)       | Managed distribution of the root (below), or nothing for a public CA                                                          |
| Browser client certs (users)              | `web/users/*.p12`                         | **Replace**: the PKI's portal, or an enterprise PKI with auto-enrollment                                                      |
| Classical root and CAs                    | `testkit`'s throwaway keys                | The RUDRM PKI (offline root, keys in an HSM), or the enterprise CA                                                            |
| PQ root/intermediate (ML-DSA)             | Self-run, keys on disk                    | **Keep your own, run properly**: offline root, HSM-backed issuing CA                                                          |
| License-signing key                       | `pq/license/license-signing.key` on disk  | **Keep, move into an HSM/KMS**                                                                                                |
| Device keys (`rudrm-agent`, Windows only) | `pq/devices/device-01` (a file, dev only) | **Replace**: no certificate; the device service makes TPM-bound keys and enrolls them ([Enroll a device](/configure/devices)) |
| CRL / OCSP                                | Files                                     | Served by the PKI's public port, fetched by `trust-sync`                                                                      |

## Server TLS certificate → the PKI, a public or an enterprise CA

- **Internet-facing:** any public CA (Let's Encrypt/ACME, DigiCert, Sectigo...). Browsers on
  every OS already trust it, so there's nothing to distribute. Use an ECDSA P-384 (or P-256)
  key to match the current design. The hybrid `X25519MLKEM768` key exchange works with any
  server cert.
- **Internal-only:** a server-auth template on the enterprise CA (e.g. AD CS "Web Server"),
  with the enterprise root already distributed to clients (below).
- Either way it stays **classical**. No browser validates an ML-DSA server cert, and no public
  CA issues one.
- `server.mjs` reads the certificate and key from `SERVER_TLS_DIR` and reloads them when they
  change, so renewal needs no restart.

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

You don't need a public CA here: the _server_ decides which CAs it trusts for client certs, so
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

**Using a company CA instead of the RUDRM PKI** needs no code: write its CA certificates and CRLs
into a trust directory with a `generations.json` naming which CA issues people's certificates, and
keep the CRLs fresh ([the step-ca example](/install/example-enterprise-pki) does both). Several
issuing CAs can be listed. What is still missing:

- **Automatic mapping.** An admin enrolls each `.crt` (**Admin → People**), and people can add
  their own replacement on **My certificate**. Auto-enrolled certificates (AD CS, Intune,
  certmonger) change fingerprint on every renewal, so their users would have to do that each time.
- **Fetching CRLs** from a company CA's CDP URL is your job; `trust-sync` only reads the RUDRM
  PKI's layout.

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
  key in the system. Move it into the same HSM/KMS as the KEK: with `KMS_PROVIDER` (or
  `LICENSE_SIGNER`) set to `kmip` or `openbao`, the server signs through the key server and never
  holds the key ([Key backends](/install/key-backends)).
- **Devices** (Windows `rudrm-agent` only): no certificate. The device service makes its keys in
  the **TPM**, never exported (plan.md §6), and the server enrolls them. A PC with a
  verified TPM (`DEVICE_ATTESTATION`) or a company machine certificate is admitted at once; an
  administrator approves the others ([Enroll a device](/configure/devices)).
- **Revocation**: real CRL distribution points and an OCSP responder for the PQ issuer,
  as the classical CA has.

## Operational basics either way

- Validity periods: the test PQ script uses 825 days for leaves. Use whatever the enterprise
  policy says for user certs. Keep server certs short (public CAs are heading to ≤ 47 days,
  so automate renewal).
- The CRL/OCSP URLs baked into certs (`http://drm.local/...` here) must be real and reachable
  by everything that validates the cert.
- Distribute trust anchors only through managed channels (GPO/Intune on Windows,
  configuration management or IdM on Linux), never by asking users to import a root.
- Separate roles: the people who can issue certs shouldn't also be the people who can edit
  `certs`/`users` rows, or one insider can mint a working identity on their own.
