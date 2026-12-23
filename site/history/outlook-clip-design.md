# Classic Outlook: protected clips in email - design

Status: **built 2026-12-22** with the revisions below; not yet run in real Outlook, and marketing and the deck are unchanged until it is. Where the revisions and the original text disagree, the revisions win.

## Revisions from review (2026-12-22)

1. **Plaintext never enters the message.** The original design wrote decrypted text into the body of
   the received (and composed) mail item. Outlook can autosave that to the OST and sync it to the
   mail server, and a send-time strip doesn't cover a received message. The body now only ever holds
   the placeholder. The add-in shows content in **its own window**, excluded from capture, with copy
   disabled. This removes the send-time strip, draft strip, body re-write guard and whole-process
   capture exclusion. (User's choice.)
2. **No send side in Outlook.** The viewer's **Copy to Outlook** checks policy, audits, and puts the
   placeholder and marker on the clipboard; the sender pastes into any mail client. No grant, no
   pending pane, no `ItemSend` hook: with a public marker and per-reader checks, a sender's grant
   would secure nothing. (User's choice.)
3. **The stub is a text marker**, `[RUDRM:<contentId>:<range>]`, in the body (open decision 1).
   No named property to be stripped in transit, and not a link a mail gateway might rewrite.
4. **Read-time API: `POST /api/clip/read`** (open decision 2). Person cert plus device signature. It
   checks what clip and redeem check, for the *reader*, then issues the reader's clip license and a
   redeemed `clip_grants` row, so `/api/clip/lease` works unchanged. The server picks the tier (E
   first) among the reader's tiers that allow Outlook; the stub names none. Audit: `clip.read`.
5. **The range in a marker is not a security boundary.** Anyone can edit it. A reader can only widen it
   to what their own access and `canClipOutlook` already allow.
6. **Pictures** are shown in the add-in's window from memory (open decision 3). No temp file.
7. **Title** stays in the placeholder (open decision 4, default).

## Intent

A recipient can clip a range (or the whole item) from the viewer into an email in
**classic desktop Outlook**, and the person who receives that email sees the content
only after the RUDRM server validates *them* — their certificate, their enrolled
device, and their current access — at read time. An unauthorized reader, a forwarder,
or anyone who opens the message without the agent sees a placeholder where the
content would be, never plaintext.

This is the third sibling of the Word and PowerPoint add-ins (`office-addin/README.md`):
same signed-grant → agent-redeem → lease → decrypt flow, same key-free package,
same strip-before-it-leaves-the-machine rule. The one structural difference is
*whose* access the server validates: for Word/PowerPoint the clipper and the reader
are the same person, so today's grant is bound to the clipper
(`server/server/api/clip/redeem.post.ts:52` refuses any other user). For email the
clipper and the reader differ, so that binding flips — see "Recipient validation".

## Hard constraints

- **Classic Outlook desktop only.** New Outlook (Microsoft Store app), Outlook on the
  web, and Outlook mobile have no VSTO/COM add-ins and cannot drive a named pipe or
  set display affinity. They get the stub-plus-viewer-link fallback (§Fallbacks),
  nothing more. This matches the project's existing boundary: Office support is
  Windows desktop Microsoft 365 only (`plan.md` design decisions in `CLAUDE.md`).
- **No Microsoft Purview / MIP.** All protection is this system's own PQ crypto, as
  everywhere else. No sensitivity labels, no RMS templates.
- **The email carries no plaintext and no usable key material, ever.** What travels
  in SMTP is a key-free stub: a placeholder in the body plus a recipient-bound
  reference (§Recipient validation). Forwarding forwards the stub.
- **Two identities on every clip route, as today.** The person's ECDSA client cert
  over mTLS (from the Windows store, via `rudrm-agent`) plus the enrolled device's
  signature (`utils/clip-caller.ts`). Email does not weaken this; the *recipient's*
  cert and device are the ones presented at read time.
- **`issueLease` stays the only lease path** (`server/server/utils/lease-core.ts`).
  No forked lease checks for Outlook.
- **Strip before dispatch.** The Word add-in's strip-save-restore
  (`Rudrm.Word/ClipManager.cs:13-17`) has an Outlook equivalent: strip every region
  to its placeholder before the message is sent, so SMTP never sees plaintext
  (§Send-time strip).
- **Capture exclusion is in-process**, on `OUTLOOK.EXE` windows, exactly as
  PowerPoint sets it on every visible `POWERPNT.EXE` window
  (`CaptureExclusion.SetProcessWindows`). The agent cannot do it for Outlook's
  windows (a process may only set affinity on its own windows).
- **Keys live only in the agent, only in memory.** Same as Word/PowerPoint: the
  add-in never holds a key and never talks to the server
  (`office-addin/README.md:32-33`).

## What exists (read from the code, 2026-12-22)

- **Server.** `POST /api/clip` (`server/server/api/clip.post.ts`) checks the tier's
  `canClipWord`/`canClipPpt` (`:102-103`), the caller's share range, and picture
  limits (10 pictures / 25 MB), then issues an ML-DSA-signed, single-use ClipGrant
  bound to the requester's cert (`cnf.x5t#S256`, `:147`), redeemable for 10 minutes.
  `targetApp` is `"word" | "ppt"` in the grant type (`utils/license-token.ts:50`),
  the API validation (`clip.post.ts:53`), and the redeem re-check
  (`redeem.post.ts:76`). Policy flags live in `policies`
  (`server/server/db/schema.ts:251-252`: `canClipWord`, `canClipPpt`, default false)
  and are snapshotted into every license (`utils/license-token.ts:26-27`,
  `redeem.post.ts:96-97`).
- **Redeem binds the clipper.** `POST /api/clip/redeem` atomically claims the grant
  (conditional UPDATE, `:57-62`), refuses a different user
  (`grant.userId !== user.userId`, `:52`), re-runs access + policy against the
  *grant's* user (`:69-77`), and issues a license bound to that user + device
  (`cnf.x5t#S256`, `cnf["dev#S256"]`, `:107`). The grant row already records
  `redeemedByDeviceId`, and `/api/clip/lease` refuses a clip license on the browser
  channel and on any other device.
- **Agent.** `pipe-server` serves `\\.\pipe\rudrm-agent.<USERNAME>` (owner-only DACL,
  remote refused). Clients must be Microsoft-signed `WINWORD.EXE`/`POWERPNT.EXE`
  (`agent/src/authenticode.rs:21`, checked at `office_client_ok`, `:92-102`) unless
  `--allow-any-client`. The device service signs only pipe-server purposes
  `clip-pending\n<app>` (`app ∈ {word, ppt}`, `device_service.rs:101`),
  `clip-redeem\n<uuid>`, `clip-lease\n<uuid>\n<digest>` (`:101-103`). `clip.rs`
  validates `targetApp` the same way (`:373-378`). ML-KEM interop with Node/OpenSSL
  is verified live (Rust ↔ Node, `agent/README.md`).
- **Core.** `Rudrm.Office.Core` is Office-independent: `AgentClient.Pending/Reedem/Open`
  (`AgentClient.cs:85-116`), wire models (`Models.cs`: `ClipPackage` keeps the
  agent's exact JSON raw, `:82-122`; `OpenedClip` carries blocks/marks/pictures,
  `:132-214`), `CaptureExclusion`, `RichLayout`, `PictureStitcher`. Nothing in Core
  names Word or PowerPoint except comments.
- **Word add-in.** Locked rich-text content control tagged `rudrm:<licenseId>`;
  key-free package in a CustomXMLPart (`urn:rudrm:clips:v1`); render from agent
  plaintext; renew at 80% TTL; revert to
  `[Protected content: requires RUDRM add-in] <title> - <reason>` on any failure;
  strip-save-restore synchronously (`ClipManager.cs:1-24`). Verified in real Word
  (`tests/manual/word-phase7.ps1`); UI blocking checks still by hand.
- **PowerPoint add-in.** Tagged text box (movable/resizable, text editing refused,
  1-second guard), package in `Presentation.CustomXMLParts`, `FileSaveAs` repurposed
  to stripped save, capture exclusion on every POWERPNT.EXE window. Verified in real
  PowerPoint (`tests/manual/ppt-phase7.ps1`).
- **Viewer.** `Copy to Word…` / `Copy to PowerPoint…` buttons, shown only when the
  tier's policy allows (`app/pages/viewer/[id].vue:172-174, 377-378`); `copyTo()`
  posts the range/snippet offsets (`:751-770`). Policy form flags in
  `app/utils/policy-form.ts:43-52`.
- **Installer.** One MSI, features `TierD > Office > TierE`
  (`deploy/msi/Rudrm.wxs:145`); Word and PowerPoint VSTO add-ins registered for all
  users in both registry views (`WordAddIn`/`PowerPointAddIn` component groups,
  `Rudrm.wxs:221-285`); `build-msi.ps1` builds both add-ins (`:71`) and passes
  `WordDir`/`PowerPointDir`; `check-msi.ps1` asserts the Word registration
  (`:70-73`). The MSI itself has not been installed on a clean VM yet (P11-20…P11-27).
- **Threat model.** T-18 (Office AutoRecover/undo/drag-out gaps, open), T-20 (Tier E
  capture blocking — Office unaffected because add-ins set affinity on their own
  windows), T-29 (PowerPoint picture temp file, accepted), T-30 (pipe trust:
  Microsoft-signed client required; code inside genuine Word still counts as Word).
  Adding Outlook widens T-30's "genuine Word" to "genuine Outlook" and adds Outlook's
  own snapshot/undo surface to T-18 — both recorded in §Threat model changes.

## Design

### Recipient validation (the core change)

Today's grant answers "may *this clipper* put this range into Word/PowerPoint?"
Email needs "may *this reader* see this range now?" — validated by the server at
read time, against the reader's cert + licence, with the same re-check discipline
`redeem.post.ts:64-77` already applies.

Two shapes were considered:

**A. Recipient-bound grant, embedded at send time.** The sender's add-in creates a
grant naming the intended recipient(s); the stub carries it; the recipient redeems
it in their own Outlook. Problem: a single-use grant (`redeem.post.ts:57-62`) can be
redeemed once, by one person, on one device — but an email can be read many times,
forwarded to someone the sender never addressed, or opened first by the wrong person
(shared mailbox, delegate access). A forwarded copy with a spent grant is a dead
stub, and a grant bound to a named recipient silently fails for every other
legitimate reader. It also forces the sender's Outlook to know the recipient's
RUDRM identity at compose time, which couples sending to the directory.

**B. Content-referenced stub, license at read time (chosen).** The stub carries only
(public, non-secret) references: `contentId`, range/snippet offsets, sender-supplied
title/note, and a placeholder. It carries **no grant, no license, no ciphertext**.
When a reader opens the message, their add-in asks the server — through the agent,
with the reader's cert + device signature — for a clip license for that range, using
the *existing* license flow (`POST /api/license` → `POST /api/lease`, or a clip
variant of it), which re-checks addressing/sharing, tier, window, and revocation on
every call. Authorized → the agent leases, decrypts, and the add-in renders.
Unauthorized / revoked / expired / no agent → the placeholder stays, with the reason.

B is simpler, needs no new token type, and inherits revocation for free: revoking a
license or ending access blanks the reading copy at the next renewal, exactly as
Word clips revert today. Forwarding is safe by construction: a forwarded stub is
still just references, and the forwardee gets access only if the server grants *them*
access to that range — which is the same `getEffectiveAccess()` decision the viewer
already makes (`server/server/utils/access.ts`).

Tradeoff, stated plainly: B means reading a protected email requires the network and
the server (no offline grace — already the rule for Word/PowerPoint,
`office-addin/README.md` "Offline grace (`maxOfflineGrace`): leases need the agent
and the server every time"). A mail archived after the content's window closes reads
as a placeholder. That is the intended behaviour, not a bug: the placeholder is the
message the creator's rules produce.

Exact API shape is an implementation detail of step 2 below. Lean-build preference:
reuse the license/lease path with `targetApp: "outlook"` rather than a new endpoint
family — one new policy flag, one new `targetApp` value, the same redeem re-checks.
If reusing `/api/clip/redeem` forces it to carry two different binding semantics
(clipper-bound for Word/PowerPoint, reader-bound for Outlook), prefer a thin
`POST /api/clip/outlook-lease` (name TBD) that calls the same `issueLease` core
rather than branching inside redeem. Decide in step 2; do not fork lease logic
(`CLAUDE.md`: "`lease-core.ts` is now the **only** lease-issuing path").

### Policy flag

`policies.can_clip_outlook` (migration, default false), alongside `canClipWord` /
`canClipPpt` (`server/server/db/schema.ts:251-252`). Surfaced in:

- `ClipGrantPayload.targetApp: "word" | "ppt" | "outlook"` (`license-token.ts:50`)
  and the license rights snapshot (`license-token.ts:26-27`).
- `POST /api/clip` validation (`clip.post.ts:53`, `:102-103`) and the redeem re-check
  (`redeem.post.ts:76-77`).
- Creator console rule "Copy to Outlook" (`app/utils/policy-form.ts:43-52`).
- Viewer button "Copy to Outlook…" (`app/pages/viewer/[id].vue:172-174, 377-378`),
  disabled unless the viewing tier allows it — same discipline as Word/PowerPoint.

### Agent changes (small, mechanical)

- `OFFICE_CLIENTS` gains `"outlook.exe"` (`agent/src/authenticode.rs:21`); the
  `office_client_ok` test gains an Outlook case (Microsoft-signed `OUTLOOK.EXE`
  allowed; renamed unsigned binary still refused). Pipe DACL and remote-refusal
  are unchanged.
- Device-service purpose allowlist gains `"outlook"` for `clip-pending`
  (`device_service.rs:101`) and the matching `clip.rs` `check_target_app`
  (`clip.rs:373-378`). No new purpose *kinds* — Outlook reuses `clip-pending`,
  `clip-redeem`, `clip-lease` strings, so the smuggling tests in
  `device_service.rs:588-610` extend by one app name.
- `pending`/`redeem`/`open`/`close` pipe ops are unchanged. `hello` already reports
  identity; the Outlook pane shows the same "Signed in as" box.

### Add-in: `Rudrm.Outlook` (the bulk of the work)

New VSTO project `office-addin/Rudrm.Outlook`, namespace `Rudrm.OutlookAddIn`
(avoid `Rudrm.Outlook` shadowing the `Outlook =` alias the same way
`Rudrm.WordAddIn` avoids `Rudrm.Word` — see `site/install/office-addins.md:152-156`),
created from Visual Studio's `VSTOOutlookAddIn` template with tokens substituted by
hand, mirroring `Rudrm.Word`'s structure:

- `ThisAddIn.cs` — startup/shutdown, inspector/message event hooks, logging to
  `%TEMP%\rudrm-outlook.log` (never modal dialogs, as in Word/PowerPoint).
- `ClipManager.cs` — the Outlook half of Word's manager:
  - **Storage.** Outlook messages have no CustomXMLPart. Store the key-free stub
    reference (contentId + range + title) in a **named custom message property**
    (e.g. `RUDRM-Clip:<licenseId>` or a single JSON property holding the stub list),
    and the placeholder text in the body where the clip sits. Named properties
    travel with the message through SMTP and are readable by the receiving add-in
    via MAPI/OWA-independent COM. (Verify in step 4 that the chosen property
    survives a round trip through a real mail server — Exchange transport rules and
    some gateways strip unknown named properties; if stripping is observed, fall
    back to encoding the stub reference in the placeholder text itself, which no
    gateway strips. Decide from the step-4 evidence, not preference.)
  - **Render.** On inspector open (reading pane or compose window), for each stub:
    placeholder first, then agent `open` (license-for-range per §Recipient
    validation), write plaintext into the body region, re-lock by guard (Outlook
    has no content controls; PowerPoint's 1-second rewrite guard is the precedent,
    `office-addin/README.md` PowerPoint section), renew at 80% TTL, revert to the
    placeholder with reason on any failure — the same
    `[Protected content: requires RUDRM add-in] <title> - <reason>` text.
  - **Regions list.** A task pane mirroring Word's "Protected regions in this
    document", listing this message's clips; clicking one scrolls/selects it.
  - **Capture.** `CaptureExclusion.SetProcessWindows` on every visible
    `OUTLOOK.EXE` window while any region shows plaintext (whole-process exclusion,
    as PowerPoint; disclosed — Outlook's other windows are excluded too while a
    protected message is open).
- `PendingClipsPane.cs` / ribbon — **RUDRM tab → Authorized clips**, same shape as
  Word: for *sending*, the pane's job is "insert a protected clip into this message
  for the recipient(s)". The sender picks a grant (their own pending clip grants,
  `targetApp: "outlook"`), inserts the placeholder + stub reference at the cursor;
  the recipient's add-in does the read-time validation. For *reading*, received
  stubs render automatically on open (with a "Re-validate" action, as in Word).
- `ClipStore.cs` — stub read/write on the message property (and the text fallback).
- `DrmRibbon.xml` / `DrmRibbon.cs` — ribbon commands. Copy/Cut blocked when the
  selection touches a region; Print / Forward-with-plaintext / "send as attachment"
  handling per §Send-time strip. idMso names checked against Microsoft's Outlook
  control list (do not write from memory — the Word lesson,
  `office-addin/README.md:65-67`).
- `TestAutomation.cs` — Debug-only, gated on
  `HKCU\Software\RUDRM\EnableTestAutomation=1`, exactly as Word/PowerPoint. Release
  builds never compile it.

Reuse from `Rudrm.Office.Core` unchanged: `AgentClient`, `Models`
(`ClipPackage.Raw` round-trip, `OpenedClip` blocks/marks/pictures),
`CaptureExclusion.SetProcessWindows`, `RichLayout` (headings/lists/marks;
Word refuses paragraph marks in inline controls, Outlook body layout differs —
step 4 confirms), `PictureStitcher`. Pictures in email: reuse Word's in-memory
embed path if the Outlook body accepts it; PowerPoint's plaintext-temp-file path
(T-29) only if Outlook forces it — if it does, that is a new threat-model row, not
a silent reuse. Rich text only in v1 if picture embedding proves hostile; text is
the milestone's contract (§Acceptance).

### Send-time strip

Word cancels its own save, strips, saves, restores — synchronously, so no modal
dialog can save plaintext in between. Outlook has no equivalent save to cancel:
the dangerous moment is **dispatch** (and forward/reply-all with a rendered region).

- Hook `Application.ItemSend` (and the inspector's send/forward actions): if any
  region in the outgoing message shows plaintext, rewrite those regions to their
  placeholders (stub references stay), then let the send proceed. The message the
  recipient gets contains placeholders + stub references only.
- A *forward* or *reply* composed from a rendered message must strip the same way
  before dispatch — the forward inherits the stub, not the plaintext.
- Cancelling the send to ask the user would break flow and still race the reading
  pane copy; stripping silently is the Word precedent (Word never asks either — it
  just saves stripped). After send, the compose window closes; the sender's Sent
  Items copy holds the placeholder + stub, which re-renders for the sender too
  (they are also a validated reader) — acceptable and arguably correct.
- edge: a message composed, rendered, then **saved as draft** — drafts are saved
  stripped (placeholder only), plaintext re-renders on reopen. Same invariant as
  Word save: nothing on disk, nothing on the wire, holds plaintext.

### Reading without the add-in (fallback)

A stub opened in new Outlook / OWA / mobile / any MUA shows:

> [Protected content: requires the RUDRM Outlook add-in] \<title\>
> Open this item in classic Outlook with RUDRM installed, or view it at \<server\>/viewer/\<contentId\>

— i.e. the placeholder text is self-describing and carries the viewer link the
browser already uses for Tier E items that "open in the protected viewer". Tier E
content in a non-add-in client is never rendered (same rule as a browser tab,
T-20); Tier D content in such a client is the viewer's job, via the link. No new
web surface is needed: the link is the existing `/viewer/<id>` route.

### Sender flow (what the person does)

1. In the viewer, select a range (or take the whole item) → **Copy to Outlook…**
   (shown only if the tier allows `canClipOutlook`). `POST /api/clip` issues the
   grant as today, `targetApp: "outlook"`.
2. In classic Outlook compose, **RUDRM → Authorized clips → Insert at cursor**.
   The add-in redeems through the agent (sender's cert + device; server re-checks
   sender access) and inserts the placeholder + stub reference. The sender sees
   the plaintext locally while composing (they hold a valid lease); it is stripped
   at dispatch.
3. The recipient opens the email. Their add-in validates *them* (§Recipient
   validation) and renders, or leaves the placeholder with the reason.

Note the asymmetry vs. Word: step 2's redeem proves the *sender* may clip; step 3's
license proves the *reader* may read. Both checks exist; neither substitutes for
the other. The grant at step 1–2 is still sender-bound and single-use, exactly as
today — only the read-time license is reader-bound.

## Build steps

Each step ends runnable. Tests follow the existing pattern: Vitest API rows named
after test-plan IDs, Rust `cargo test`, C# smoke, then scripted real-app checks.

1. **Server: `canClipOutlook` + `targetApp: "outlook"` plumbing.**
   Migration for `policies.can_clip_outlook` (default false); `license-token.ts`
   types; `clip.post.ts` accepts `"outlook"` and checks the new flag; redeem
   re-check likewise; rights snapshot carries it; audit rows unchanged
   (`clip.granted`/`clip.redeemed` already log `targetApp`). Policy form + viewer
   types thread it through (`policy-form.ts`, viewer meta type). No behaviour
   change for word/ppt.
   *Proof:* `npm run db:generate` + migrate; unit/API tests — grant with
   `targetApp:"outlook"` refused 403 when flag off (mirroring P7-01), allowed when
   on; existing P7 rows still pass.

2. **Server: reader-bound license for email stubs.**
   Implement §Recipient validation B: given stub references (contentId + range)
   and the *reader's* cert + device signature, re-run `getEffectiveAccess()` for
   the reader, check tier/window/`canClipOutlook`/share range, and issue a clip
   license bound to the reader (or reuse `/api/license` with a clip target — decide
   here). `/api/clip/lease` must accept this license from the redeeming device
   only, as today. Audit: a new event type or `clip.redeemed` with the reader as
   actor — pick one and log `via: "outlook-read"` so the audit log distinguishes
   send-clips from read-renders.
   *Proof:* API tests — addressed reader leases the range; unaddressed user 403;
   share-range violation 403; revoked license 401 on next lease (mirrors P7-10);
   third-party forward (different cert) still 403.

3. **Agent: allow Outlook.**
   `authenticode.rs` (`OFFICE_CLIENTS` + test case), `device_service.rs:101`
   (`"outlook"`), `clip.rs:373-378`. Pipe ops unchanged.
   *Proof:* `cargo test` (new `office_client_rules` case: Microsoft-signed
   `OUTLOOK.EXE` ok, renamed Powershell still refused; purpose tests gain outlook).

4. **Core: stub model.**
   A `ClipStub` (contentId, range, title, offsets) beside `ClipPackage` in
   `Models.cs`, with `ToJson`/`FromJson`; `AgentClient` gains the read-time
   license call from step 2 (payload only — crypto stays in the agent). No
   Word/PowerPoint behaviour change.
   *Proof:* `dotnet build Rudrm.Office.Smoke`; smoke drives redeem/open for
   `targetApp:"outlook"` against a live agent (extend `Program.cs` dispatch).

5. **Add-in skeleton: `Rudrm.Outlook`.**
   VS template project, `ThisAddIn` + logging + registration, empty RUDRM tab.
   Register under `HKCU\Software\Microsoft\Office\Outlook\Addins\Rudrm.OutlookAddIn`
   (LoadBehavior 3, `.vsto|vstolocal` manifest) for dev, mirroring Word's dev setup.
   *Proof:* `MSBuild Rudrm.Outlook.csproj -restore`; Outlook loads the add-in,
   tab visible, log written, no agent running (graceful `hello` failure UI).

6. **Add-in: send-side insert + strip.**
   Pending pane lists `targetApp:"outlook"` grants (sender's cert via agent);
   Insert writes placeholder + stub property at cursor; `ItemSend` handler strips
   rendered regions before dispatch; draft-save strips likewise.
   *Proof:* scripted COM test (mirror `word-phase7.ps1` →
   `tests/manual/outlook-phase7.ps1`): create grant via `drm-client.mjs clip …
   outlook`, insert, send to a local test mailbox / `.eml` capture, assert no
   plaintext in the captured message and the stub reference survives SMTP.

7. **Add-in: read-side render + fallback.**
   Inspector-open hook renders each stub (placeholder → agent open → guarded
   region → renew at 80% → revert with reason). Non-add-in fallback text (§Fallback)
   is what's already in the body when the add-in is absent.
   *Proof:* scripted — receive the step-6 message as an addressed reader: renders;
   as an unaddressed user: placeholder + reason; revoke mid-read: reverts within
   one renewal tick; capture check (BitBlt over magenta backdrop, as
   `viewer-tier-e.mjs` does for the protected viewer).

8. **MSI.**
   `Rudrm.Outlook` component group in `Rudrm.wxs` (both registry views, mirroring
   `WordAddIn`/`PowerPointAddIn` at `:221-285`), `OutlookDir` in `build-msi.ps1`
   (`:71, :156`), `check-msi.ps1` assertion for the Outlook registration (mirror
   `:70-73`). Feature stays `Office` (no new feature tier).
   *Proof:* `build-msi.ps1` + `check-msi.ps1` clean; install on the P11 test VM
   (merges with P11-20…P11-27; the MSI install test is already outstanding).

9. **Docs + marketing.** (detailed in §Docs and marketing)

10. **Verification pass.**
    Full manual-test-plan phase 7 gains an Outlook section (rows P7-90…), run in
    real classic Outlook by script; UI blocking checks (copy/print/forward) by hand
    and recorded as such — same honesty bar as Word/PowerPoint today.

## Acceptance (observable, in real classic Outlook)

- [ ] A viewer user with `canClipOutlook` on their tier gets an enabled
      **Copy to Outlook…**; without it, disabled, and `POST /api/clip` with
      `targetApp:"outlook"` is 403.
- [ ] Sender in compose inserts a pending Outlook grant; the message body shows
      the placeholder + stub; local plaintext renders while composing.
- [ ] The sent message (captured `.eml`) contains **no plaintext** and no keys —
      placeholder + stub reference only (`grep` for the clip text: no match),
      surviving a real SMTP round trip (property or text encoding, per step 4/6
      evidence).
- [ ] An addressed recipient opens it in classic Outlook with the add-in: content
      renders (text v1; pictures if step 5/6 shows they embed in-memory),
      capture-excluded, renews at 80%, reverts on revoke/expiry/agent-stop.
- [ ] An unaddressed reader, a forwarded-to third party without access, and any
      reader after revocation see the placeholder with the reason — never content.
- [ ] The same message in new Outlook / OWA / mobile shows the placeholder +
      viewer link; Tier E content does not render there.
- [ ] Drafts and Sent Items hold no plaintext (reopen re-renders via lease).
- [ ] Audit log shows send-clip and read-render as distinguishable events with the
      correct actor (sender vs. reader).
- [ ] Word/PowerPoint flows unchanged: P7-01…P7-84 still pass; `cargo test`,
      Vitest clip rows, and the C# smoke remain green.

## Non-goals

- New Outlook, Outlook on the web, Outlook mobile add-ins (Office.js task panes):
  stub + viewer link only. No WebView/pipe path exists there.
- Purview/MIP labels or RMS integration of any kind.
- S/MIME or PGP transport encryption; SMTP security is unchanged — protection is
  at the content layer, as with Word clips.
- Offline reading of protected email (`maxOfflineGrace` remains unimplemented
  everywhere, `office-addin/README.md`).
- Copying between protected regions, the Tier E `DRM-Clip` clipboard format, and
  drag-out blocking (all already gaps for Word/PowerPoint; Outlook inherits them).
- A new MSI feature tier. Outlook rides the existing `Office` feature.

## Threat model changes

- **T-30 widened:** "genuine Word" becomes "genuine Word, PowerPoint, or Outlook".
  Code inside genuine Outlook (a macro-equivalent, an injected DLL, a hostile
  add-in running as the user) is still Outlook to the pipe check. Record the
  widening in the T-30 row when step 3 lands.
- **T-18 extended:** Outlook's own draft autosave / OST caching / undo history can
  hold rendered plaintext the same way Word's AutoRecover does. Drafts-on-disk are
  stripped by design (step 6), but the live inspector's undo stack and the local
  OST while the message is open are the same class of gap. Add as a bullet under
  T-18 (or a new row if the maintainer prefers) in step 9.
- **New surface worth a row (propose T-43):** email stubs are forwardable by
  design. The security claim is "a forwarded stub grants nothing by itself; the
  server re-validates every reader". Risks to record: (a) stub-reference
  enumeration — stub references are public, so access control rests entirely on
  the license check, never on stub secrecy; (b) sender-side metadata leak — the
  placeholder names the title to anyone holding the email, including
  unaddressed forward-ees (same leak class as a Word placeholder in a forwarded
  .docx; accepted there, accept here explicitly or redact titles in stubs —
  decide in step 9, default: keep title, disclose).
- T-29 (PowerPoint temp-file pictures) is untouched unless Outlook pictures force
  the temp-file path, in which case a parallel accepted-risk row is added.

## Docs and marketing

Docs follow the rule in `CLAUDE.md`: "Update the matching page whenever behavior
changes." Marketing follows `.agents/product-marketing.md` voice: candid, limits
next to strengths, never "prevents screenshots" for Tier D, and the anti-persona
line ("Mac or web Office") must be narrowed, not deleted (§Honesty notes).

### Site (`site/`)

| Page | Change |
|---|---|
| `site/install/office-addins.md` | Title → "Word, PowerPoint, and Outlook add-ins" (or "Office add-ins"); add the Outlook flow (send insert, strip-on-send, read-render, fallback); Outlook status row in the table; Outlook differences section (property storage vs CustomXMLPart, whole-process capture exclusion, no content controls); project-layout diagram gains the Outlook node; dev registration section gains the Outlook HKCU key. |
| `site/install/windows-msi.md` | Feature B description: "copy clips into Word, PowerPoint, and Outlook"; note the all-users registration and the classic-Outlook-only limit. |
| `site/install/msi-build.md` | `build-msi.ps1` builds three add-ins; `Outlook\` folder; check-msi asserts Outlook. |
| `site/install/agent.md` | Pipe-server row "Serves Word, PowerPoint, and Outlook"; Office-pipe section names `OUTLOOK.EXE`; the same-user injection limit mentions Outlook. |
| `site/install/quick-start.md` | Dev-build pointers gain `Rudrm.Outlook`. |
| `site/guide/index.md`, `site/guide/architecture.md`, `site/guide/deployment-overview.md` | "clip into Word or PowerPoint" → add Outlook; architecture diagram's add-ins node; office-addin/ row. |
| `site/guide/limits.md` | State the classic-Outlook-only boundary and the stub-in-email disclosure (title visible to forward-ees). |
| `site/reference/api.md` | `canClipOutlook` in the `policies[]` row (`:117`); `"outlook"` in the clips section (§Office clips, `:237-258`): targetApp values, reader-license endpoint from step 2. |
| `site/scenarios/clip.md` | New section (or a sibling scenario page): sender clips → stub travels → recipient validated. Renumber/retitle "4 · Clip a snippet to Word or PowerPoint" if Outlook folds in. Diagrams: `clip-arch/seq/wf.svg` gain the read-validate leg. |
| `site/security/threat-model.md` | T-30 widening; T-18 Outlook bullet; new stub-forwarding row (T-43 proposed); "Honest limits" Tier E row gains Outlook windows. |
| `site/verify/test-plan.md` | Phase 7 Outlook rows (P7-90…): grant policy, send-strip grep, recipient render, unaddressed placeholder, revoke-revert, capture check, fallback in new Outlook. Phase summary table row. |
| `site/verify/automated-tests.md` | `manual/outlook-phase7.ps1` row. |
| `site/run/clients.md` | Recipient-reading-email row: classic Outlook add-in + agent. |
| `site/.vitepress/config.ts` | Sidebar: "Word and PowerPoint add-ins" → "Office add-ins"; scenario text if the clip page is retitled. |
| `site/history/` | This design doc; the rich-clip design's add-in list is historical — leave it, link forward. |

### Repo docs

- `office-addin/README.md` — Outlook section mirroring "PowerPoint: what differs
  from Word": storage, guard instead of content controls, strip-on-send, capture
  scope, status table row, known gaps (OST/undo), dev registration + undo steps.
- `agent/README.md` — pipe client list gains Outlook; purpose table gains
  `"outlook"`.
- `CLAUDE.md` — "Clip grants + Office add-in" section: third app, recipient
  validation, strip-on-send; `canClipWord/canClipPpt` mentions gain Outlook; the
  milestone-7 status line.
- `docs/presentation/build.mjs` — slides naming "Word and PowerPoint" gain Outlook
  only where verified (slide at `:742` "Clipping into Word and PowerPoint", the
  capture row at `:256`, MSI slide at `:801-803`). Rebuild the deck; do not claim
  Outlook verification before step 10 passes.
- `site/guide/message-flows.md` (the diagrams live at `/message-flows.html`) —
  new/changed flow diagram for send-strip →
  read-validate (the `CLAUDE.md` rule: update the matching diagram whenever a flow
  is built or changes). Diagram 17 (print requests) is the existing pattern.

### Marketing (`.agents/product-marketing.md`, landing, deck)

- `.agents/product-marketing.md`: What it does (`:12`), use cases (`:31` →
  "Quoting protected text into Word, PowerPoint, or an email in classic Outlook
  without the plaintext ending up in the saved file or the sent mail"), glossary
  Clip row (`:99`), proof themes "Works where people are" (`:155`). Bump version,
  add a Changelog line, date it. Wording stays in brand voice: "clip into an
  email" is fine; "secure email" is not (implies transport encryption we don't do).
- `site/index.md` landing: the features grid says "Office add-ins" generically
  already (`:23`) — no change needed unless the hero copy is touched; `HomeLanding`
  component copy checked for Word/PowerPoint enumerations.
- Deck: see above. Only after step-10 verification, and keep the candid register
  ("classic Outlook", "nothing the server hasn't approved reaches the reader").

### Honesty notes (do not paper over)

- "Classic Outlook" everywhere the add-in is named. Never bare "Outlook" where it
  implies web/new- Outlook support. The anti-persona (`product-marketing.md:77`,
  "Mac or web Office") becomes "Mac or web Office, new Outlook" — classic desktop
  Outlook is now in, the rest stays out, and the docs say so.
- The stub is not secret and names the title. Every public surface (placeholder
  text, docs, deck) keeps the existing pattern: limits stated next to strengths.
- No claim of "encrypted email". The wire protection today is TLS via the server
  license path; the email itself is a pointer. Say exactly that.

## Open decisions

1. **Stub encoding:** named message property vs. placeholder-text encoding.
   Decided by step-6 evidence (does the property survive real SMTP/Exchange
   transport?). Default to text encoding if in doubt — it cannot be stripped.
2. **Read-time API shape:** reuse `/api/license` + `/api/lease` with an Outlook
   clip target, or a thin clip-specific reader endpoint over `issueLease`.
   Decided in step 2 by which keeps redeem's binding semantics unambiguous.
3. **Pictures in email v1:** in-memory embed (Word path) if Outlook's body object
   model allows; else text-only v1. Never the temp-file path silently (T-29 class).
4. **Stub title disclosure:** keep exact title in the placeholder (current Word
   behaviour, visible to forward-ees) or redact to contentId-only. Default: keep,
   disclose in threat model.
5. **Multiple recipients:** one stub serves all readers (validation is per-reader
   at read time) — no per-recipient stub variants in v1.

## Risks and mitigations

- **Outlook object model surprises** (the Word/PowerPoint lesson: paragraph marks,
  wrapper identity, no print-cancel event). Mitigation: steps 5–7 are scripted in
  real Outlook early; the send-strip grep (step 6) is the gating proof, run
  before any UI polish.
- **Property stripped in transit** → decision 1 fallback to text encoding.
- **Send strip raced by a modal dialog** (the Word lesson that made strip-save
  synchronous). Mitigation: strip inside `ItemSend` before dispatch, no dialogs
  in between; the scripted test sends through the real UI path once by hand.
- **Insider with the recipient's cert on the recipient's device** reads the mail —
  identical to Tier D's honest limit (the reader has the plaintext to render at
  all). Disclosed, not mitigated.
- **Scope creep toward new Outlook / OWA.** Non-goal, held. The fallback link is
  the whole answer there.
