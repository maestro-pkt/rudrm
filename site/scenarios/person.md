# 10 · A person is removed

<DiagramZoom />

An admin removes Bob from **Admin → People**. His account row stays (content, licenses and the audit log point at it), but everything that let him in ends at once — and his next request is refused at the handshake, before any route runs.

## What the admin does

**Admin → People → Remove…**, confirms. Then, as the second half of the job, disables them in the certificate portal.

## Behind the scenes

**Disable + revoke in the server.** `DELETE /api/admin/users/:id` (`server/server/api/admin/users/[id].delete.ts`) refuses removing yourself (400), then in one transaction: sets `status=disabled` with every role off (`canCreate`, `canReceive`, `isAdmin` all false), revokes the person's user certificates in the database with `revocations` rows, and audits `user.removed`. After the commit it revokes their live licenses (`revokeUserLicenses`) with the usual SSE pushes, and returns the counts of what it revoked and the portal's address (`portalUrl`), where the admin still has to disable the person.

**Why the DB revocation matters.** `mtls.ts` maps each request's certificate fingerprint to `certs` — a revoked fingerprint stops matching a live user, so the next mTLS request 401s with no CRL wait and no restart. The CA-side revocation (disabling them in the portal; `trust-sync` fetches the new CRL within about a minute) is the other half: it makes the certificate invalid everywhere, including for any future re-enrollment checks.

**Enrollment is checked hard, which is why removal is clean.** `checkUserCertificate` (`server/server/utils/user-certs.ts`) accepts only: exactly one PEM certificate, no private key in the upload (refused, never stored), issued and verifiable by a user CA in the trust directory (CA and CRL reread per enrollment), not a CA certificate, clientAuth purpose, in date, CN = the person's email, not on the CRL, and not already enrolled (409 on duplicates). The server holds no CA key.

**Devices are separate.** Since 2026-12-14 a device belongs to no one, so removing a person does **not** retire their devices — any enrolled person may use any enrolled device, and the content must be addressed to them. Retiring a *device* is its own operation ([next scenario](/scenarios/device)).

## What Bob gets back

His next request fails with 401 at the mTLS layer — the console, viewer, and API all refuse before routing. Any open viewer is ended by the license-revoke pushes that do get through. There is no &quot;disabled login&quot; page, because there are no passwords: the certificate simply stops being recognized.

## The three views

Architecture — DB revocation first, CA second:

<figure class="diagram-zoom">
  <img src="/scenarios/person-arch.svg" alt="Architecture: admin removes, server disables and revokes certs and licenses in the database, CA CRL is the second step, next handshake refused">
  <figcaption>Immediate refusal comes from the database; the CRL makes it permanent. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — disable, then refuse at the handshake:

<figure class="diagram-zoom">
  <img src="/scenarios/person-seq.svg" alt="Sequence: DELETE disables the account and revokes certs, licenses revoked with pushes, CA revocation follows, next request 401s at mtls">
  <figcaption>The row stays for audit integrity; access is what ends. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — the two revocations in order:

<figure class="diagram-zoom">
  <img src="/scenarios/person-wf.svg" alt="Activity: remove, disable with roles off, revoke certs in DB, revoke licenses, CA revocation, next request refused">
  <figcaption>Skipping the CA step leaves a cert that is refused here but still cryptographically valid — do both. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Add and remove people](/configure/people), [Device retired or re-imaged](/scenarios/device).
