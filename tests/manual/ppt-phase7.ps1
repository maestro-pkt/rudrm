<#
.SYNOPSIS
  Test plan phase 7 (PowerPoint): P7-40 insert, P7-43 no plaintext in the
  saved .pptx, P7-44 capture exclusion on every window (incl. slide show),
  P7-45 reopen, P7-47 revocation.
.DESCRIPTION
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
  --allow-any-client); add-in built Debug and trusted once;
  HKCU\Software\RUDRM\EnableTestAutomation=1.
#>
# site/verify/test-plan.md phase 7, PowerPoint: the scriptable checks P7-40 insert,
# P7-43 no plaintext in the saved .pptx, P7-44 capture exclusion on every
# PowerPoint window (incl. the slide show), P7-45 reopen, P7-47 revocation.
# Copy/print blocking goes through PowerPoint's UI and still needs a human.
#
# Needs: the mTLS stack up, `rudrm-agent pipe-server` running (no
# --allow-any-client), the add-in built in Debug and already trusted once
# (start PowerPoint by hand and click Install at the VSTO prompt), and the
# test-automation opt-in:
#   New-Item HKCU:\Software\RUDRM -Force | Out-Null
#   New-ItemProperty HKCU:\Software\RUDRM -Name EnableTestAutomation -PropertyType DWord -Value 1 -Force
#
#   pwsh tests/manual/ppt-phase7.ps1 -ContentId <id of text-clip.json created by bob>
param(
    [Parameter(Mandatory)] [string] $ContentId,
    [string] $Repo = (Resolve-Path "$PSScriptRoot\..\.."),
    [string] $Secret = "Saved documents must never contain this sentence."
)
$ErrorActionPreference = "Stop"
$helper = Join-Path $Repo "tests\manual\drm-client.mjs"
$out = Join-Path ([IO.Path]::GetTempPath()) "rudrm-p7ppt-$(Get-Date -Format yyyyMMddHHmmss)"
New-Item -ItemType Directory $out | Out-Null
$results = [ordered]@{}

# Poll an add-in API call until its status text matches $pattern (the pane renders asynchronously).
function Wait-Status($api, [string] $pattern, [int] $seconds = 20) {
    $deadline = (Get-Date).AddSeconds($seconds)
    do {
        $s = $api.Status()
        if ($s -match $pattern) { return $s }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "timed out waiting for /$pattern/; last status: $s"
}

# Ask the server for a fresh clip grant via drm-client.mjs (returns the grant id).
function New-Grant {
    $json = node $helper clip alice $ContentId ppt | Out-String
    if ($json -notmatch '"grantId": "([0-9a-f-]{36})"') { throw "clip grant failed:`n$json" }
    return $Matches[1]
}

# All text in the presentation, shape by shape (for placeholder/secret assertions).
function Get-AllText($pres) {
    $sb = [Text.StringBuilder]::new()
    foreach ($slide in $pres.Slides) { foreach ($sh in $slide.Shapes) { if ($sh.HasTextFrame) { [void]$sb.AppendLine($sh.TextFrame.TextRange.Text) } } }
    $sb.ToString()
}

if (Get-Process POWERPNT -ErrorAction SilentlyContinue) { throw "close PowerPoint first - the script needs its own instance" }
$ppt = New-Object -ComObject PowerPoint.Application
$ppt.Visible = -1   # msoTrue
$pptPid = (Get-Process POWERPNT | Sort-Object StartTime | Select-Object -Last 1).Id
try {
    $addin = $ppt.COMAddIns.Item("Rudrm.PowerPointAddIn")
    if (-not $addin.Connect) { throw "add-in not loaded (File > Options > Add-ins > COM Add-ins)" }
    $api = $addin.Object
    if ($null -eq $api) { throw "no automation object: Debug build + HKCU\Software\RUDRM\EnableTestAutomation=1 needed" }

    # P7-40: insert onto slide 1
    $pres = $ppt.Presentations.Add(-1)
    [void]$pres.Slides.Add(1, 12)   # ppLayoutBlank
    $grant = New-Grant
    $api.InsertGrant($grant) | Out-Null
    $status = Wait-Status $api "shown"
    $results["P7-40 insert + render"] = if ((Get-AllText $pres).Contains($Secret)) { "PASS ($status)" } else { "FAIL: plaintext not on the slide" }

    # P7-44: capture exclusion on every window, then again during a slide show
    $editCapture = $api.CaptureState()
    $pres.SlideShowSettings.Run() | Out-Null
    Start-Sleep -Seconds 3   # the guard re-applies within 1 s
    $showCapture = $api.CaptureState()
    $pres.SlideShowWindow.View.Exit()
    $ok = { param($s) $p, $v = $s -split "/"; [int]$v -gt 0 -and $p -eq $v }
    $results["P7-44 capture exclusion"] = if ((& $ok $editCapture) -and (& $ok $showCapture)) { "PASS (protected/visible windows: editing $editCapture, slide show $showCapture)" } else { "FAIL: editing $editCapture, slide show $showCapture" }

    # P7-43: save, unzip, grep
    $path = Join-Path $out "clip.pptx"
    $saved = $api.SaveAs($path)
    $stillShown = (Get-AllText $pres).Contains($Secret)
    $copy = Join-Path $out "clip-copy.zip"
    $src = [IO.File]::Open($path, "Open", "Read", "ReadWrite")
    try { $dst = [IO.File]::Create($copy); $src.CopyTo($dst); $dst.Dispose() } finally { $src.Dispose() }
    $unzipped = Join-Path $out "unzipped"
    Expand-Archive $copy $unzipped
    $leak = Get-ChildItem $unzipped -Recurse -File | Select-String -SimpleMatch $Secret -List
    $pkg = Get-ChildItem $unzipped -Recurse -File -Filter *.xml | Select-String -SimpleMatch "urn:rudrm:clips:v1" -List
    $results["P7-43 saved file has no plaintext"] =
        if ($leak) { "FAIL: plaintext in $($leak.Path -join ', ')" }
        elseif (-not $pkg) { "FAIL: no clip package in customXml" }
        elseif (-not $stillShown) { "FAIL: plaintext not restored after save ($saved)" }
        else { "PASS ($saved; package in $($pkg.Filename -join ', '); still shown after save)" }

    # P7-45: close + reopen
    $pres.Close()
    if ($ppt.Presentations.Count -ne 0) { throw "P7-45: close was cancelled (a dialog?), presentation still open" }
    $pres = $ppt.Presentations.Open($path)
    $status = Wait-Status $api "shown"
    $results["P7-45 reopen renders again"] = "PASS ($status)"

    # P7-47: revoke as the creator, then re-validate
    $licenseId = (docker exec drm-postgres-1 psql -U drm -d drm -tAc "select license_id from clip_grants where id='$grant'").Trim()
    node $helper call bob POST "api/license/$licenseId/revoke" | Out-Null
    $api.Revalidate()
    $status = Wait-Status $api "license revoked"
    $results["P7-47 revocation reverts"] = if ((Get-AllText $pres).Contains($Secret)) { "FAIL: plaintext still shown" } else { "PASS ($status)" }
    $results["P7-47 capture released"] = "windows protected/visible after revert: $($api.CaptureState())"
    $pres.Saved = -1
    $pres.Close()
}
catch {
    $results["error"] = $_.Exception.Message
}
finally {
    # PowerPoint stays alive while any automation reference is outstanding.
    foreach ($o in @($api, $pres)) { if ($o) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($o) } catch { } } }
    $api = $null; $pres = $null; [GC]::Collect(); [GC]::WaitForPendingFinalizers()
    try { $ppt.Quit() } catch { }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($ppt)
    for ($i = 0; $i -lt 30 -and (Get-Process -Id $pptPid -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
    if (Get-Process -Id $pptPid -ErrorAction SilentlyContinue) {
        Stop-Process -Id $pptPid -Force
        $results["note"] = "PowerPoint didn't quit cleanly (a dialog was probably open) - force-closed"
    }
}
$results.GetEnumerator() | ForEach-Object { "{0,-36} {1}" -f $_.Key, $_.Value }
"artifacts: $out"
