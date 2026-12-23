# 11 · A device is retired or re-imaged

<DiagramZoom />

A PC leaves the fleet — or is wiped and set up again. Either way the old device row must die: it can no longer attest or lease, and every license bound to it is revoked. This scenario walks both doors to the same end state.

## What the admin / fleet does

**Admin → Devices → Retire…** for a machine leaving service. For a re-image: nothing, initially — the wiped PC simply enrolls again under the same company machine identity, and the server retires the old row itself.

## Behind the scenes

**Retire.** `POST /api/admin/devices/:id/retire` (`server/server/api/admin/devices/[id]/retire.post.ts:1-32`) sets `status=revoked` (409 if already retired), writes the `revocations` row and `device.retired` audit entry in one transaction, then revokes every license the device holds (`revokeDeviceLicenses`) with SSE pushes. To enroll that machine again, delete `C:\ProgramData\RUDRM\device\seed.sealed` (TPM machines) or `seed.dpapi` (no-TPM machines) and `device.json`, and restart the `RudrmDevice` service.

**Re-image.** When a machine-certificate device re-enrolls under the same DNS identity with a new key, `enrolByMachineCert` (`server/server/utils/enrollment.ts:226-261`) retires every other active device with that identity **in the same transaction** — advisory-locked per identity so two re-images cannot both win — then revokes the retired devices' licenses after commit. (This is the 2026-12-14 fleet design; see [Enroll a device](/configure/devices).)

**Why &quot;active&quot; is the only usable state.** `authenticateDevice` (`server/server/utils/device-auth.ts:188-198`) requires an active device row with matching keys before any signature is even checked, and under `DEVICE_ATTESTATION=require` a *verified* device must also present a fresh PCR quote (exactly PCRs 0,2,4,7,11–14) matching its last passing boot report, with no recorded boot problems (`device-auth.ts:234-244`). A retired device therefore fails closed at attestation, at license, and at every lease.

**Re-verification clocks.** Machine-certificate devices re-show their certificate every 30 days and stop working after 90 without one (`DEVICE_REVERIFY_DAYS`); the agent asks daily and the server refuses stale verifications in `authenticateDevice`.

## What the PC gets back

The tray / viewer shows the device as not enrolled or not active; Tier E opens fail with the refusal reason and end the view. Tier D in a browser is unaffected — retirement is a device event, not a person event.

## The three views

Architecture — active is the only usable state:

<figure class="diagram-zoom">
  <img src="/scenarios/device-arch.svg" alt="Architecture: admin retires, server revokes the device row and its licenses, authenticateDevice refuses non-active devices">
  <figcaption>Retire and re-image converge: same revoked row, same license cascade. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Sequence — revoke, then refuse:

<figure class="diagram-zoom">
  <img src="/scenarios/device-seq.svg" alt="Sequence: retire commits, licenses revoked, next attest or lease attempt refused 401 device not active">
  <figcaption>The re-image path retires the old row inside the enrollment transaction instead. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Activity — two doors, one end state:

<figure class="diagram-zoom">
  <img src="/scenarios/device-wf.svg" alt="Activity: retire or re-image, row revoked, licenses revoked, next attest refused">
  <figcaption>Underattestation=require, a verified device additionally needs a fresh boot quote on every request. <button type="button" class="diagram-zoom-expand" aria-label="Open diagram larger">⤢ Zoom</button></figcaption>
</figure>

Related: [Enrol a device](/configure/devices), [A person is removed](/scenarios/person).
