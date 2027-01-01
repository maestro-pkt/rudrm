<#
.SYNOPSIS
  Test plan phase 24: "Send to RUDRM" in real Word (P24-01 to P24-05), against the test stack.
.DESCRIPTION
  Sets up what it needs and puts it back afterwards: alice's test certificate in
  CurrentUser\My, HKCU\Software\RUDRM EnableTestAutomation and TestAgentPath, and a
  rudrm-agent pipe-server with the test stack's device key.
.NOTES
  Prerequisites: the test stack up (cd tests; npm run test:stack), Word closed, no rudrm-agent
  running, `cargo build --release` in agent\, the Word add-in built Debug and trusted once.
#>
param([string] $Server = "https://localhost:18443")
$ErrorActionPreference = "Stop"
$Repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$pki = Join-Path $Repo "pki\out-test"
$agentExe = Join-Path $Repo "agent\target\release\rudrm-agent.exe"
$alice = "alice@rudrm.test"
$env:DRM_SERVER = $Server
$env:PKI_OUT = $pki
$env:PKI_USER_DOMAIN = "rudrm.test"
$out = Join-Path ([IO.Path]::GetTempPath()) "rudrm-p24-$(Get-Date -Format yyyyMMddHHmmss)"
New-Item -ItemType Directory $out | Out-Null
$results = [ordered]@{}

if (Get-Process WINWORD -ErrorAction SilentlyContinue) { throw "close Word first - the script needs its own instance" }
if (Get-Process rudrm-agent -ErrorAction SilentlyContinue) { throw "stop rudrm-agent first - the script runs its own" }

function Invoke-Drm { (node (Join-Path $Repo "tests\manual\drm-client.mjs") @args 2>&1 | Out-String) }

# Sends the active document and returns "sent <url>" or "error: <why>".
function Send-Document($api) {
    $state = $api.Send()
    for ($i = 0; $i -lt 120 -and $state -eq "sending"; $i++) { Start-Sleep -Milliseconds 500; $state = $api.SendStatus() }
    $state
}

function Test-Refused($state, $why) { if ($state -like "error:*$why*") { "PASS" } else { "FAIL: $state" } }

. (Join-Path $PSScriptRoot "office-agent.ps1")
$setup = @{}
$word = $null

try {
    Start-RudrmTestAgent $setup $Server $out

    $word = New-Object -ComObject Word.Application
    $word.Visible = $true
    $addin = $word.COMAddIns.Item("Rudrm.WordAddIn")
    if (-not $addin.Connect) { throw "add-in not loaded (File > Options > Add-ins > COM Add-ins)" }
    $api = $addin.Object
    if ($null -eq $api) { throw "no automation object: a Debug build is needed" }

    # ---- a document with each supported format ----------------------------
    $png = Join-Path $out "square.png"
    Add-Type -AssemblyName System.Drawing
    $bitmap = New-Object System.Drawing.Bitmap 64, 64
    [System.Drawing.Graphics]::FromImage($bitmap).Clear([System.Drawing.Color]::Teal)
    $bitmap.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)

    $doc = $word.Documents.Add()
    $sel = $word.Selection
    function Line([string] $text, [int] $style = -1) { $sel.Style = $style; $sel.TypeText($text); $sel.TypeParagraph() }
    # Built-in styles by number, so that the script works in any language of Word.
    Line "Sent heading" -2
    Line "Sent title" -63
    $sel.Style = -1
    $sel.Font.Bold = $true; $sel.TypeText("bold "); $sel.Font.Bold = $false
    $sel.Font.Italic = $true; $sel.TypeText("italic "); $sel.Font.Italic = $false
    $sel.Font.Color = 255; $sel.TypeText("red"); $sel.Font.Reset()
    $sel.TypeParagraph()
    $sel.ParagraphFormat.Alignment = 1; $sel.TypeText("centered line"); $sel.TypeParagraph(); $sel.ParagraphFormat.Alignment = 0
    Line "first bullet" -49
    Line "second bullet" -49
    Line "numbered one" -50
    $sel.Style = -1
    $sel.TypeText("visible ")
    $sel.Font.Hidden = $true; $sel.TypeText("HIDDENSECRET"); $sel.Font.Hidden = $false
    $sel.TypeText(" after")
    $sel.TypeParagraph()
    # A field whose code must not travel; its result does.
    $doc.Fields.Add($sel.Range, -1, 'QUOTE "shown result" \* MERGEFORMAT', $false) | Out-Null
    $sel.EndKey(6) | Out-Null
    $sel.TypeParagraph()
    $sel.TypeText("noted")
    $doc.Footnotes.Add($sel.Range, [Type]::Missing, "the footnote text") | Out-Null
    $sel.EndKey(6) | Out-Null
    $sel.TypeParagraph()
    $sel.InlineShapes.AddPicture($png, $false, $true) | Out-Null
    $sel.EndKey(6) | Out-Null
    $sel.TypeParagraph()
    $table = $doc.Tables.Add($sel.Range, 3, 3)
    $table.Cell(1, 1).Range.Text = "merged across"
    $table.Cell(2, 1).Range.Text = "merged down"
    $table.Cell(3, 3).Range.Text = "corner"
    $table.Cell(1, 1).Merge($table.Cell(1, 2))
    $table.Cell(2, 1).Merge($table.Cell(3, 1))
    $sel.EndKey(6) | Out-Null
    $sel.InsertBreak(7)  # page break
    $sel.TypeText("second page")

    $state = Send-Document $api
    if ($state -notmatch '^sent .*/content/([0-9a-f-]{36})$') { throw "send failed: $state" }
    $id = $Matches[1]
    $mine = Invoke-Drm call alice GET "/api/content/$id"
    $held = $mine -match '"status": ?"draft"'
    $nobody = $mine -match '"recipients": ?\[\]'
    $theirs = Invoke-Drm call bob GET "/api/content/$id"
    $results["P24-02 held, addressed to nobody"] =
        if ($held -and $nobody -and $theirs -match "\b(403|404)\b") { "PASS" } else { "FAIL: held=$held nobody=$nobody bob=$theirs" }

    Invoke-Drm call alice PATCH "/api/content/$id" '{"status":"active"}' | Out-Null
    # "view" writes picture tiles into the current directory.
    Push-Location $out
    $view = Invoke-Drm view alice $id
    Pop-Location
    Set-Content (Join-Path $out "view.txt") $view
    $missing = "Sent heading", "bold ", "centered line", "second bullet", "numbered one", "shown result", "the footnote text", "merged across", "merged down", "corner", "second page" |
        Where-Object { $view -notlike "*$_*" }
    $results["P24-01 arrives and opens"] = if ($missing) { "FAIL: not in the view: $($missing -join ', ') (see $out\view.txt)" } else { "PASS ($id)" }
    $leaks = "HIDDENSECRET", "MERGEFORMAT", "QUOTE" | Where-Object { $view.Contains($_) }
    $results["P24-05 no hidden text or field code"] = if ($leaks) { "FAIL: $($leaks -join ', ')" } elseif ($missing) { "UNPROVEN: the view is incomplete" } else { "PASS" }

    # ---- refusals ---------------------------------------------------------
    $doc.Close(0)
    $doc = $word.Documents.Add()
    $doc.Content.Text = "a clip would be here"
    $control = $doc.ContentControls.Add(0, $doc.Paragraphs.Item(1).Range)
    $control.Tag = "rudrm:test"
    $results["P24-03 clip region refused"] = Test-Refused (Send-Document $api) "protected"

    $doc.Close(0)
    $doc = $word.Documents.Add()
    $doc.Content.Text = "before"
    $doc.TrackRevisions = $true
    $doc.Content.InsertAfter(" added while tracking")
    $results["P24-04 tracked changes refused"] = Test-Refused (Send-Document $api) "tracked"
}
catch {
    $results["error"] = "$($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
}
finally {
    if ($word) {
        $wordPid = (Get-Process WINWORD -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -Last 1).Id
        try { $word.Quit(0) } catch { }
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
        for ($i = 0; $i -lt 30 -and $wordPid -and (Get-Process -Id $wordPid -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
        if ($wordPid -and (Get-Process -Id $wordPid -ErrorAction SilentlyContinue)) { Stop-Process -Id $wordPid -Force }
    }
    Stop-RudrmTestAgent $setup
}
$results.GetEnumerator() | ForEach-Object { "{0,-40} {1}" -f $_.Key, $_.Value }
"artifacts: $out"
