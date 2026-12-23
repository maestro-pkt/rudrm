# 2 · Installed on a PC with a TPM, approved

<DiagramZoom />

Same installer, different hardware. This PC has a TPM 2.0, so the device service can make its keys, enroll, and — once the server has verified the TPM (or a company machine certificate, or an administrator, admits it) — sign. Alice then creates content addressed to Bob, and Bob reads it on Tier D from any browser.

## What Alice does

Installs the MSI and starts the PC. When the tray shows a waiting code (`AB12-CD34-EF56`-style, the first 12 hex digits of the key fingerprint), she reads it to the administrator. That is the whole of her part.

## Behind the scenes

**Key making (local, once).** On first start `load_or_create_keys` (`agent/src/enroll.rs:92-151`) protects `ProgramData\RUDRM` (SYSTEM/Administrators only, refusing anything a user planted or linked), creates two non-exportable TPM keys — `RUDRM-Device-Sign` (ECDSA P-256) and `RUDRM-Device-Seal` (RSA-2048) — generates an ML-DSA-65 seed, seals it under the RSA key, **proves it unseals**, and only then writes `seed.sealed`. If anything fails, nothing half-made stays behind.

**Enrollment request.** `run_once` (`agent/src/enroll_client.rs:256-321`) fetches a single-use nonce (`POST /api/enroll/nonce`), signs `nonce\n enr­ol\n&lt;digest&gt;` with **both** keys, and posts to `/api/enroll`. With TPM attestation on, it first answers a sealed challenge (`POST /api/enroll/challenge`): the server checks the EK chain to a trusted maker, seals a secret only that TPM can open, and the machine returns the secret plus a `TPM2_Certify` of its device key (`server/server/utils/attestation.ts`, `site/history/tpm-attestation-design.md`).

**Admission.** In `handleEnroll` (`server/server/utils/enrollment.ts:113-214`) the nonce is spent first, both signatures are verified, and then:

- with `DEVICE_ATTESTATION` set to `report` or `require`, a **verified TPM** enrolls the machine immediately, method `tpm`, retiring any older device with the same TPM. A TPM an administrator rejected or retired waits instead;
- a **valid company machine certificate** (chain to the configured CA, CRL current, client-auth purpose, key signs the same bytes) enrolls the machine immediately, method `machine_cert`, retiring any older device under the same DNS identity;
- under `DEVICE_ATTESTATION=require`, a certificate alone no longer admits — the machine also needs verified TPM evidence, or it waits;
- otherwise the request is queued.

**Approval.** The admin checks the code on the machine matches the queue, then approves. `POST /api/admin/device-enrollments/:id/approve` inserts the `devices` row (`method=approval`, `approvedBy`), marks the enrollment approved, and audits `device.enrolled` — all in one transaction (`server/server/api/admin/device-enrollments/[id]/approve.post.ts:18-43`). Under `require`, approving an unverified hardware record is recorded as the audited exemption. Approval is pull-based: the service polls again within 5 minutes, adopts the deviceId into `device.json`, and starts signing. A machine-certificate device re-shows its certificate every 30 days and stops working after 90 (`DEVICE_REVERIFY_DAYS`).

**Alice creates content for Bob.** `POST /api/content` (`server/server/api/content.post.ts:64-328`) requires her user certificate with `canCreate`, validates window/TTL/tiers and that each recipient's tiers are a subset of the item's, then segments the content (paragraphs / 512px tiles / document blocks), encrypts each segment with a fresh AES-256-GCM DEK, wraps the DEKs with the KMS KEK, uploads ciphertext to RustFS, and writes content, policies, recipients, segment rows and the `content.created` audit entry in one transaction. Validation happens before any write, so a bad request leaves nothing half-created.

## What Bob gets back

Bob opens the item in a browser. Tier D needs no device:

1. `POST /api/license` (tier D) returns an ML-DSA-signed license bound to Bob's certificate fingerprint (`cnf.x5t#S256`) with the tier's rights snapshot.
2. The viewer's Worker makes an ephemeral ML-KEM-768 key pair; `POST /api/lease` re-validates everything and returns the DEKs wrapped to that key, lease-bound by HKDF, capped at 300 s.
3. `GET /api/segment/:id?leaseId=` serves ciphertext (image tiles watermarked at serve time); the Worker decapsulates, unwraps, decrypts, and renders through the per-lease scrambled font. Keys never leave the Worker; blur clears the rendering and focus re-renders from the Worker's cache.

## The three views

Architecture — enrollment proves the PC; the person certificate carries the viewing:

<figure class="diagram-zoom">
  <img src="/scenarios/tpm-arch.svg" alt="Architecture: TPM PC and device service, server enroll/content/license/lease, Postgres and RustFS, Bob's browser">
  <figcaption>The enrolled device and the person's certificate are different proofs for different questions. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — approval, then creation, then a Tier D read:

<figure class="diagram-zoom">
  <img src="/scenarios/tpm-seq.svg" alt="Sequence: keys in TPM, enroll request, admin approval, adopt deviceId, Alice creates content, Bob licenses and leases Tier D">
  <figcaption>Note the pull-based approval: nothing reaches the PC until it asks again. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — the same story as decisions:

<figure class="diagram-zoom">
  <img src="/scenarios/tpm-wf.svg" alt="Activity: keys in TPM, ask, queue or auto-admit, approve, adopt, create, license, lease, read">
  <figcaption>Every viewing step after enrollment is per-lease; nothing from enrollment is reused as access. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Enroll a device](/configure/devices) (including the TPM attestation modes and the rollout order), [Authentication and cryptography](/guide/crypto).
