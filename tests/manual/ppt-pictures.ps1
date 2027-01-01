<#
.SYNOPSIS
  Rich-clip step 4 (site/history/rich-clip-design.md): pictures clipped into
  real PowerPoint - P7-70 insert, P7-71 saved .pptx holds no picture/plaintext,
  P7-72 reopen renders, P7-73 revocation replaces with the placeholder box.
.DESCRIPTION
  Run by hand on Windows. Prints one PASS or FAIL line per row, then the
  folder with the saved files.
  Same COM setup as ppt-phase7.ps1 with a picture document from
  make-picture-doc.mjs. The picture shape must be embedded, never linked
  (Shape.Type 13, tagged RUDRM-PIC), and the plaintext temp file used to
  insert it must be gone afterwards (temp folder empty).
.PARAMETER ContentId
  Id printed by tests/manual/make-picture-doc.mjs.
.PARAMETER Repo
  Repo root (default: two levels up from this script).
.PARAMETER Secret
  Sentinel sentence that must never appear in the saved file.
.EXAMPLE
  node tests/manual/make-picture-doc.mjs
  pwsh tests/manual/ppt-pictures.ps1 -ContentId <that id>
.NOTES
  Prerequisites as ppt-phase7.ps1 (stack, pipe-server, trusted Debug add-in,
  EnableTestAutomation=1).
#>
param(
    [Parameter(Mandatory)] [string] $ContentId,
    [string] $Repo = (Resolve-Path "$PSScriptRoot\..\.."),
    [string] $Secret = "Saved documents must never contain this sentence."
)
# Turn every error into an exception, so that the script stops instead of carrying on.
$ErrorActionPreference = "Stop"
$helper = Join-Path $Repo "tests\manual\drm-client.mjs"
$out = Join-Path ([IO.Path]::GetTempPath()) "rudrm-p7ppic-$(Get-Date -Format yyyyMMddHHmmss)"
New-Item -ItemType Directory $out | Out-Null
# Test row -> PASS or FAIL text. [ordered] keeps the order in which they were added.
$results = [ordered]@{}
# Where the add-in puts a picture for the moment it takes PowerPoint to insert it.
$tmpDir = Join-Path $env:LOCALAPPDATA "RUDRM\tmp"

<#
.SYNOPSIS
  Waits until the add-in's status text matches a pattern, and returns that text.
.DESCRIPTION
  The add-in fetches and renders in the background, so its result is not there when the call
  that started it returns. Asking twice a second until a deadline is called polling.
  Called by: the main script below, after each step that makes the add-in work.
.PARAMETER api
  The add-in's automation object ($addin.Object below).
.PARAMETER pattern
  Regular expression to look for in api.Status().
.PARAMETER seconds
  How long to wait before giving up with an error.
#>
function Wait-Status($api, [string] $pattern, [int] $seconds = 30) {
    $deadline = (Get-Date).AddSeconds($seconds)
    do {
        $s = $api.Status()
        if ($s -match $pattern) { return $s }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "timed out waiting for /$pattern/; last status: $s"
}

<#
.SYNOPSIS
  Returns all text in the presentation, one shape per line.
.DESCRIPTION
  A slide's content is a list of shapes (text boxes, pictures and so on), and only some hold text.
  Called by: the main script below, to look for the secret sentence.
.PARAMETER pres
  The open Presentation object.
#>
function Get-AllText($pres) {
    $sb = [Text.StringBuilder]::new()
    foreach ($slide in $pres.Slides) { foreach ($sh in $slide.Shapes) { if ($sh.HasTextFrame) { [void]$sb.AppendLine($sh.TextFrame.TextRange.Text) } } }
    $sb.ToString()
}

<#
.SYNOPSIS
  Returns the shapes that the add-in made for pictures.
.DESCRIPTION
  Picture slots carry the tag RUDRM-PIC. Shape.Type tells what is in one: 13 = embedded picture,
  11 = linked picture (which would leave the file outside the presentation).
  Called by: Wait-Pictures and the main script below.
.PARAMETER pres
  The open Presentation object.
#>
function Get-Slots($pres) {
    foreach ($slide in $pres.Slides) { foreach ($sh in $slide.Shapes) { if ($sh.Tags.Item("RUDRM-PIC")) { $sh } } }
}

<#
.SYNOPSIS
  Waits until exactly $count picture slots show a picture, or the time is up.
.DESCRIPTION
  Returns nothing and does not fail: the caller counts again and records the result.
  Called by: the main script below, after inserting, reopening and revoking.
.PARAMETER pres
  The open Presentation object.
.PARAMETER count
  Number of pictures to wait for. 0 waits for them to be gone.
.PARAMETER seconds
  How long to wait.
#>
function Wait-Pictures($pres, [int] $count, [int] $seconds = 30) {
    $deadline = (Get-Date).AddSeconds($seconds)
    do {
        $n = @(Get-Slots $pres | Where-Object { $_.Type -eq 13 }).Count
        if ($n -eq $count) { return }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
}

# COM (Component Object Model) is how one Windows program drives another: New-Object -ComObject
# starts PowerPoint and returns an object whose methods act on it. An instance that was open already
# could be the one we get, and holds someone's work, so refuse to run beside it.
if (Get-Process POWERPNT -ErrorAction SilentlyContinue) { throw "close PowerPoint first - the script needs its own instance" }
# A grant is a one-time permission to insert protected content. -match fills $Matches: item 1 is the
# text in the pattern's brackets, the grant's id.
$json = node $helper clip alice $ContentId ppt | Out-String
if ($json -notmatch '"grantId": "([0-9a-f-]{36})"') { throw "clip grant failed:`n$json" }
$grant = $Matches[1]

$ppt = New-Object -ComObject PowerPoint.Application
$ppt.Visible = -1
# COM doesn't tell us the process id. The newest process is the one just started.
$pptPid = (Get-Process POWERPNT | Sort-Object StartTime | Select-Object -Last 1).Id
try {
    # COMAddIns lists the loaded add-ins. An add-in may offer an object for automation: ours does so only
    # in a Debug build with the registry opt-in, so a release build gives $null here.
    $addin = $ppt.COMAddIns.Item("Rudrm.PowerPointAddIn")
    if (-not $addin.Connect) { throw "add-in not loaded" }
    $api = $addin.Object
    if ($null -eq $api) { throw "no automation object: Debug build + HKCU\Software\RUDRM\EnableTestAutomation=1 needed" }

    # Office uses -1 for "true" (msoTrue). Layout 12 is the blank slide.
    $pres = $ppt.Presentations.Add(-1)
    [void]$pres.Slides.Add(1, 12)
    $api.InsertGrant($grant) | Out-Null
    $status = Wait-Status $api '(?m)^["(]'
    Wait-Pictures $pres 1

    $slots = @(Get-Slots $pres)
    $types = @($slots | ForEach-Object { $_.Type })
    $results["P7-70 picture inserted, embedded"] =
        if ($types.Count -eq 1 -and $types[0] -eq 13) { "PASS ($status)" } else { "FAIL: slot types = [$($types -join ',')] (13 = picture, 11 = linked)" }
    $results["P7-70b picture size"] =
        if ($slots.Count -eq 1 -and $slots[0].Width -gt 100 -and $slots[0].Height -gt 20) { "PASS ($([int]$slots[0].Width) x $([int]$slots[0].Height) pt)" } else { "FAIL" }
    $results["P7-70c text region"] =
        if ((Get-AllText $pres).Contains($Secret)) { "PASS" } else { "FAIL: text missing" }
    $left = @(Get-ChildItem $tmpDir -File -ErrorAction SilentlyContinue)
    $results["P7-70d temp folder empty afterwards"] = if ($left.Count -eq 0) { "PASS" } else { "FAIL: $($left.Name -join ', ')" }

    $path = Join-Path $out "pic.pptx"
    $api.SaveAs($path) | Out-Null
    $stillShown = @(Get-Slots $pres | Where-Object { $_.Type -eq 13 }).Count
    $copy = Join-Path $out "pic.zip"
    # FileShare "ReadWrite" lets us read the file while PowerPoint still has it open. A .pptx is a zip
    # archive of XML files, so the copy is named .zip for Expand-Archive.
    $src = [IO.File]::Open($path, "Open", "Read", "ReadWrite")
    try { $dst = [IO.File]::Create($copy); $src.CopyTo($dst); $dst.Dispose() } finally { $src.Dispose() }
    $unzipped = Join-Path $out "unzipped"
    Expand-Archive $copy $unzipped
    $media = @(Get-ChildItem (Join-Path $unzipped "ppt\media") -File -ErrorAction SilentlyContinue)
    # -SimpleMatch searches for plain text rather than a regular expression; -List stops at the first
    # match in each file.
    $leak = Get-ChildItem $unzipped -Recurse -File | Select-String -SimpleMatch $Secret -List
    $results["P7-71 saved file holds no picture or plaintext"] =
        if ($media.Count -eq 0 -and -not $leak -and $stillShown -eq 1) { "PASS (still shown after save)" } else { "FAIL: media=$($media.Count) leak=$([bool]$leak) shownAfterSave=$stillShown" }

    $pres.Close()
    if ($ppt.Presentations.Count -ne 0) { throw "close was canceled (a dialog?), presentation still open" }
    $pres = $ppt.Presentations.Open($path)
    Wait-Status $api '(?m)^["(]' | Out-Null
    Wait-Pictures $pres 1
    $n = @(Get-Slots $pres | Where-Object { $_.Type -eq 13 }).Count
    $results["P7-72 reopen renders the picture again"] = if ($n -eq 1) { "PASS" } else { "FAIL: pictures=$n" }

    # psql -tAc runs one statement and prints the bare value. "drm-postgres-1" is the database container
    # of the default development stack.
    $licenseId = (docker exec ($env:DRM_POSTGRES_CONTAINER ?? "drm-postgres-1") psql -U drm -d drm -tAc "select license_id from clip_grants where id='$grant'").Trim()
    # bob made the item, so he may revoke. Revalidate() makes the add-in ask the server again now
    # instead of at its next renewal.
    node $helper call bob POST "api/license/$licenseId/revoke" | Out-Null
    $api.Revalidate()
    Wait-Pictures $pres 0
    $pics = @(Get-Slots $pres | Where-Object { $_.Type -eq 13 }).Count
    $boxes = @(Get-Slots $pres | Where-Object { $_.Type -ne 13 -and $_.TextFrame.TextRange.Text -like "*Protected picture*" }).Count
    $results["P7-73 revocation leaves only the placeholder"] =
        if ($pics -eq 0 -and $boxes -eq 1 -and -not (Get-AllText $pres).Contains($Secret)) { "PASS" } else { "FAIL: pictures=$pics placeholders=$boxes" }
    # Mark it as saved, so that closing does not ask.
    $pres.Saved = -1
    $pres.Close()
}
catch {
    # Any failure above lands here, so that the results so far are still printed.
    $results["error"] = $_.Exception.Message
}
finally {
    # PowerPoint stays alive while any automation reference is outstanding.
    foreach ($o in @($api, $pres)) { if ($o) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($o) } catch { } } }
    $api = $null; $pres = $null; [GC]::Collect(); [GC]::WaitForPendingFinalizers()
    try { $ppt.Quit() } catch { }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($ppt)
    # Give PowerPoint up to 15 seconds (30 x 500 ms) to close by itself, then end the process.
    for ($i = 0; $i -lt 30 -and (Get-Process -Id $pptPid -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
    if (Get-Process -Id $pptPid -ErrorAction SilentlyContinue) {
        Stop-Process -Id $pptPid -Force
        $results["note"] = "PowerPoint didn't quit cleanly - force-closed"
    }
}
$results.GetEnumerator() | ForEach-Object { "{0,-50} {1}" -f $_.Key, $_.Value }
"artifacts: $out"
