# Office add-ins

The Word, PowerPoint and Outlook add-ins, plus an Office-independent core they share. Install them with the [MSI](/install/windows-msi) (feature `Office`); this page is for people building or checking them. **Word and PowerPoint are verified in their Office app by script; the UI blocking checks are still by hand. Outlook has not yet been run in real Outlook.**

## What a person sees

1. In the viewer they choose **Copy to Word…** or **Copy to PowerPoint…** (only shown when the content's rules allow it).
2. In Word or PowerPoint, the **RUDRM** tab lists that clip under **Authorized clips**. They insert it.
3. The text and pictures appear in a protected region (in PowerPoint, shapes you can move and resize). It can't be copied, printed or emailed, it is hidden from screen capture, and it renews while the person's access lasts. In Word, a clip of more than one paragraph keeps its columns, tables, alignment and pictures. In Word the viewer's user number frames the protected region on all four sides; a short line pasted into a sentence has "[Shown to …]" after it instead. In email the text itself says "Shown to", and in PowerPoint the number runs around each region. A clip inserted with an older version keeps its old layout: delete it and insert it again. Clicking a clip under **Protected regions in this document** scrolls to it and highlights it.
4. If access ends, or the clip can't be renewed, the region reverts to a placeholder. A saved file never contains the content.

The sections below say how that works, what is verified, and where it differs between Word and PowerPoint.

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
   control tagged `rudrm:<licenseId>` marks where the clip sits.
4. The agent's `open` leases keys, decrypts, and returns plaintext. The add-in writes it into
   the control, re-locks it, and renews at 80% of the TTL. If a renewal fails (revoked,
   expired, window closed, agent gone), the region reverts to
   `[Protected content: requires RUDRM add-in] <title> - <reason>`.
   While a clip shows, its viewer's 7-digit user number is on the page: Word frames the locked
   region with it, and PowerPoint runs the number around
   all four sides of the box. Clicking a region in PowerPoint selects the box. The pane's lower list
   quotes the start of each clip, and clicking a line goes to it.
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
| Server: `POST /api/clip`, `/api/clip/{pending,redeem,lease}` | **Verified live** (see [manual test plan](/verify/test-plan) phase 7)                                                                                                                                                                            |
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
  Save As tab (`TabSave`) is hidden while the presentation holds clips. Both add-ins also take over
  FileSave for a file never saved before, and Word takes over FileSaveAs the same way, so that
  only one save dialog shows.
- **Capture.** `WDA_EXCLUDEFROMCAPTURE` is set on _every_ visible window of POWERPNT.EXE while
  any region shows plaintext (`CaptureExclusion.SetProcessWindows`). This covers the slide
  show and presenter view, which are separate windows, and the guard re-applies it as windows
  come and go.
- **No print event to cancel.** PowerPoint's `PresentationPrint` can't cancel, so blocking
  relies on the repurposed print commands and the hidden backstage tabs.

Event errors go to `%TEMP%\rudrm-powerpoint.log`.

## Outlook: protected clips in email

Classic Outlook for Windows only. New Outlook, Outlook on the web and mobile have no add-ins of this kind, so readers there see the placeholder and can follow its link to the viewer.

**Sending.** In the viewer, choose **Copy to… → Outlook email** (the creator turns on **Copy to Outlook** for the tier), then paste into a message in any mail client. What you paste is a title, a link and a marker such as `[RUDRM:<id>:0-2]`. There is no content in it.

**Reading.** Select or open the message and choose **RUDRM → Show protected content**. The add-in asks the server, through rudrm-agent, whether _you_ may read it, and shows the content in a window of its own. That window is excluded from screen capture, can't be copied from, and blanks when a renewal is refused (revocation, expiry, agent stopped). Forwarding the message forwards only the marker.

Limits:

- The title is in the message, visible to anyone who receives it.
- The marker's range can be edited by hand. A reader gets no more than their own access already allows with `canClipOutlook`.
- Revoking one license doesn't stop a reader opening the message again. Remove their access instead.
- Log: `%TEMP%\rudrm-outlook.log`.
- **Not yet run in real Outlook.** See test plan P14.

For a dev build, run MSBuild on `Rudrm.Outlook/Rudrm.Outlook.csproj` with a `.csproj.user` as for Word; the build registers the add-in under `HKCU\Software\Microsoft\Office\Outlook\Addins`.

## Project layout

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

## Building

```sh
# Core + smoke test
dotnet build office-addin/Rudrm.Office.Smoke
"C:/Program Files/Microsoft Visual Studio/18/Community/MSBuild/Current/Bin/MSBuild.exe" \
  office-addin/Rudrm.Word/Rudrm.Word.csproj -restore -p:Configuration=Debug
```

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
# separate terminal
rudrm-agent pipe-server --config <rudrm-agent-config.json> --allow-any-client --user alice@rudrm.test
node tests/manual/drm-client.mjs clip alice <contentId> word
office-addin/Rudrm.Office.Smoke/bin/Debug/net48/Rudrm.Office.Smoke.exe word
```
