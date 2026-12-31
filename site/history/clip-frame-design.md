# Viewer number as a frame around Word clips - design

Status: **built** (2026-12-30). Checked in real Word with `Rudrm.Word.Live.exe --layout`.

## Intent

Word shows the viewer's number in page headers and footers, which are easy to delete. Show it instead
as a frame around the protected content, inside the locked content control, so it can't be casually
removed and moves with the content.

Goals: the number on all four sides of a clip; no header or footer marks; no "Shown to" lines inside
a framed clip.

Not goals: any change to PowerPoint, Outlook, the browser viewer or the server. This is still
deterrence (threat model T-14): cropping, retyping or a tampered add-in gets round it.

## Approaches

1. **A table frame inside the locked control (chosen).** Moves and locks with the content. The content
   gets a little narrower.
2. **Number rows above and below, plain lines at the sides.** Simpler, but cropping top and bottom
   removes the number.
3. **Floating text boxes around the control.** Looks like PowerPoint's ring, but the boxes can be
   selected and deleted and drift when text reflows.

## Design

- The frame is a table: the number repeated along the top and bottom rows and running vertically down
  narrow side cells, the content in the middle, in small grey text.
- Columns, tables and pictures in the clip sit inside the middle cell.
- A short clip (one plain paragraph of at most 200 characters, no picture) still goes mid-sentence,
  with `[Shown to 4821093]` after it, as now. It can't have a frame. Everything else is framed,
  including a single long paragraph or a picture, which today also goes mid-sentence.
- Word asks the agent to leave the text alone (`pageMarks`, as PowerPoint does) and adds the number
  itself. The agent does not change.
- No number means the content is not shown, as now.
- `PageMarks.cs` and the forced Print Layout view are removed.
- A clip already in a document mid-sentence keeps that shape and shows `[Shown to 4821093]`.

## Left to the builder

- How the sides repeat on a clip that crosses pages. To be tried in real Word first; one table row per
  paragraph is the likely answer.
- Exact sizes and spacing.

## Proof

- Core tests for the frame's XML.
- `Rudrm.Word.Live` in real Word: frame present, inside the control, gone from the saved file, no
  header or footer shapes. Replaces check P7-103.
- `tests/manual/word-phase7.ps1`, and a hand look at a multi-page clip.

## Pages to update when built

`verify/test-plan.md`, `install/office-addins.md`, `security/threat-model.md` (T-14),
`history/clip-text-mark-design.md`, `office-addin/README.md`, and the clip section of `CLAUDE.md`.
