<#
.SYNOPSIS
  Test plan phase 7 (PowerPoint): P7-40 insert, P7-43 no plaintext in the
  saved .pptx, P7-44 capture exclusion on every window (incl. slide show),
  P7-45 reopen, P7-47 revocation.
.DESCRIPTION
  Run by hand on Windows; the rows are in site/verify/test-plan.md, phase 7.
  Prints one PASS or FAIL line per row, then the folder with the saved files.
  Drives real PowerPoint over COM with the Rudrm.PowerPoint add-in: inserts
  a clip onto slide 1, checks capture exclusion in editing and slide-show
  windows, saves/unzips/greps, reopens, then revokes and re-validates.
  Copy/print blocking goes through PowerPoint's UI and needs a human.
.PARAMETER ContentId
  Id of a text item created by bob (fixture text-clip.json).
.PARAMETER Repo
  Repo root (default: two levels up from this script).
.PARAMETER Secret
  Sentinel sentence that must never appear in the saved file.
.EXAMPLE
  pwsh tests/manual/ppt-phase7.ps1 -ContentId <id>
.NOTES
  Prerequisites: mTLS stack up; rudrm-agent pipe-server running (no
  --allow-any-client); add-in built Debug and trusted once
  (start PowerPoint by hand, click Install at the VSTO prompt);
  HKCU\Software\RUDRM\EnableTestAutomation=1, set with:
    New-Item HKCU:\Software\RUDRM -Force | Out-Null
    New-ItemProperty HKCU:\Software\RUDRM -Name EnableTestAutomation -PropertyType DWord -Value 1 -Force
#>
param(
    [Parameter(Mandatory)] [string] $ContentId,
    [string] $Repo = (Resolve-Path "$PSScriptRoot\..\.."),
    [string] $Secret = "Saved documents must never contain this sentence."
)
# Turn every error into an exception, so that the script stops instead of carrying on.
$ErrorActionPreference = "Stop"
$helper = Join-Path $Repo "tests\manual\drm-client.mjs"
$out = Join-Path ([IO.Path]::GetTempPath()) "rudrm-p7ppt-$(Get-Date -Format yyyyMMddHHmmss)"
New-Item -ItemType Directory $out | Out-Null
# Test row -> PASS or FAIL text. [ordered] keeps the order in which they were added.
$results = [ordered]@{}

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
function Wait-Status($api, [string] $pattern, [int] $seconds = 20) {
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
  Asks the server for a clip grant and returns its id.
.DESCRIPTION
  A grant is a one-time permission to insert protected content into PowerPoint. drm-client.mjs
  requests it as alice, as the viewer's "Copy to..." button would. -match fills the automatic
  variable $Matches: item 1 is the text in the pattern's first pair of brackets.
  Called by: the main script below, once.
#>
function New-Grant {
    $json = node $helper clip alice $ContentId ppt | Out-String
    if ($json -notmatch '"grantId": "([0-9a-f-]{36})"') { throw "clip grant failed:`n$json" }
    return $Matches[1]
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

# COM (Component Object Model) is how one Windows program drives another: New-Object -ComObject
# starts PowerPoint and returns an object whose methods act on it. An instance that was open already
# could be the one we get, and holds someone's work, so refuse to run beside it.
if (Get-Process POWERPNT -ErrorAction SilentlyContinue) { throw "close PowerPoint first - the script needs its own instance" }
$ppt = New-Object -ComObject PowerPoint.Application
$ppt.Visible = -1   # msoTrue
# COM doesn't tell us the process id. The newest process is the one just started.
$pptPid = (Get-Process POWERPNT | Sort-Object StartTime | Select-Object -Last 1).Id
try {
    # COMAddIns lists the loaded add-ins. An add-in may offer an object for automation: ours does so only
    # in a Debug build with the registry opt-in, so a release build gives $null here.
    $addin = $ppt.COMAddIns.Item("Rudrm.PowerPointAddIn")
    if (-not $addin.Connect) { throw "add-in not loaded (File > Options > Add-ins > COM Add-ins)" }
    $api = $addin.Object
    if ($null -eq $api) { throw "no automation object: Debug build + HKCU\Software\RUDRM\EnableTestAutomation=1 needed" }

    # P7-40: insert onto slide 1
    # Office uses -1 for "true" (msoTrue). Layout 12 is the blank slide.
    $pres = $ppt.Presentations.Add(-1)
    [void]$pres.Slides.Add(1, 12)   # ppLayoutBlank
    $grant = New-Grant
    $api.InsertGrant($grant) | Out-Null
    $status = Wait-Status $api '(?m)^["(]'
    $results["P7-40 insert + render"] = if ((Get-AllText $pres).Contains($Secret)) { "PASS ($status)" } else { "FAIL: plaintext not on the slide" }

    # P7-44: capture exclusion on every window, then again during a slide show
    $editCapture = $api.CaptureState()
    $pres.SlideShowSettings.Run() | Out-Null
    Start-Sleep -Seconds 3   # the guard re-applies within 1 s
    $showCapture = $api.CaptureState()
    $pres.SlideShowWindow.View.Exit()
    # A script block kept in a variable is a small function, called with "&" below. CaptureState() returns
    # "protected/visible" window counts, such as "2/2": every visible window must be protected.
    $ok = { param($s) $p, $v = $s -split "/"; [int]$v -gt 0 -and $p -eq $v }
    $results["P7-44 capture exclusion"] = if ((& $ok $editCapture) -and (& $ok $showCapture)) { "PASS (protected/visible windows: editing $editCapture, slide show $showCapture)" } else { "FAIL: editing $editCapture, slide show $showCapture" }

    # P7-43: save, unzip, grep
    $path = Join-Path $out "clip.pptx"
    $saved = $api.SaveAs($path)
    $stillShown = (Get-AllText $pres).Contains($Secret)
    $copy = Join-Path $out "clip-copy.zip"
    # FileShare "ReadWrite" lets us read the file while PowerPoint still has it open. A .pptx is a zip
    # archive of XML files, so the copy is named .zip for Expand-Archive.
    $src = [IO.File]::Open($path, "Open", "Read", "ReadWrite")
    try { $dst = [IO.File]::Create($copy); $src.CopyTo($dst); $dst.Dispose() } finally { $src.Dispose() }
    $unzipped = Join-Path $out "unzipped"
    Expand-Archive $copy $unzipped
    # -SimpleMatch searches for plain text rather than a regular expression; -List stops at the first
    # match in each file.
    $leak = Get-ChildItem $unzipped -Recurse -File | Select-String -SimpleMatch $Secret -List
    $pkg = Get-ChildItem $unzipped -Recurse -File -Filter *.xml | Select-String -SimpleMatch "urn:rudrm:clips:v1" -List
    $results["P7-43 saved file has no plaintext"] =
        if ($leak) { "FAIL: plaintext in $($leak.Path -join ', ')" }
        elseif (-not $pkg) { "FAIL: no clip package in customXml" }
        elseif (-not $stillShown) { "FAIL: plaintext not restored after save ($saved)" }
        else { "PASS ($saved; package in $($pkg.Filename -join ', '); still shown after save)" }

    # P7-54: the viewer's number stands around the shown text; the saved file must not hold it
    $sides = @($pres.Slides(1).Shapes | Where-Object { $_.Name -like "RUDRM mark *" -and $_.TextFrame.TextRange.Text -match '\d{7}' }).Count
    $savedMark = Get-ChildItem $unzipped -Recurse -File | Select-String -Pattern 'RUDRM mark ' -List
    $results["P7-54 viewer number"] =
        if ($sides -ne 4) { "FAIL: $sides of 4 sides around the shown clip" }
        elseif ($savedMark) { "FAIL: viewer number saved in $($savedMark.Path -join ', ')" }
        else { "PASS" }

    # P7-45: close + reopen
    $pres.Close()
    if ($ppt.Presentations.Count -ne 0) { throw "P7-45: close was canceled (a dialog?), presentation still open" }
    $pres = $ppt.Presentations.Open($path)
    $status = Wait-Status $api '(?m)^["(]'
    $results["P7-45 reopen renders again"] = "PASS ($status)"

    # P7-47: revoke as the creator, then re-validate
    # psql -tAc runs one statement and prints the bare value. "drm-postgres-1" is the database container
    # of the default development stack.
    $licenseId = (docker exec ($env:DRM_POSTGRES_CONTAINER ?? "drm-postgres-1") psql -U drm -d drm -tAc "select license_id from clip_grants where id='$grant'").Trim()
    # bob made the item, so he may revoke. Revalidate() makes the add-in ask the server again now
    # instead of at its next renewal.
    node $helper call bob POST "api/license/$licenseId/revoke" | Out-Null
    $api.Revalidate()
    $status = Wait-Status $api "license revoked"
    $results["P7-47 revocation reverts"] = if ((Get-AllText $pres).Contains($Secret)) { "FAIL: plaintext still shown" } else { "PASS ($status)" }
    $results["P7-47 capture released"] = "windows protected/visible after revert: $($api.CaptureState())"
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
        $results["note"] = "PowerPoint didn't quit cleanly (a dialog was probably open) - force-closed"
    }
}
$results.GetEnumerator() | ForEach-Object { "{0,-36} {1}" -f $_.Key, $_.Value }
"artifacts: $out"
