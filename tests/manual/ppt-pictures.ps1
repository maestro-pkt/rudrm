<#
.SYNOPSIS
  Rich-clip step 4 (site/history/rich-clip-design.md): pictures clipped into
  real PowerPoint - P7-70 insert, P7-71 saved .pptx holds no picture/plaintext,
  P7-72 reopen renders, P7-73 revocation replaces with the placeholder box.
.DESCRIPTION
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
# Step 4 of site/history/rich-clip-design.md: pictures clipped into real PowerPoint.
#   P7-70 insert shows the picture, embedded (never linked), and the temp folder is empty after
#   P7-71 the saved .pptx holds no picture (ppt/media is empty) and no plaintext; still shown after save
#   P7-72 reopening renders it again
#   P7-73 revocation replaces the picture with the placeholder box
# Same setup as ppt-phase7.ps1; the content is a document with a picture:
#   node tests/manual/make-picture-doc.mjs
#   pwsh tests/manual/ppt-pictures.ps1 -ContentId <that id>
param(
    [Parameter(Mandatory)] [string] $ContentId,
    [string] $Repo = (Resolve-Path "$PSScriptRoot\..\.."),
    [string] $Secret = "Saved documents must never contain this sentence."
)
$ErrorActionPreference = "Stop"
$helper = Join-Path $Repo "tests\manual\drm-client.mjs"
$out = Join-Path ([IO.Path]::GetTempPath()) "rudrm-p7ppic-$(Get-Date -Format yyyyMMddHHmmss)"
New-Item -ItemType Directory $out | Out-Null
$results = [ordered]@{}
$tmpDir = Join-Path $env:LOCALAPPDATA "RUDRM\tmp"

# Poll an add-in API call until its status text matches $pattern (the pane renders asynchronously).
function Wait-Status($api, [string] $pattern, [int] $seconds = 30) {
    $deadline = (Get-Date).AddSeconds($seconds)
    do {
        $s = $api.Status()
        if ($s -match $pattern) { return $s }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "timed out waiting for /$pattern/; last status: $s"
}

# All text in the presentation, shape by shape (for placeholder/secret assertions).
function Get-AllText($pres) {
    $sb = [Text.StringBuilder]::new()
    foreach ($slide in $pres.Slides) { foreach ($sh in $slide.Shapes) { if ($sh.HasTextFrame) { [void]$sb.AppendLine($sh.TextFrame.TextRange.Text) } } }
    $sb.ToString()
}

# Shape.Type: 13 = picture, 11 = linked picture. Picture slots carry the RUDRM-PIC tag.
# The tagged picture slots in the presentation (see the Shape.Type note above Get-Slots in the body).
function Get-Slots($pres) {
    foreach ($slide in $pres.Slides) { foreach ($sh in $slide.Shapes) { if ($sh.Tags.Item("RUDRM-PIC")) { $sh } } }
}

# Poll until $count picture slots show a rendered picture.
function Wait-Pictures($pres, [int] $count, [int] $seconds = 30) {
    $deadline = (Get-Date).AddSeconds($seconds)
    do {
        $n = @(Get-Slots $pres | Where-Object { $_.Type -eq 13 }).Count
        if ($n -eq $count) { return }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
}

if (Get-Process POWERPNT -ErrorAction SilentlyContinue) { throw "close PowerPoint first - the script needs its own instance" }
$json = node $helper clip alice $ContentId ppt | Out-String
if ($json -notmatch '"grantId": "([0-9a-f-]{36})"') { throw "clip grant failed:`n$json" }
$grant = $Matches[1]

$ppt = New-Object -ComObject PowerPoint.Application
$ppt.Visible = -1
$pptPid = (Get-Process POWERPNT | Sort-Object StartTime | Select-Object -Last 1).Id
try {
    $addin = $ppt.COMAddIns.Item("Rudrm.PowerPointAddIn")
    if (-not $addin.Connect) { throw "add-in not loaded" }
    $api = $addin.Object
    if ($null -eq $api) { throw "no automation object: Debug build + HKCU\Software\RUDRM\EnableTestAutomation=1 needed" }

    $pres = $ppt.Presentations.Add(-1)
    [void]$pres.Slides.Add(1, 12)
    $api.InsertGrant($grant) | Out-Null
    $status = Wait-Status $api "shown"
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
    $src = [IO.File]::Open($path, "Open", "Read", "ReadWrite")
    try { $dst = [IO.File]::Create($copy); $src.CopyTo($dst); $dst.Dispose() } finally { $src.Dispose() }
    $unzipped = Join-Path $out "unzipped"
    Expand-Archive $copy $unzipped
    $media = @(Get-ChildItem (Join-Path $unzipped "ppt\media") -File -ErrorAction SilentlyContinue)
    $leak = Get-ChildItem $unzipped -Recurse -File | Select-String -SimpleMatch $Secret -List
    $results["P7-71 saved file holds no picture or plaintext"] =
        if ($media.Count -eq 0 -and -not $leak -and $stillShown -eq 1) { "PASS (still shown after save)" } else { "FAIL: media=$($media.Count) leak=$([bool]$leak) shownAfterSave=$stillShown" }

    $pres.Close()
    if ($ppt.Presentations.Count -ne 0) { throw "close was cancelled (a dialog?), presentation still open" }
    $pres = $ppt.Presentations.Open($path)
    Wait-Status $api "shown" | Out-Null
    Wait-Pictures $pres 1
    $n = @(Get-Slots $pres | Where-Object { $_.Type -eq 13 }).Count
    $results["P7-72 reopen renders the picture again"] = if ($n -eq 1) { "PASS" } else { "FAIL: pictures=$n" }

    $licenseId = (docker exec drm-postgres-1 psql -U drm -d drm -tAc "select license_id from clip_grants where id='$grant'").Trim()
    node $helper call bob POST "api/license/$licenseId/revoke" | Out-Null
    $api.Revalidate()
    Wait-Pictures $pres 0
    $pics = @(Get-Slots $pres | Where-Object { $_.Type -eq 13 }).Count
    $boxes = @(Get-Slots $pres | Where-Object { $_.Type -ne 13 -and $_.TextFrame.TextRange.Text -like "*Protected picture*" }).Count
    $results["P7-73 revocation leaves only the placeholder"] =
        if ($pics -eq 0 -and $boxes -eq 1 -and -not (Get-AllText $pres).Contains($Secret)) { "PASS" } else { "FAIL: pictures=$pics placeholders=$boxes" }
    $pres.Saved = -1
    $pres.Close()
}
catch {
    $results["error"] = $_.Exception.Message
}
finally {
    foreach ($o in @($api, $pres)) { if ($o) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($o) } catch { } } }
    $api = $null; $pres = $null; [GC]::Collect(); [GC]::WaitForPendingFinalizers()
    try { $ppt.Quit() } catch { }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($ppt)
    for ($i = 0; $i -lt 30 -and (Get-Process -Id $pptPid -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
    if (Get-Process -Id $pptPid -ErrorAction SilentlyContinue) {
        Stop-Process -Id $pptPid -Force
        $results["note"] = "PowerPoint didn't quit cleanly - force-closed"
    }
}
$results.GetEnumerator() | ForEach-Object { "{0,-50} {1}" -f $_.Key, $_.Value }
"artifacts: $out"
