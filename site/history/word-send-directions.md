# Windows work: check the version changes, then build "Send to RUDRM"

Directions for work that can't be built on the Linux development machine. Written 2026-12-31, for a
person or a coding agent on a Windows machine. Both parts were done the same day, except the checks by
hand (test plan P23-58 and P24-06).

Do part 1 first. It checks code that has already changed but has never been compiled.

## Before you start

- The changes this depends on must be in your checkout. Check that
  `server/server/utils/new-version.ts` and `server/server/api/invitations` exist.
- You need Rust with the MSVC linker, the .NET SDK, Visual Studio with the Office workload, and
  desktop Microsoft 365 (Word, PowerPoint, Outlook). See `office-addin/README.md` for the manifest
  certificate (`*.csproj.user`).
- Don't install the MSI or the `RudrmDevice` service on a development machine. Use the test VM.

## Part 1: check what already changed

Replacing an item's content gave email references a version: `[RUDRM:<id>:v2:...]`. Two places
parse them and were edited without being compiled:

| File                                              | Change                                             |
| ------------------------------------------------- | -------------------------------------------------- |
| `agent/src/device_service.rs`                     | `valid_clip_ref` accepts `v<n>:` after the item id |
| `office-addin/Rudrm.Office.Core/ClipReference.cs` | the pattern accepts the same                       |

```powershell
cd agent
cargo test
cargo build --release
cd ..\office-addin
dotnet test Rudrm.Office.Tests
dotnet test Rudrm.Office.AddIns.Tests
$msbuild = "C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Current\Bin\MSBuild.exe"
& $msbuild Rudrm.Word\Rudrm.Word.csproj -restore
& $msbuild Rudrm.PowerPoint\Rudrm.PowerPoint.csproj -restore
& $msbuild Rudrm.Outlook\Rudrm.Outlook.csproj -restore
```

Then run test plan row P23-58 by hand: send an email clip, replace the item's content, send a new
clip, and open it in Outlook with the new add-in and agent. Email clips have not yet been run in real
Outlook at all (P14-20 to P14-25), so run those first if P23-58 fails and you can't tell why.

## Part 2: "Send to RUDRM" in Word

### What it does

A **Send to RUDRM** button on the RUDRM ribbon tab sends the open document to RUDRM as a **held**
item with **no recipients**, then opens its console page. The person sets the rules and people there
and presses **Release**. No server change is needed.

The path is add-in → pipe → `rudrm-agent` → `POST /api/content`, because .NET 4.8 can't make the
post-quantum connection.

### The one rule to keep

The pipe is reachable by code injected into Word (see the note at the top of `agent/src/pipe.rs`).
So **the agent, not the add-in, decides who can see what it sends**: it builds the request itself,
always with `hold: true` and no recipients. The add-in passes only a title, HTML and page setup.
Never add a `hold`, `recipients` or `status` field to the pipe request.

### Step 1: the agent's `submit` operation

`agent/src/device_api.rs`: add a public `post` beside `signed_post`. It calls the existing private
`post_json`. This route needs the person's certificate only, with no device signature.

```rust
/// A request the person's certificate alone authorizes (no device proof).
pub async fn post<T: DeserializeOwned>(&self, path: &str, body: &Value) -> Result<T, String> {
    self.post_json(path, body).await
}
```

`agent/src/submit.rs` (new; add `mod submit;` in `main.rs`):

- `pub fn body(req: &Value, now: SystemTime) -> Result<Value, String>`, pure, so it can be tested:
  - reads `title` (1 to 200 characters), `html` (at most 40 MB, `DOC_LIMITS.maxHtmlBytes`),
    `externalRef` (1 to 200) and optional `page` (copied as it is; the server checks it);
  - ignores every other field;
  - returns:

```json
{
  "title": "...",
  "contentType": "document",
  "html": "...",
  "page": {},
  "externalRef": "word:...",
  "hold": true,
  "recipients": [],
  "notBefore": "<now>",
  "notAfter": "<now + 30 days>",
  "leaseTtlDefaultSeconds": 600,
  "allowedTiers": ["E", "D"],
  "policies": [
    { "tier": "E", "canView": true },
    { "tier": "D", "canView": true }
  ]
}
```

These are the console's defaults for a new item (`app/utils/policy-form.ts` `defaultRules`). Every
other right is off when left out. The agent has no date library; either format RFC 3339 by hand
with a small tested function, or add the `time` crate with its `formatting` feature.

- `pub async fn submit(api: &DeviceApi, server: &str, req: &Value) -> Result<Value, String>`:
  posts to `/api/content` and returns
  `{ "id": ..., "url": "<server>/content/<id>", "existing": <bool> }`.

`agent/src/pipe.rs`:

- In `dispatch()`, add `"submit" => submit::submit(&api, &ctx.settings.server, req).await,` to the
  second `match`, and add the line to the protocol comment at the top.
- The request is one JSON line that can reach tens of megabytes. Refuse a line over 60 MB in
  `handle()` before parsing it.

Tests in `submit.rs`: the body always holds and addresses nobody, even when the request carries
`hold: false`, `recipients` or `status`; a missing or oversized field is refused.

### Step 2: `AgentClient.Submit`

In `office-addin/Rudrm.Office.Core/AgentClient.cs`, beside `Redeem`:

```csharp
public SubmittedItem Submit(string title, string html, IDictionary<string, object> page, string externalRef)
```

`SubmittedItem` (in `Models.cs`) has `Id`, `Url` and `Existing`. `Call()` retries once after a broken
pipe; the `externalRef` makes that safe, because the server returns the item already made.

Use a new `externalRef` for each press of the button: `"word:" + Guid.NewGuid()`. Sending a changed
document again makes a new item, which is what a person expects.

### Step 3: the converter

`office-addin/Rudrm.Office.Core/WordToHtml.cs`, with no Office types, so that
`Rudrm.Office.Tests` can test it with XML strings:

```csharp
public sealed class Converted
{
    public string Html;
    public Dictionary<string, object> Page;   // null when nothing differs from the default
    public List<string> Dropped;              // one line per kind, with a count
}
public static class WordToHtml
{
    public static Converted Convert(string flatOpc);  // Document.Content.WordOpenXML
}
```

Throw `WordToHtmlException` (message shown to the person) to refuse a document. Read the parts
`word/document.xml`, `styles.xml`, `numbering.xml`, `footnotes.xml`, the header and footer parts and
the relationships. Build the HTML with a writer that **escapes all text and attribute values**.

The output must be what `server/server/utils/document.ts` accepts. Read that file before starting:
it is the specification.

**Refuse the document when:**

- any content control's tag starts with `rudrm:` (`ClipManager.TagPrefix`): protected content must
  not be sent again under a new owner;
- there are tracked changes (`w:ins`, `w:del`, `w:moveFrom`, `w:moveTo`, or the `*PrChange`
  elements): ask the person to accept or reject them;
- it is over a server limit: 8000 blocks, 20,000 characters in a paragraph, 500 images, 15 MB per
  image, 200 footnotes of 1000 characters, 40 MB of HTML.

**Blocks:**

| Word                                                                  | HTML                                                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Paragraph                                                             | `<p>`                                                                                       |
| Heading 1 to 6 (by the style's outline level, not its localized name) | `<h1>` to `<h6>`                                                                            |
| Title, Subtitle                                                       | `<p data-style="title">`, `<p data-style="subtitle">`                                       |
| Quote; Intense Quote                                                  | `<blockquote>`; `<blockquote data-style="intense">`                                         |
| Numbered paragraph (`w:numPr`)                                        | `<ul>` when `numbering.xml` says `bullet`, else `<ol>`, with `<li>`; nest lists by `w:ilvl` |
| Page break, or "page break before"                                    | `<div data-page-break></div>`                                                               |
| Alignment center, right, both                                         | `style="text-align:center"`, `right`, `justify`                                             |
| Line spacing 1.15, 1.5, 2 or 2.5 (`w:spacing w:line` ÷ 240)           | `style="line-height:1.5"`; round others to the nearest, omit 1                              |
| Left indent                                                           | `data-indent="n"`, one step per 720 twips, at most 8                                        |

**Text:**

| Word                            | HTML                                                                       |
| ------------------------------- | -------------------------------------------------------------------------- |
| Bold, italic, underline, strike | `<strong>`, `<em>`, `<u>`, `<s>`                                           |
| Superscript, subscript          | `<sup>`, `<sub>`                                                           |
| Hyperlink                       | `<a>` with no address; the viewer never follows one                        |
| Color, size                     | `<span style="color:#rrggbb;font-size:12pt">` (resolve theme colors)       |
| Highlight or shading            | `<mark style="background-color:#rrggbb">`                                  |
| Monospace or serif font         | `<span style="font-family:monospace">`, `<span style="font-family:serif">` |
| Line break; tab                 | `<br>`; the tab character                                                  |
| Footnote                        | `<span data-footnote="the note's plain text"></span>` where it is marked   |

A format that comes from a style counts too: resolve paragraph and character styles, with `basedOn`,
under the run's own properties.

**Tables:** `<table><tr><td colspan rowspan colwidth>`, `<th>` for a repeated header row.
`w:gridSpan` gives `colspan`. A `w:vMerge` run (`restart`, then `continue`) gives `rowspan`.
`colwidth` is the width in pixels (twips ÷ 15). The server refuses a table inside a table and a
picture inside a table, so write a nested table's text into the outer cell and leave such pictures
out, and list both.

**Columns:** a section with two or three columns that has explicit column breaks becomes
`<div data-columns><div data-column>...</div><div data-column>...</div></div>`. Without breaks, where
Word flows the text, send one column and list it. A table or page break can't go inside columns.

**Pictures:** `a:blip r:embed` gives a part with base64 data: `<img src="data:image/png;base64,...">`.
The server takes PNG, JPEG, WebP and GIF. Convert EMF, WMF, TIFF and BMP to PNG with
`System.Drawing`; list what can't be converted. A linked picture (`r:link`) has no data: list it.
Never put a web address in `src`.

**Page:** `page` is `{ size, landscape, margin, header, footer }`. `w:pgSz` width 11906 is `a4`,
12240 is `letter`; other sizes take the nearer one. Margin is the nearest of `normal` (1440 twips),
`narrow` (720) and `wide` (2160). Header and footer are plain text of at most 200 characters each.

**Never send** (these would leak what the person can't see):

- hidden text (`w:vanish`), including hidden by style;
- field codes (`w:instrText`); send the field's shown result only;
- comments, document properties and custom XML parts.

**Drop and list:** text boxes, shapes, SmartArt, charts, equations, embedded objects, symbols
(`w:sym`), endnotes and comments. Put every one of these in `Dropped`: nothing disappears silently.

Tests (`Rudrm.Office.Tests/WordToHtmlTests.cs`): one per table row above, each refusal, hidden text,
field codes, and escaping of `<`, `&` and `"`.

### Step 4: the button

`Rudrm.Word/DrmRibbon.xml`, a new group in `RudrmTab`:

```xml
<group id="RudrmSend" label="Protect">
  <button id="RudrmSendDocument" label="Send to RUDRM" size="large" imageMso="ProtectDocument"
          screentip="Make a protected copy of this document" onAction="OnSendToRudrm" />
</group>
```

`DrmRibbon.OnSendToRudrm` calls a new `SendDocument.RunAsync(document)` in `Rudrm.Word`:

1. No document, or an empty one: say so and stop.
2. Convert `doc.Content.WordOpenXML` with `WordToHtml`. A refusal shows its message.
3. Confirm, in one dialog: the title (the file name without extension), that the item is held until
   released in RUDRM, the `Dropped` list, and **"This Word file stays unprotected."**
4. Call `Submit` through `AgentClient.RunAsync`, so Word doesn't freeze. Show "Sending...".
5. Open `Url` with `Process.Start` only if it parses as an absolute `https` address. The browser
   asks for the person's certificate as usual.
6. On failure show the agent's message. A server refusal carries the server's own reason.

Don't save, close or change the document. Don't log the HTML or the title (`AddInLog`).

### Step 5: tests in real Word

Add `tests/manual/word-send.ps1`, built like `word-phase7.ps1`: a test stack, `rudrm-agent
pipe-server --allow-any-client`, and a generated document. Expose the send through
`TestAutomation.cs` so the script can skip the dialog and browser.

Add these rows to `site/verify/test-plan.md` as phase 24:

| Row    | Check                                                                                                |
| ------ | ---------------------------------------------------------------------------------------------------- |
| P24-01 | A document with each supported format arrives as a held item; after **Release**, the viewer shows it |
| P24-02 | The item has no recipients, and nobody but the sender can open it before release                     |
| P24-03 | A document holding a RUDRM clip region is refused                                                    |
| P24-04 | Tracked changes are refused                                                                          |
| P24-05 | Hidden text and field codes don't reach the item                                                     |
| P24-06 | By hand: the dialog lists a text box and a chart as dropped, and the link opens the item             |

`Rudrm.Office.AddIns.Tests` can cover `SendDocument` with its mocked Word objects.

### Step 6: documentation

- `office-addin/README.md` and `agent/README.md`: the button and the `submit` operation.
- `site/security/threat-model.md`: a new finding. A pipe caller can now create a held item as the
  person, using their quota; it can't address or release it.
- `site/public/message-flows.html`: the path add-in → agent → `POST /api/content`.
- `CLAUDE.md`, and the status line of `site/history/integration-plan.md`.

### When you report back

Say which rows passed, and bring back any document that converted badly, with what differed. The
converter's weak points are likely to be styles that set formatting, lists that restart, and merged
table cells.
