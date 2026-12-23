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


## Original design (superseded — do not implement)

Everything below the Revisions in the original draft of this document has been
**removed**. In the original design, decrypted text was written into the received
and composed mail item, protected with a recipient-bound stub, and stripped again
before dispatch (`ItemSend`, §Send-time strip), with whole-process capture
exclusion on `OUTLOOK.EXE`. The 2026-12-22 review revoked that design: Outlook
autosaves bodies to the OST and syncs them to the server, so a send-time strip
cannot cover a received message. **Plaintext never enters a message** — the
revisions above are the design that was built. If you are reading this file to
implement something, implement the revisions, not this section.

## What shipped (2026-12-22)

- `POST /api/clip` with `targetApp: "outlook"` (policy `canClipOutlook`,
  migration 0021) returns a public reference; the sender pastes placeholder +
  `[RUDRM:<ref>]` into any mail client. No grant, no pending pane, no send hook
  in Outlook.
- The reader's `office-addin/Rudrm.Outlook` add-in sends the reference to the
  agent (`read` op), which calls `POST /api/clip/read` (reader cert + device
  signature; shares `utils/clip-issue.ts` with redeem) and shows the content in
  `ProtectedClipForm` (`Rudrm.Office.Core`) — in the add-in's own window, never
  written into a message.
- Tests: `tests/api/p14-outlook.test.ts`, `EmailClipTests.cs`. Threat model:
  T-30 widened to genuine Outlook, T-43 recorded (forwardable stubs; the server
  re-validates every reader), T-18 gaps (OST/undo) inherited from Word.
- **Not yet run in real Outlook** (test-plan P14-20 to P14-25). Marketing and
  the deck are unchanged until it is verified.

## Decisions the revisions settled

The original "Open decisions" are closed by the revisions: stub encoding is the
text marker (revisions 3/5 — the range is not a security boundary, validation is
per-reader at read time, one stub serves all readers); the read-time API is
`POST /api/clip/read` (revision 4); pictures are shown in-memory in the add-in
window, no temp file (revision 6); the title stays in the placeholder
(revision 7, disclosed in the threat model).

## Non-goals (still true)

- Classic Outlook desktop only. New Outlook, Outlook on the web and Outlook
  mobile get the stub-plus-viewer-link fallback, nothing more.
- No Microsoft Purview/MIP, no S/MIME or PGP transport encryption — the email
  is a pointer; protection is at the content layer.
- No offline reading (`maxOfflineGrace` is unimplemented everywhere), no
  copying between protected regions, no `DRM-Clip` clipboard format, no new
  MSI feature tier (Outlook rides the existing `Office` feature).

## Honesty notes (live rules, retained)

- "Classic Outlook" everywhere the add-in is named; never bare "Outlook" where
  it implies web/new-Outlook support. The anti-persona "Mac or web Office"
  becomes "Mac or web Office, new Outlook".
- The stub is not secret and names the title: a forwarded stub grants nothing
  by itself, but anyone holding the email sees the title. Limits are stated
  next to strengths on every public surface.
- No claim of "encrypted email". Say exactly that the mail is a pointer and
  the server re-validates every reader.
- Marketing copy (`.agents/product-marketing.md` "What it does", use cases,
  glossary Clip entry, "Works where people are"; the landing page; the deck)
  gains Outlook only after real-Outlook verification, in that candid register:
  "clip into an email" is fine, "secure email" is not.
