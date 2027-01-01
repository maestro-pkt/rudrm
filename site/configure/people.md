# Add and remove people

How an admin gives someone access to RUDRM, and takes it away again. You need:

- the admin console (alice is the admin after a seed);
- the certificate portal of your RUDRM PKI, as one of its administrators. For a test setup, you
  need the [test PKI](/install/pki) instead, where `testkit` stands in for the portal.

## Why there are two halves

RUDRM creates the account. The PKI issues the certificate. RUDRM holds no CA key, so a compromised
server can't mint a certificate for anyone. It checks every certificate you enroll against the CA
certificates and revocation lists it gets from the PKI, but it can't create one. The cost is a second
step: you invite the person in the portal and upload their certificate in the console.

Every person also gets a **user number**: seven random digits, unique, assigned when the account is
created and never changed. People can read it in the console and in the recipient picker. It isn't a
secret and nothing signs in with it.

## Add a person

1. In the console, open **Admin**, then **People**, then **Add person…**. Enter their email and
   display name and choose their roles: **Can create**, **Can receive**, **Admin**. The email
   becomes the name on their certificate.

   Select **Add person**. The console creates the account, shows its user number, and opens
   **Enroll a certificate**. Keep that dialog open.

2. In the certificate portal, invite the same email address. The person opens the link, chooses a
   password and downloads a `.p12`. Their private key is made in their browser and is never sent
   anywhere. Then download their `.crt`, the certificate alone, from the portal.

   With the test PKI, run this from `deploy/` instead. It writes `users/dave@rudrm.test.crt`,
   `.key` and `.p12` (password `drm-dev`) under `pki/out/web/`:

   ```sh
   docker compose -f docker-compose.pki.yml run --rm testkit testkit user add dave@rudrm.test
   ```

3. Back in the dialog, choose the `.crt` file, or paste its contents, and select **Enroll
   certificate**. The console refuses:
   - a file with a private key in it;
   - a certificate from a CA it doesn't trust to issue people's certificates;
   - a certificate for a different email;
   - an expired or revoked certificate;
   - a certificate that's already enrolled.

   If you closed the dialog, the person's row has **Enroll certificate…**.

4. The person imports their `.p12` and chooses that certificate when the browser asks
   ([Use a certificate](/install/pki-clients)).

Once the certificate is enrolled, the person can sign in. If **Can receive** is on, they appear in
step 3, **People**, of **New item**, and in **Share with**. The picker also finds them by user number. Creators can also keep their own lists on **Groups** and add a whole list at once; only its owner sees a list, and changing it changes no item already sent.

## Invite someone

Someone who already has a certificate from your PKI, but no RUDRM account, can be invited by
anyone who may create content, so no administrator has to add them. On an item's page, under
**Invite someone new**, enter their address. RUDRM mails them a link to this server. The mail names
the sender and nothing about the item.

The first time they open RUDRM with a user certificate that names that address, they are added:
able to receive only, with that certificate enrolled, and addressed to the items waiting for them.
An administrator can give them more rights afterwards.

- Only addresses in `INVITE_DOMAINS` can be invited. See [settings](/configure/settings) for the
  mail server.
- **Admin**, then **Invitations**, lists every invitation and can cancel one.
- A person who was removed is never added again by an invitation.
- This relies on your PKI issuing a certificate for an address only to the person who has it.

## Remove a person

1. In **Admin**, then **People**, select **Remove…** on their row and confirm. At once:
   - the account is disabled, with every role off;
   - their user certificates are revoked in the database, so their next request gets a 401;
   - every license they hold is revoked, and any viewer they have open is wiped (the SSE revoke
     push).

   The shares they made are revoked, with any shares made from those, and stay revoked if you enable
   the person again. A share whose extension the item's creator approved remains. Disabling someone
   does the same to their shares.

   Their content and their audit history stay. So do enrolled PCs: to shut one
   out too, [retire it](/configure/devices).

2. In the certificate portal, disable the same email address. That revokes their certificates at the
   CA, which publishes a new revocation list. With the test PKI:

   ```sh
   docker compose -f docker-compose.pki.yml run --rm testkit testkit user revoke dave@rudrm.test
   ```

3. No restart is needed. RUDRM fetches the new list within about a minute and rereads it as soon as
   it changes ([Revocation and the CRL](/maintain/revocation-crl)). The database revocation from
   step 1 already locks the person out of RUDRM; the CA's revocation covers everything else that
   trusts this PKI.

Removed and disabled people are hidden in **People**. Select **Show disabled and removed people**
to see them. **Enable** turns an account back on with its roles still off. It needs a new
certificate, issued and enrolled as in [Add a person](#add-a-person) steps 2 and 3.

## Limits of managing people

- **The console trusts its admins.** An admin can enroll any certificate the CA issued for a
  person's email. The CA key is safe from the RUDRM server, not from whoever runs the PKI.
- **Revocation at the TLS layer is by CRL file, not OCSP.** The server doesn't query OCSP per
  request (threat model T-08).
- **The CRL must not run out.** If RUDRM's copy expires, nobody can sign in. `trust-sync` keeps it
  fresh and the PKI alerts when a list is near expiry.
- The API behind the console is `POST /api/admin/users`, `POST /api/admin/users/:id/certs` and
  `DELETE /api/admin/users/:id`. Their checks are tested by `tests/api/p8-users.test.ts`
  (P8-50 to P8-58), and the console steps by `tests/manual/creator-browser.mjs` (P8-31 to P8-34).

## Replacing a certificate

A person replaces their own, without an admin: signed in with the old one, they open
**My certificate** and add the new `.crt`. It must be for their email, from a trusted user CA,
and they can add one a day. The old one keeps working until it expires or is revoked. The first
certificate is still enrolled by an admin.
