# Visible viewer line in clipped text - design

Status: **built** (2026-12-27). Checked: `cargo test`, `p14-outlook.test.ts` (P14-09). Not yet run in real
Word, PowerPoint or Outlook (P7-53, P7-54, P14-26).

**Changed 2026-12-28 for Word** (user's decision): the number is at the top and bottom of every page
(`Rudrm.Word/PageMarks.cs`), not in the text. PowerPoint and Outlook work as described here.

## Intent

Text clipped into Word, PowerPoint or a protected email carries nothing that says who is looking at
it: only picture tiles are watermarked (`utils/clip-segments.ts`). A photo of clipped text cannot be
traced. Add a visible line, `Shown to 4821093`, using the viewer's 7-digit user number, as the
viewer already does around its own text.

This is deterrence, like the viewer's mark. It is not the forensic watermark of threat model T-14.

## Goals

- Every clip that contains text shows the line, in Word, PowerPoint and the Outlook window.
- The number is that of the person the lease was issued to, not of whoever made the clip.
- The line repeats, so cropping a photo to one passage is less likely to remove it.

Not goals: Morse or an invisible mark, any change to picture watermarks, any change to the browser
viewer.

## Approaches

1. **rudrm-agent adds the line to the text it hands to Office (chosen).** All three apps already lay
   out the same list of blocks from `open`, so no add-in changes. One place to test.
2. **Each add-in draws its own line.** Could look better (a footer or a faint shape), but it is three
   implementations, and a separate shape in PowerPoint is one more thing to guard.
3. **The server writes it into the text at redeem**, as it stamps pictures. The mark would name the
   clipper's redeem, would need text segments re-encrypted, and snippet trimming
   (`apply_trim`, character offsets) would cut it off or shift.

## Design

**Server.** `POST /api/clip/lease` also returns `userNumber`, read from `users` for the
authenticated caller. No schema change. Email clips use the same route, so a reader sees the
reader's own number.

**Agent** (`agent/src/clip.rs`, `open`). After decrypting and after `apply_trim`, insert paragraphs
of type `p`, text `Shown to NNNNNNN`, marked italic:

- before the first text block, after the last, and before every fifth block between;
- never as a paragraph between two `ordered` blocks, because that would restart the list's numbering;
  there the mark goes on a new line inside the item before the gap;
- for a clip that is one `p` block of at most 200 characters with no line break and no picture, as
  `[Shown to NNNNNNN]` after the text, so a phrase inserted mid-sentence does not break the sentence;
- not in a clip with no text (its pictures are already marked).

The add-ins order blocks and pictures by `index` and refuse duplicates, so the agent doubles every
index (`2n+1`) and gives each inserted line a free even number.

**If the server sends no valid number** (not seven digits), `open` fails and the clip stays a
placeholder: no mark, no text.

**Add-ins.** No code change. The line is inside the protected region, so it is locked with the text,
removed from the file on save, and restored on reopen.

## Since 2026-12-30

The header and footer marks alone were easy to delete, so a Word clip carries the lines in its
locked text again, as well as the page marks. PowerPoint runs the number around all four sides of
the region instead of adding lines. The agent therefore sends `viewerNumber` with every `open`;
`pageMarks` only says to leave the text alone, and only PowerPoint sends it.

## Limits

- An agent from before this change ignores the field and shows text without the line. The server
  cannot tell, because there is no agent version check. Upgrade the MSI to enforce it.
- A new agent against an old server shows no clips. Upgrade the server first.
- Someone who controls the PC and tampers with the agent can leave the line out.
- A tight crop between two lines, or retyping, removes it.
- A single very long paragraph is marked only above and below.
- A region sized before the upgrade now holds more text: PowerPoint shrinks it to fit, and Word
  documents can repaginate.

## Proof

- `cargo test`: placement (first, last, every fifth, ordered lists, pictures between, no text),
  unique and ordered indexes, missing or malformed number refused.
- API suite: `/api/clip/lease` returns the caller's own number, including for an email clip read by
  someone else.
- `word-phase7.ps1` and `ppt-phase7.ps1`: the line shows, and is not in the saved file.
- Outlook by hand. Outlook clips have not yet been run in real Outlook at all.

## Pages to update when built

`security/threat-model.md` (T-14 note), `verify/test-plan.md`, `public/message-flows.html` if it
lists the lease reply, `office-addin/README.md`, and the clip section of `CLAUDE.md`.
