# Changing a CA

The RUDRM PKI replaces a CA by running the new one beside the old one for a while. Its runbook (`docs/runbooks/rekey.md` in the PKI's repository) is what you follow there. This page is what RUDRM needs at each step.

## Before the new CA issues

- **The server** follows its trust directory by itself. Wait until `issuers/` holds the new CA's certificate and `.crl`.
- **A new root:** set `PKI_ROOT_SHA256` for `trust-sync` to both roots' fingerprints, with a comma between them. The server takes up the new bundle by itself.
- **Agents** pick a person's certificate by the CAs in their bundle. Give each PC the new `ca-bundle.pem`, replacing `C:\ProgramData\RUDRM\ca-bundle.pem`. Until a PC has it, its agent doesn't use a certificate from the new CA.

## While people move

Someone signed in with a certificate of the old CA sees a notice on every page. They get a new certificate from the certificate portal and add its `.crt` under **My certificate**.

![The My certificate page with a notice that the certificate's CA is being replaced](/change-ca/notice.png)

**Admin → People** shows how many have added one, and who hasn't. Go by this list, not only the portal's: a certificate that was made in the portal but never added here signs nobody in.

![Admin, People: one person moved and three still to go](/change-ca/progress.png)

## After the old CA is retired

Its certificates stop working. A person who was still on the list is enrolled again by an admin, as for a new person.
