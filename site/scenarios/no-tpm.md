# 1 · Installed on a PC with no TPM

<DiagramZoom />

Alice installs the MSI on a Windows PC that has **no TPM 2.0** (or the TPM is disabled in firmware). She expects Tier E. An administrator has to decide that, and the wait doesn't touch her ability to read Tier D items in a browser.

## What Alice does

She runs the installer and starts the machine. Nothing else is asked of her: there is no enrollment command to run. The `RudrmDevice` service (SYSTEM) is supposed to make the device key on first start and ask the server to enroll the machine.

## Behind the scenes

**The key (local, once).** `load_or_create_keys` (`agent/src/enroll.rs`) asks Windows which TPM there is (`tpm_state()` in `agent/src/tpm.rs`). With none, or only a TPM 1.2, it makes just the ML-DSA-65 key and stores its seed in `seed.dpapi`, encrypted by Windows for the SYSTEM account. If Windows can't answer, or a TPM 2.0 is there but fails, that is an error and the service tries again later: it never falls back to a file key.

**The request.** `POST /api/enroll` carries `noTpm` (`none` or `1.2`) in place of the TPM key and signature. The server never admits it at once, not even with a company machine certificate. It waits in `device_enrollments` (30 days, at most 1000) with the reason *"this PC has no TPM 2.0, or it is turned off"* or *"this PC has only a TPM 1.2, not a TPM 2.0"*. The installer's last page and the tray show the same reason and the code.

**The admin's decision.** **Admin → Devices** shows the PC as **No TPM**. An administrator of that PC could copy its key, so this is a judgment about the PC and its owner.

- **Approve:** the device row is made with `hardware = exempt`, audited as `device.hardware_exempted`. The service picks it up within 5 minutes, and Tier E and the Office add-ins work, even with `DEVICE_REQUIRE_TPM=1`.
- **Reject:** the row becomes `rejected`, audited as `device.rejected`. The service asks again every hour and keeps getting the same answer.

## What Alice gets back

- Tray: `Waiting for approval` with a code, then `Enrolled` or `Rejected by an administrator`.
- Tier E items show the managed-only page. There is no path from a refused or never-enrolled PC to a Tier E lease: `authenticateDevice` requires an active device row (`server/server/utils/device-auth.ts:188-198`).
- **Tier D is untouched.** Her person certificate still signs in by mTLS, and addressed Tier D items open in the browser as usual — that is the subject of the next sub-scenario ([Bob sends Alice content](/scenarios/no-tpm#bob-sends-alice-content-to-view-on-this-pc)).

## The three views

Architecture — who is blocked, and who is not:

<figure class="diagram-zoom">
  <img src="/scenarios/no-tpm-arch.svg" alt="Architecture: Alice's no-TPM PC, the device service makes a DPAPI-sealed key and enrolls with noTpm, the server queue, the admin approve/reject path, and the browser Tier D path that remains open">
  <figcaption>The device service makes the key locally (DPAPI-sealed, no TPM) and enrolls with `noTpm`; the admin queue is the approval gate. The browser path never needed the device. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — the two gates in order:

<figure class="diagram-zoom">
  <img src="/scenarios/no-tpm-seq.svg" alt="Sequence: MSI install, TPM check finds none, enroll request with noTpm queues, admin approves or rejects, service retries hourly until decided">
  <figcaption>On a real no-TPM PC the enroll request does go out (with `noTpm` in place of a TPM signature) and waits in the admin queue; approval exempts the device, rejection retries hourly. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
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
