# Rich content into Word and PowerPoint - design

Status: **built (2026-12-19, steps 1–4 done)** — rich Word/PowerPoint clips incl. pictures
(`clip-segments.ts` limits, `PictureStitcher`, `PictureTempFile`) are live; the "Done
2026-12-19" steps near the end of this file are the shipping record. The draft framing and
intent sections below are the original design. Live guidance: `CLAUDE.md`
("Creator & admin console" → Documents; "Clip grants + Office add-in") and
`office-addin/README.md`.

## Intent

Today a clip into Word or PowerPoint is plain text: no bold or italic, no headings, no lists, and no
pictures. Image items cannot be clipped at all. This design lets formatted text and images (from
image items and from documents) be clipped, with the protections the text clips already have.

## Hard constraints

- **Pictures are embedded in the Office document.** A picture is never a linked picture, and it is
  never loaded through HTML (no HTML paste, no `InsertFile` of an HTML page, no `img` URL). A linked
  picture would also need a URL, which would put plaintext or a fetch path outside the lease.
- **Nothing readable survives a save.** The saved `.docx` or `.pptx` holds only the key-free package,
  as now. The existing strip-save-restore covers pictures too (see "Saving").
- Everything else in CLAUDE.md "Clip grants + Office add-in" stays: two identities on every clip
  route, `issueLease` as the only lease path, keys only in the agent, capture exclusion in the add-in.

## What exists (read from the code, 2026-12-19)

- `POST /api/clip` refuses image items (`clip.post.ts`, "images can't be clipped into Office yet").
  `RulesEditor.vue` disables the Word and PowerPoint rights for image items.
- `POST /api/clip/redeem` sends only non-image segments. `/api/clip/lease` passes `textOnly: true`
  and `lease-core.ts` refuses a clip lease for an `image_tile`.
- The agent's `segment_text` returns one string per segment: `text_paragraph` as is, `rich_text`
  reduced to its `t` field. The block type (`b`) and marks (`m`) are thrown away. `OpenedClip`
  carries `paragraphs`, and `apply_trim` cuts those strings by UTF-16 offsets.
- A document's text block is JSON `{b, t, m}`. `b` is `p h1 h2 h3 bullet ordered quote code`; `m` is
  a list of `[start, end, mark]` with marks `b i u s c`. Offsets come from JavaScript strings, so they
  are UTF-16 code units, which is also what C# strings use.
- Document images are stored as 512 px PNG tiles with `tileLeft` and `tileTop`. The browser path
  watermarks each tile at serve time (`/api/segment`, `applyVisibleWatermark`), then re-encrypts it
  with the same key. The clip path never serves tiles, so it has no watermark step.
- Word writes a clip as text into a locked rich-text content control, with manual line breaks
  between paragraphs. PowerPoint writes it into a text box that shrinks to fit. Both revert to a
  placeholder when the lease fails, and both blank a region found without its clip.

## Design

### 1. Wire format: blocks, not paragraphs

The agent returns an ordered list of blocks to the add-in instead of `paragraphs`:

- text block: `{ index, type, text, marks }`, the same fields the server stores;
- picture block: `{ index, width, height, tiles: [{ left, top, png }] }`.

`apply_trim` keeps cutting by UTF-16 offsets, and now shifts and clips the marks with the text.
A trim only applies to a text block at either end of the range. If an end of the range is a picture,
the whole picture is included. Both programs ship in the one MSI, so there is no compatibility shim,
but `hello` should carry a protocol number so a stale add-in fails with a clear message, not a parse
error.

### 2. Server

- `clip.post.ts`: accept image items and documents. The "no text in that range" check goes, since a
  range that holds only pictures is now clippable. Everything else it checks stays.
- `redeem.post.ts`: send image tiles too. For each tile the server decrypts it with the stored key,
  burns in the visible watermark (the same `applyVisibleWatermark` the viewer path uses: person,
  time, short id) and re-encrypts it with the same key and a fresh IV, as `/api/segment` does. The
  package therefore holds a watermarked tile that names the person who clipped it. The response also
  carries each tile's position and the picture's size.
- `lease-core.ts` and `/api/clip/lease`: drop `textOnly`. The clip lease still covers only the
  segments named in the redeemed package. A lease on the browser channel for a clip license is still
  refused.
- Rights: no new column. `canClipWord` and `canClipPpt` govern everything in the item. See decision 2.
- Limits: a cap on picture count and total picture bytes per clip, checked at `POST /api/clip` and
  at redeem, so one clip cannot be an unbounded pipe message.
- Audit: `clip.redeemed` gains the number of picture tiles. The audit-shipper lift list and
  `template-audit.json` get the key only if we want to chart it.

### 3. Agent

`segment_text` becomes `segment_block`: it parses `rich_text` into `{type, text, marks}` and keeps
image tiles as bytes. Picture bytes are zeroized after the reply is written. `apply_trim` is extended
for marks. Stitching tiles is left to the add-in (see 4), so the agent needs no image crate.

### 4. Add-ins

**Shared core (`Rudrm.Office.Core`)**

- `Models.cs`: `OpenedClip` gets `Blocks` in place of `Paragraphs`.
- A tile stitcher using `System.Drawing` (part of .NET Framework 4.8, so no new dependency) that draws
  the tiles into one bitmap and returns PNG bytes in memory.
- A content hash of the blocks (SHA-256 over type, text, marks and picture bytes). Lease renewal
  today compares the paragraph lists and re-renders only on change. With pictures, re-inserting on
  every renewal would flicker and fill the undo stack, so renewal compares hashes.

**Formatting without HTML.** Both add-ins set formatting through the object model, never by pasting
markup.

| Block or mark       | Word                                                | PowerPoint                |
| ------------------- | --------------------------------------------------- | ------------------------- |
| `h1`, `h2`, `h3`    | built-in Heading 1 to 3 styles                      | bold, 28/24/20 pt         |
| `bullet`, `ordered` | list format on the paragraph                        | `ParagraphFormat.Bullet`  |
| `quote`             | indent and italic                                   | indent and italic         |
| `code`              | Consolas                                            | Consolas                  |
| marks `b i u s`     | `Font.Bold`, `Italic`, `Underline`, `StrikeThrough` | same on `TextRange2.Font` |
| mark `c`            | Consolas on the span                                | same                      |

**Embedding pictures.**

- _Word_: `Range.InsertXML` with a Flat OPC package that carries the PNG as base64 binary data and an
  inline drawing that references it by embed id. The picture is embedded in the document, there is
  no file, no clipboard and no link. After insertion, the add-in checks `InlineShape.Type` is
  `wdInlineShapePicture` (not `wdInlineShapeLinkedPicture`).
- _PowerPoint_: the object model has no in-memory picture insert (`InsertXML` does not exist on
  its shapes). The least bad option is `Shapes.AddPicture(file, LinkToFile: false, SaveWithDocument:
  true)` from a temp file in a per-user folder with an owner-only ACL, written, inserted, then
  overwritten and deleted in a `finally`, with a sweep of leftovers at add-in start. The picture is
  embedded, not linked, and `Shape.Type` is checked to be `msoPicture`, not `msoLinkedPicture`. The
  plaintext sits on disk for a few milliseconds. See decision 1. The clipboard is worse (clipboard
  history and cloud sync), so it is not an option.

**Regions.** A picture belongs to its clip's region, so everything keyed by license id (render,
revert, strip, guard) covers it: reverting replaces text and pictures with the placeholder, and the
PowerPoint guard blanks any picture shape that carries a clip tag without its clip. In Word the
control holds text and pictures together. In PowerPoint a clip with pictures is a text box plus one
tagged picture shape per picture, moved and resized as a group.

**Saving.** Strip-save-restore already replaces each region with the placeholder before Word saves
and puts it back after. With pictures the strip removes them (nothing readable in the file), and the
restore inserts them again from the add-in's in-memory blocks. `word-phase7.ps1` and `ppt-phase7.ps1`
gain the check that the saved file has no `word/media` or `ppt/media` entries and no drawing.

**Picture commands.** A picture adds ways out that text did not have: right-click Save as Picture,
Copy and Cut on the picture, Edit Alt Text (which would show nothing sensitive, but is a surface),
and in PowerPoint Save as Picture. The existing copy, cut, print and save-as repurposing has to be
extended to the picture context menus, and `office-addin/README.md`'s gap list (AutoRecover
snapshots, drag-out, undo history) gets stronger because the snapshot can now contain the picture.

### 5. Viewer and console

- `RulesEditor.vue` stops disabling the Word and PowerPoint rights for image items.
- The viewer's **Copy to…** menu follows the policy as before. Its clip message names what went (text,
  pictures).
- The Authorized clips pane lists a clip with a short summary, for example "2 paragraphs, 1 picture".

## Threat model additions (site/security/threat-model.md)

- Plaintext pictures live in the Office process's memory, as text does.
- PowerPoint: a plaintext temp file for milliseconds (decision 1).
- AutoRecover and undo can capture a picture (already a listed gap for text).
- Picture context-menu commands (above).
- The per-tile watermark is not seamless across tile edges, an existing limit of the viewer path.
- None of this resists a phone camera or a signed-in user's own tooling. Do not claim more.

## Tests

- Vitest (`tests/api`): `POST /api/clip` accepts an image item and a document with images; redeem
  returns tiles; leasing and decrypting a tile through the clip route gives a PNG of the right size
  that differs from the stored original (watermark present); the browser lease route still refuses
  a clip license; a share range that excludes a picture's segment is still enforced; a policy that
  forbids the target app still refuses; the audit row counts tiles.
- Rust (`cargo test`): block parsing for each type, marks surviving a trim, an image block passing
  through, zeroization of the buffer.
- C# smoke (`Rudrm.Office.Smoke`): the stitcher puts tiles at the right offsets; the block hash is
  stable.
- Office scripts: Word and PowerPoint insert a rich document, assert heading style and bold on the
  right ranges, assert pictures are embedded (`InlineShape.Type`, `Shape.Type`, never linked), save
  and unzip to check no media and no plaintext, reopen to a placeholder, then revoke.
- By hand: the picture context menu commands, AutoRecover, drag-out.

## Order of work

Each step ships on its own.

1. Wire format and agent: blocks for text, with marks. Word and PowerPoint formatting. No pictures.
   **Done 2026-12-19** (not yet run in real Office).
2. Server and agent: picture tiles, watermark at redeem, limits. **Done 2026-12-19**: API tests
   P8-46, P8-48, P8-49 pass, full suite green.
3. Word pictures (Flat OPC), then the picture commands. **Done 2026-12-19**: `PictureStitcher`
   (tiles to one PNG, `System.Drawing`), `FlatOpc` (the picture as base64 inside the package, no
   link), a `U+FFFC` marker per picture in `RichLayout`, `Range.InsertXML` over each marker, the
   signature compares picture hashes, and `WindowBeforeRightClick` cancels the menu on protected
   content. Smoke has 13 checks; `tests/manual/word-pictures.ps1` passed in real Word (embedded,
   none in the saved `.docx`, reopen, revocation). **Not checked by hand**: P7-85 (right-click and
   keyboard copy on a picture), AutoRecover, drag-out of the picture.
4. PowerPoint pictures (temp file). **Done 2026-12-19**: `PictureTempFile` (owner-only folder under
   `%LOCALAPPDATA%\RUDRM\tmp`, zero-overwrite and delete, sweep at add-in start), one tagged
   picture shape ("slot") per picture beside the text box, a gray placeholder box in saved files,
   the guard re-asserts slots, and strays are blanked. `tests/manual/ppt-pictures.ps1` passed in real
   PowerPoint (embedded, no media in the saved `.pptx`, reopen, revocation, empty tmp folder);
   `ppt-phase7.ps1` still passes. **Not checked**: right-click, copy and drag-out on a picture.
5. Docs: test plan phase 7, `message-flows.html` (clip flow), CLAUDE.md (every "text only" line),
   `office-addin/README.md`, the threat model.

## To confirm first (not yet checked)

- Why Word joins paragraphs with manual line breaks instead of paragraph marks. Headings and lists
  need real paragraphs, so this decides how formatting is built.
- Whether the segments table already stores a picture's width and height, or only tile positions.
- What the add-ins already do for context menus (the copy and print repurposing may or may not cover
  picture menus).
- Whether `hello` has a protocol number.
- That the marks offsets in `rich_text` are UTF-16 as assumed (a Rust test should pin it).

## Decisions (2026-12-19)

1. **PowerPoint pictures: accepted with a plaintext temp file** for a few milliseconds (owner-only
   folder, overwritten then deleted, swept at start). It must be stated plainly in the operator
   documentation and the threat model, not only here: `site/install/windows-msi.md`, the Office
   section of `site/security/threat-model.md` and `office-addin/README.md` each say that PowerPoint
   writes a decoded picture to disk briefly and that Word does not.
2. **Rights: the existing Word and PowerPoint rights** cover pictures. No new right.
3. **Watermark: burned in per tile at redeem.** The code keeps it in one place so stamping the
   stitched picture instead can be switched on later.
4. **Limits: proposed, still to confirm.** At most 10 pictures and 25 MB of tile data per clip,
   as constants. They exist because one redeem response carries every tile (decrypted, watermarked
   and re-encrypted by the server), travels through the named pipe in one reply, sits in Office
   memory, and is stored, encrypted, inside the saved Office file. The numbers are a starting
   guess, not measured.
