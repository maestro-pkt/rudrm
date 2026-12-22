# 1 · Installed on a PC with no TPM

<DiagramZoom />

Alice installs the MSI on a Windows PC that has **no TPM 2.0** (or the TPM is disabled in firmware). She expects Tier E. Two separate gates stop it — one local, one human — and neither touches her ability to read Tier D items in a browser.

## What Alice does

She runs the installer and starts the machine. Nothing else is asked of her: there is no enrollment command to run. The `RudrmDevice` service (SYSTEM) is supposed to make the device key on first start and ask the server to enroll the machine.

## Behind the scenes

**Gate 1 — local, before anything is sent.** `load_or_create_keys` (`agent/src/enroll.rs:92-116`) checks `tpm_present()` first. On a no-TPM PC it returns the plain-words error *&quot;this machine has no TPM (or it's disabled in firmware)&quot;* (`agent/src/tpm.rs:63`) and leaves nothing behind: no folders, no keys, no request. The tray menu reports `Not enrolled yet: …` from `enrollment.json` (`agent/src/enroll_client.rs:199-211`). On this machine there is simply no device key to enroll, so the server never hears from it.

**Gate 2 — the approval queue, if a request ever arrives.** If a software-key request reaches `POST /api/enroll`, the server consumes the nonce first (a bad signature still burns it), verifies **both** signatures — ML-DSA-65 and the TPM ECDSA P-256 over the same `enroll\n&lt;digest&gt;` input (`server/server/utils/enrollment.ts:119-139`) — and, with no valid company machine certificate, queues the request in `device_enrollments` (30-day lifetime, cap 1000). The administrator sees name, read-out code, full key fingerprint, and the reason (`site/configure/devices.md:29-35`).

**The admin's decision.** Alice's machine has no TPM to check, so under review it is a risk the admin can refuse. `POST /api/admin/device-enrollments/:id/reject` marks the row `rejected` with `decidedBy`/`decidedAt` and writes a `device.rejected` audit row in the same transaction (`server/server/api/admin/device-enrollments/[id]/reject.post.ts:16-29`). No `devices` row is created. The service learns of this on its next poll (hourly while rejected, `agent/src/enroll_client.rs:116-122`) and the tray reads *&quot;Rejected by an administrator&quot;*. Alice can reinstall or re-ask all she likes; without a TPM there is still no key, and without approval there is still no deviceId.

## What Alice gets back

- Tray: `Not enrolled yet` (no TPM) or `Rejected by an administrator`.
- Tier E items show the managed-only page. There is no path from a refused or never-enrolled PC to a Tier E lease: `authenticateDevice` requires an active device row (`server/server/utils/device-auth.ts:188-198`).
- **Tier D is untouched.** Her person certificate still signs in by mTLS, and addressed Tier D items open in the browser as usual — that is the subject of the next sub-scenario ([Bob sends Alice content](/scenarios/no-tpm#bob-sends-alice-content-to-view-on-this-pc)).

## The three views

Architecture — who is blocked, and who is not:

<figure class="diagram-zoom">
  <img src="/scenarios/no-tpm-arch.svg" alt="Architecture: Alice's no-TPM PC, the device service that cannot make keys, the server queue, the admin reject path, and the browser Tier D path that remains open">
  <figcaption>The device service fails locally; the queue and the admin are the second gate. The browser path never needed the device. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — the two gates in order:

<figure class="diagram-zoom">
  <img src="/scenarios/no-tpm-seq.svg" alt="Sequence: MSI install, TPM check fails locally, a hypothetical enroll request queues, admin rejects, service retries hourly">
  <figcaption>On a real no-TPM PC the flow stops at step 2. The queue path is shown because it is the same door a weak machine would meet next. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — the decision path:

<figure class="diagram-zoom">
  <img src="/scenarios/no-tpm-wf.svg" alt="Activity: install, first start, TPM gate, queue, admin review, reject, hourly retry">
  <figcaption>Either gate closed ends Tier E on this PC. The admin gate is the one that records a decision. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

## Bob sends Alice content to view on this PC

Bob creates an item addressed to Alice, allowed on Tier D only (or E+D, where she picks D). On this PC the item opens **in the browser tab** through the ordinary Tier D flow:

1. `POST /api/license` with tier D succeeds — no device proof is required for Tier D (`server/server/api/license.post.ts:72-85`). The license is bound to Alice's person certificate.
2. The Worker makes a fresh ML-KEM-768 key pair; `POST /api/lease` re-checks access, window, and the tier's View right, then wraps the segment DEKs to that key with an HKDF key bound to the new leaseId. Tier D leases are capped at 300 s (`server/server/utils/lease-core.ts:159-165, 200-246`).
3. Segments come from `GET /api/segment/:id?leaseId=`; text renders through the per-lease scrambled font inside a closed shadow root, images are drawn on canvas with the viewer's watermark burned in. Copy/cut and browser shortcuts are blocked in the page, and blur/hide clears the rendering.

What Alice **cannot** do here is everything that needs the device: there is no Tier E view and no protected viewer (the agent has no enrolled key to attest with), and Office clips need the pipe server talking to an enrolled device service — a request that cannot be signed is refused. Screenshots are not blocked on Tier D; that is the honest limit of deterrence ([Honest limits](/guide/limits)).

Related: [Enroll a device](/configure/devices), [Installation with the MSI](/install/windows-msi), [Architecture](/guide/architecture).
