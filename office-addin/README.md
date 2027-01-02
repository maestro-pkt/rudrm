# office-addin

plan.md §7 (milestone 7): the Word, PowerPoint and Outlook add-ins, plus an Office-independent
core they share. **Word and PowerPoint are verified in their Office app by script; the UI blocking
checks are still by hand. Outlook has not yet been run in real Outlook.**

```mermaid
flowchart LR
  subgraph dotnet["Builds with dotnet build"]
    core["Rudrm.Office.Core<br/>SDK-style net48<br/>rudrm-agent pipe client, wire models,<br/>capture exclusion (P/Invoke)"]
    smoke["Rudrm.Office.Smoke<br/>console smoke test of Core<br/>against a live agent"]
  end
  subgraph vs["Builds with Visual Studio 2026 MSBuild<br/>+ the Office/SharePoint workload"]
    word["Rudrm.Word<br/>VSTO Word add-in<br/>(assembly/namespace Rudrm.WordAddIn)"]
    ppt["Rudrm.PowerPoint<br/>VSTO PowerPoint add-in<br/>(Rudrm.PowerPointAddIn)"]
    outlook["Rudrm.Outlook<br/>VSTO Outlook add-in<br/>(Rudrm.OutlookAddIn)"]
  end
  agent(["rudrm-agent pipe-server"])

  smoke --> core
  word --> core
  ppt --> core
  outlook --> core
  core -- "named pipe rudrm-agent.#lt;USERNAME#gt;" --> agent
```

`Rudrm.Word` was created from Visual Studio's own `VSTOWord15AddInV4` template (tokens
substituted by hand). The namespace is `Rudrm.WordAddIn`, not `Rudrm.Word`: inside a namespace
called `Rudrm.Word`, the template's `using Word = Microsoft.Office.Interop.Word` alias would be
shadowed. The Core namespace `Rudrm.Office` shadows an `Office =` alias the same way, which is
why the add-in uses `Mso =` for `Microsoft.Office.Core`.

## How it works

The add-in never talks to the server and never holds a key. Every server call goes through
`rudrm-agent pipe-server` over `\\.\pipe\rudrm-agent.<USERNAME>` (see `agent/README.md`).

1. In the viewer, the user picks "Copy to Word". The viewer calls `POST /api/clip` (user mTLS
   cert), which checks the tier's `canClipWord` right and issues an ML-DSA-signed, single-use
   clip grant that has to be redeemed within 10 minutes. With text selected, the grant covers
   the selected paragraphs; without a selection, it covers the whole item. The buttons are
   disabled when the tier's policy doesn't allow the clip. For scripts:
   `node tests/manual/drm-client.mjs clip <who> <contentId> word`.
2. **RUDRM tab → Authorized clips** lists the signed-in person's grants (agent `pending`); a
   read-only **Signed in as** box at the top shows whose (agent `hello`). rudrm-agent takes the
   person's RUDRM certificate from the Windows store (the registered user, switched from the
   agent's tray icon or `rudrm-agent user set`) and presents it alongside a device signature. A
   grant made from a highlighted part of the text is listed as "selected text" and inserts only
   those characters.
   Choosing **Insert at cursor** redeems the grant (agent `redeem`). The result is a key-free
   package: the clip license, bound to the person's cert and naming the device, plus the text
   segment ciphertext.
3. The package goes into a CustomXMLPart (`urn:rudrm:clips:v1`). A locked rich-text content
   control tagged `rudrm:<licenseId>` marks where the clip sits. Clicking a clip in the pane's
   **Protected content in this document** list scrolls to it and selects it (Word), or goes to
   its slide and selects its shapes (PowerPoint).
4. The agent's `open` leases keys, decrypts, and returns plaintext. The add-in writes it into
   the control, re-locks it, and renews at 80% of the TTL. If a renewal fails (revoked,
   expired, window closed, agent gone), the region reverts to
   `[Protected content: requires RUDRM add-in] <title> - <reason>`.
5. **Save:** the add-in cancels Word's save and does its own instead. It strips every region to
   its placeholder, saves (showing Save As when Word would have), then restores the plaintext,
   all synchronously, so no dialog in between can save plaintext. Closing the document prompts
   through the add-in for the same reason. AutoSave is turned off for these documents. While a clip shows,
   Word's AutoRecover and drag and drop are off too, in every open Word document, and the pane says
   so. The person's own settings come back when no clip shows, or at the next start after a crash. If
   AutoSave or, in Word, one of these settings can't be turned off, the region stays a placeholder.
6. **Blocking** (`DrmRibbon.xml`): Copy and Cut are blocked when the selection touches a region.
   Print, quick print, send as attachment, email as PDF, and screen clipping are blocked while
   plaintext is shown, and so is `DocumentBeforePrint`. The backstage Print, Share and Export
   tabs are hidden while plaintext is shown. The idMso names were checked against Microsoft's
   Word control list (OfficeDev/office-fluent-ui-command-identifiers, Office 2016). Backstage
   _tasks_ such as `FileSaveAsPdfOrXps` can't be repurposed, which is why those tabs are hidden.
7. **Capture:** `WDA_EXCLUDEFROMCAPTURE` is set on the document's windows while any region shows
   plaintext. The add-in sets it in-process because it runs inside WINWORD.EXE. The agent can't
   do this: milestone 6 showed that `SetWindowDisplayAffinity` fails on another process's window.

## Status

| Piece                                                        | State                                                                                                                                                                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Server: `POST /api/clip`, `/api/clip/{pending,redeem,lease}` | **Verified live** (see `site/verify/test-plan.md` phase 7)                                                                                                                                                                                       |
| Agent: `pipe-server` redeem/open/renew/close                 | **Verified live**, including Rust↔Node ML-KEM interop                                                                                                                                                                                            |
| `Rudrm.Office.Core` + Smoke                                  | **Verified live** against the agent                                                                                                                                                                                                              |
| `Rudrm.Word`                                                 | **Runs in Word.** Scripted checks passed (`tests/manual/word-phase7.ps1`): insert and render, no plaintext in the saved `.docx`, reopen renders again, revocation reverts. Copy/print blocking and capture exclusion are not yet checked by hand |
| `Rudrm.PowerPoint`                                           | **Runs in PowerPoint** (2026-12-08): `tests/manual/ppt-phase7.ps1` passes insert, capture exclusion (editing and slide show), no plaintext in the saved .pptx, reopen, revocation. Copy/print/Save As blocking not yet checked by hand           |

Not built, by design or not yet:

- Copying between protected regions (plan.md: "re-wraps the content as a new protected region").
- The Tier E `DRM-Clip` clipboard format. The pending pane covers both tiers.
- Offline grace (`maxOfflineGrace`): leases need the agent and the server every time.
- Programmatic `Document.SaveAs2` from other code is canceled, failing safe: `DocumentBeforeSave`
  doesn't carry the target path, so the add-in can't redo that save stripped. Callers need
  `ClipManager.SaveStripped(doc, false, path)` instead (the test automation's `SaveAs` uses it).

Known gaps to record rather than paper over:

- **PowerPoint's AutoRecover can keep a copy of a clip that is on screen.** PowerPoint reads that
  setting only at start, so the add-in can't change it; the pane warns while it is on. Turn it off
  with `deploy/policy/office-autorecover.reg` or Microsoft's Office templates.
- PowerPoint pictures pass through a plaintext PNG in `%LOCALAPPDATA%\RUDRM\tmp` for milliseconds
  (the object model can't take a picture from memory). The folder is owner-only; the file is
  zeroed and deleted, and swept at start-up. A process that can read your profile in that window,
  or after a crash before the next start, can read the picture.
- Dragging a region's text out of PowerPoint into another program isn't blocked.
- The undo stack is cleared after each render, so the user's own undo history goes too.
- Capture exclusion stops OS capture APIs, not a phone camera.
- **Any same-user process can automate Word over COM** and read a region's text while it is
  rendered (`Document.Content.Text`). This comes with rendering plaintext into a Word document
  at all. The add-in can't stop it, and it is the same class of limit as Tier D's "the browser
  has the plaintext".
- `TestAutomation.cs` (Debug builds only, and only with
  `HKCU\Software\RUDRM\EnableTestAutomation=1`) lets a script insert grants and save. Never
  ship it enabled. Release builds don't compile it.

Bugs found by the first real runs in Word (both fixed, and noted in the code):

- **Inline content controls refuse paragraph marks.** The region is created inline at the
  cursor, so the add-in joins paragraphs with line breaks (`\v`). With `\r`, Word throws
  "One of the values passed to this method or property is incorrect". A clip is now counted
  as shown only after its text is written.
- **The same document can arrive as different .NET wrappers.** The `Document` passed to
  `DocumentOpen` isn't reference-equal to `Application.ActiveDocument`, so documents are now
  matched by COM identity (`ClipManager.SameComObject`). A reopened document's clips were
  invisible until this was fixed.

Event-handler exceptions go to `%TEMP%\rudrm-word.log` (`AddInLog.cs`) instead of escaping into
Word as modal dialogs.

## Send to RUDRM (Word)

**RUDRM tab → Send to RUDRM** sends the open document to RUDRM as a **held** item with no
recipients, then opens its page, where you set the rules and people and press **Release**. The Word
file is not saved or changed, and stays unprotected.

`Rudrm.Office.Core/WordToHtml.cs` converts Word's XML to what `server/server/utils/document.ts`
accepts. A dialog lists what is left out or simplified (text boxes, charts, equations, comments, a
table inside a table...) before anything is sent. Hidden text and field codes are never sent. A
document with a RUDRM clip in it, or with tracked changes, is refused. rudrm-agent sends it
(`submit`), and builds the request itself. Test in real Word: `tests/manual/word-send.ps1`.

## PowerPoint: what differs from Word

`Rudrm.PowerPoint` (namespace `Rudrm.PowerPointAddIn`) follows the Word add-in's design. Each
point below is documented in its `ClipManager.cs`:

- **Region.** A text box on the current slide, tagged `RUDRM=<licenseId>`. Tagged shapes are
  found inside groups too, so grouping a region can't hide it from the save strip. The package
  is stored in `Presentation.CustomXMLParts`, the same format as Word. plan.md says Tags; a
  CustomXMLPart holds the same data without size limits.
- **No content-control lock.** A region moves and resizes like any text box (since
  2026-12-10; `Shape.Locked` used to stop that), and its text shrinks to fit. Its _text_ can't
  be edited: text editing in a region is deselected in `WindowSelectionChange`. A region that
  lands in a presentation without its clip (dragged into another window) is blanked to the
  placeholder within a second. A 1-second guard rewrites
  any region whose text was edited or undone. PowerPoint has no API to clear the undo stack,
  so Ctrl+Z after a revert can show old plaintext for up to one tick. Capture exclusion stays
  on during that tick.
- **Save.** `PresentationBeforeSave` doesn't say whether the user chose Save As. So the
  FileSaveAs command (F12) is repurposed to the add-in's own stripped save, and the backstage
  Save As tab (`TabSave`) is hidden while the presentation holds clips. FileSave is taken over for a
  file never saved before (and Word takes over both), so that only one dialog shows.
- **Capture.** `WDA_EXCLUDEFROMCAPTURE` is set on _every_ visible window of POWERPNT.EXE while
  any region shows plaintext (`CaptureExclusion.SetProcessWindows`). This covers the slide
  show and presenter view, which are separate windows, and the guard re-applies it as windows
  come and go.
- **No print event to cancel.** PowerPoint's `PresentationPrint` can't cancel, so blocking
  relies on the repurposed print commands and the hidden backstage tabs.

Event errors go to `%TEMP%\rudrm-powerpoint.log`.

## Outlook: read-only

`Rudrm.Outlook` (namespace `Rudrm.OutlookAddIn`) adds one ribbon button, **RUDRM → Show protected
content**, on the main window and on an open message. It reads `[RUDRM:…]` markers from the body
(`Rudrm.Office.Core/ClipReference.cs`) and opens `ProtectedClipForm` (also in Core, so the unit
tests drive it). It **never writes to a message**: no plaintext for Outlook to autosave or sync,
so no send-time strip. The window is excluded from capture before it shows anything, its text box
drops copy, cut and every non-navigation key, pictures go in from memory as RTF, and each clip
renews at 80% of its lease. Senders paste a reference from the viewer; there is no send-side code.
Not yet run in real Outlook. Design: `site/history/outlook-clip-design.md`.

## Building

```sh
dotnet build office-addin/Rudrm.Office.Smoke        # Core + smoke test
"C:/Program Files/Microsoft Visual Studio/18/Community/MSBuild/Current/Bin/MSBuild.exe" \
  office-addin/Rudrm.Word/Rudrm.Word.csproj -restore -p:Configuration=Debug
```

Unit tests (Windows, no Office needed): `dotnet test office-addin/Rudrm.Office.Tests` for the core,
and `dotnet test office-addin/Rudrm.Office.AddIns.Tests` for the three add-ins. The latter compiles
their sources against the Office interop assemblies from NuGet, with mocked Office objects; a new
source file it should cover has to be linked in its `.csproj`.
Tests that open a clip answer the agent's pipe themselves (`FakeAgent`), and message boxes go
through `ClipManager.ShowMessage`, which they replace. The tests that put pictures on a slide are
skipped under Mono: the picture's temporary file needs Windows' folder permissions.

The VSTO build needs Visual Studio Community/Professional with the "Office/SharePoint
development" workload, **not** Build Tools. The Build Tools Office workload doesn't ship
`OfficeTools\Microsoft.VisualStudio.Tools.Office.targets`; this was confirmed on the
development machine.

### Signing and registration (dev machine)

VSTO won't build without signed ClickOnce manifests. On the development machine:

- A self-signed code-signing cert, "RUDRM Dev Add-in Signing (local, self-signed)", is in
  `Cert:\CurrentUser\My`. Its thumbprint is set in `Rudrm.Word/Rudrm.Word.csproj.user`, which is
  machine-specific and gitignored. To make your own:
  `New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=..." -CertStoreLocation Cert:\CurrentUser\My`.
- The add-in is registered for the current user under
  `HKCU\Software\Microsoft\Office\Word\Addins\Rudrm.WordAddIn`, with `LoadBehavior` 3 and
  `Manifest` set to `file:///S:/DRM/office-addin/Rudrm.Word/bin/Debug/Rudrm.WordAddIn.vsto|vstolocal`.
  The Debug build also writes this key itself.
- The first time Word loads the add-in, the VSTO installer asks whether to install it, because
  the publisher is unverified (self-signed). Choose **Install**.
- If Word turns the add-in off after an error, `LoadBehavior` becomes 2. Check **File → Options
  → Add-ins → COM Add-ins**.
- The agent reads `rudrm-agent-config.json` from next to `rudrm-agent.exe`
  (`agent/target/debug/`). Run `rudrm-agent pipe-server` there, **without** `--allow-any-client`.
- The add-in only talks to the installed agent: it compares the process serving the pipe with
  `rudrm-agent.exe` in the MSI's `HKLM\SOFTWARE\RUDRM\Agent` `InstallDir`, and sends nothing to
  anything else. For an agent run from the source tree, a **Debug** build of the add-in also
  accepts the path in `TestAgentPath`, while test automation is on (Release builds never do):

  ```powershell
  New-ItemProperty HKCU:\Software\RUDRM -Force -Name EnableTestAutomation -PropertyType DWord -Value 1
  New-ItemProperty HKCU:\Software\RUDRM -Force -Name TestAgentPath -Value S:\DRM\agent\target\debug\rudrm-agent.exe
  ```

To undo:

```powershell
Remove-Item HKCU:\Software\Microsoft\Office\Word\Addins\Rudrm.WordAddIn
Get-ChildItem Cert:\CurrentUser\My | ? Subject -like "CN=RUDRM Dev Add-in Signing*" | Remove-Item
```

Smoke test, without Word (`--squat-test`, with no agent running, checks that another program on
the pipe name gets nothing):

```sh
rudrm-agent pipe-server --config <rudrm-agent-config.json> --allow-any-client --user alice@rudrm.test   # separate terminal
node tests/manual/drm-client.mjs clip alice <contentId> word
office-addin/Rudrm.Office.Smoke/bin/Debug/net48/Rudrm.Office.Smoke.exe word
```

## The viewer line in clipped text

The agent's `open` always answers with `viewerNumber`. Word and PowerPoint send `pageMarks`, which
leaves the text alone, and show the number themselves. Word frames a region of whole paragraphs with
it, inside the locked control (`Rudrm.Office.Core/RegionXml.cs` `Frame()`); a short plain paragraph
pasted into a sentence has "[Shown to N]" after it. PowerPoint draws the number around all four sides
of the region (`WriteRings()` in its `ClipManager.cs`).

For Outlook, rudrm-agent adds "Shown to" and the viewer's 7-digit user number above a clip's text,
before every fifth block and after it. Inside a numbered list the mark ends an item instead, one
short paragraph gets it in brackets on the same line, and a clip with only pictures gets none (the
pictures are already watermarked). The
viewer's number comes with each lease: **upgrade the server before the MSI**, because a new agent refuses to
show a clip without it.
