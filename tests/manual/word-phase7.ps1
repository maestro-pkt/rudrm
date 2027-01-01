<#
.SYNOPSIS
  Test plan phase 7 (Word): scriptable in-Word checks P7-20 insert, P7-23 no
  plaintext in the saved .docx, P7-25 reopen, P7-27 revocation.
.DESCRIPTION
  Run by hand on Windows; the rows are in site/verify/test-plan.md, phase 7.
  Prints one PASS or FAIL line per row, then the folder with the saved files.
  Drives real Word over COM automation with the Rudrm.Word add-in installed:
  inserts a clip, saves, unzips the .docx and greps for the secret sentence,
  reopens, then revokes as the creator and re-validates. Copy/print blocking
  (P7-21/22) and capture exclusion (P7-28) go through Word's UI and need a
  human - COM calls bypass the ribbon's repurposed commands.
.PARAMETER ContentId
  Id of a text item created by bob (fixture text-clip.json) that the signed-in
  person may clip to Word.
.PARAMETER Repo
  Repo root (default: two levels up from this script).
.PARAMETER Secret
  Sentinel sentence that must never appear in the saved file.
.EXAMPLE
  pwsh tests/manual/word-phase7.ps1 -ContentId <id>
.NOTES
  Prerequisites: mTLS stack up; rudrm-agent pipe-server running (no
  --allow-any-client); add-in built Debug and trusted once (start Word by hand,
  click Install at the VSTO prompt); HKCU\Software\RUDRM\EnableTestAutomation=1, set with:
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
$out = Join-Path ([IO.Path]::GetTempPath()) "rudrm-p7-$(Get-Date -Format yyyyMMddHHmmss)"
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
  A grant is a one-time permission to insert protected content into Word. drm-client.mjs
  requests it as alice, as the viewer's "Copy to..." button would. -match fills the automatic
  variable $Matches: item 1 is the text in the pattern's first pair of brackets.
  Called by: the main script below, once.
#>
function New-Grant {
    $json = node $helper clip alice $ContentId word | Out-String
    if ($json -notmatch '"grantId": "([0-9a-f-]{36})"') { throw "clip grant failed:`n$json" }
    return $Matches[1]
}

# COM (Component Object Model) is how one Windows program drives another: New-Object -ComObject
# starts Word and returns an object whose methods act on it. An instance that was open already
# could be the one we get, and holds someone's work, so refuse to run beside it.
if (Get-Process WINWORD -ErrorAction SilentlyContinue) { throw "close Word first - the script needs its own instance" }
$word = New-Object -ComObject Word.Application
$word.Visible = $true
# COM doesn't tell us the process id. The newest process is the one just started.
$wordPid = (Get-Process WINWORD | Sort-Object StartTime | Select-Object -Last 1).Id
try {
    # COMAddIns lists the loaded add-ins. An add-in may offer an object for automation: ours does so only
    # in a Debug build with the registry opt-in, so a release build gives $null here.
    $addin = $word.COMAddIns.Item("Rudrm.WordAddIn")
    if (-not $addin.Connect) { throw "add-in not loaded (File > Options > Add-ins > COM Add-ins)" }
    $api = $addin.Object
    if ($null -eq $api) { throw "no automation object: Debug build + HKCU\Software\RUDRM\EnableTestAutomation=1 needed" }

    # P7-20: insert
    $doc = $word.Documents.Add()
    $doc.Content.Text = "Text the user typed before the clip."
    $grant = New-Grant
    $api.InsertGrant($grant) | Out-Null
    $status = Wait-Status $api '(?m)^["(]'
    $results["P7-20 insert + render"] = if ($doc.Content.Text.Contains($Secret)) { "PASS ($status)" } else { "FAIL: plaintext not in document" }

    # P7-23: save, unzip, grep
    $path = Join-Path $out "clip.docx"
    $saved = $api.SaveAs($path)
    $stillShown = $doc.Content.Text.Contains($Secret)
    # Word keeps the saved file open; copy it with shared read before unzipping.
    $copy = Join-Path $out "clip-copy.zip"
    # FileShare "ReadWrite" lets us read the file while Word still has it open. A .docx is a zip
    # archive of XML files, so the copy is named .zip for Expand-Archive.
    $src = [IO.File]::Open($path, "Open", "Read", "ReadWrite")
    try { $dst = [IO.File]::Create($copy); $src.CopyTo($dst); $dst.Dispose() } finally { $src.Dispose() }
    $unzipped = Join-Path $out "unzipped"
    Expand-Archive $copy $unzipped
    # -SimpleMatch searches for plain text rather than a regular expression; -List stops at the first
    # match in each file.
    $leak = Get-ChildItem $unzipped -Recurse -File | Select-String -SimpleMatch $Secret -List
    $pkg = Get-ChildItem (Join-Path $unzipped "customXml") -File | Select-String -SimpleMatch "urn:rudrm:clips:v1" -List
    $results["P7-23 saved file has no plaintext"] =
        if ($leak) { "FAIL: plaintext in $($leak.Path -join ', ')" }
        elseif (-not $pkg) { "FAIL: no clip package in customXml" }
        elseif (-not $stillShown) { "FAIL: plaintext not restored after save ($saved)" }
        else { "PASS ($saved; package in $($pkg.Filename); still shown after save)" }

    # P7-53: what shows names the viewer (the frame, or "[Shown to N]" after a short clip); the
    # saved file must hold that number nowhere
    $number = if ($doc.Content.Text -match '(?<!\d)\d{7}(?!\d)') { $Matches[0] }
    $savedLine = if ($number) { Get-ChildItem $unzipped -Recurse -File | Select-String -SimpleMatch $number -List }
    $results["P7-53 viewer number"] =
        if (-not $number) { "FAIL: no viewer number in the shown clip" }
        elseif ($savedLine) { "FAIL: viewer number saved in $($savedLine.Path -join ', ')" }
        else { "PASS" }

    # P7-25: close + reopen
    # 0 = wdDoNotSaveChanges: close without asking.
    $doc.Close(0)
    $doc = $word.Documents.Open($path)
    $status = Wait-Status $api '(?m)^["(]'
    $results["P7-25 reopen renders again"] = "PASS ($status)"

    # P7-27: revoke as the creator, then re-validate
    # psql -tAc runs one statement and prints the bare value. "drm-postgres-1" is the database container
    # of the default development stack.
    $licenseId = (docker exec ($env:DRM_POSTGRES_CONTAINER ?? "drm-postgres-1") psql -U drm -d drm -tAc "select license_id from clip_grants where id='$grant'").Trim()
    # bob made the item, so he may revoke. Revalidate() makes the add-in ask the server again now
    # instead of at its next renewal.
    node $helper call bob POST "api/license/$licenseId/revoke" | Out-Null
    $api.Revalidate()
    $status = Wait-Status $api "license revoked"
    $results["P7-27 revocation reverts"] = if ($doc.Content.Text.Contains($Secret)) { "FAIL: plaintext still shown" } else { "PASS ($status)" }
    $doc.Close(0)
}
catch {
    # Any failure above lands here, so that the results so far are still printed.
    $results["error"] = $_.Exception.Message
}
finally {
    try { $word.Quit(0) } catch { }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
    # Word + VSTO shutdown takes a few seconds. A modal dialog left by a
    # failure blocks Quit for good; this instance is the script's own.
    # Give Word up to 15 seconds (30 x 500 ms) to close by itself, then end the process.
    for ($i = 0; $i -lt 30 -and (Get-Process -Id $wordPid -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
    if (Get-Process -Id $wordPid -ErrorAction SilentlyContinue) {
        Stop-Process -Id $wordPid -Force
        $results["note"] = "Word didn't quit cleanly (a dialog was probably open) - force-closed"
    }
}
$results.GetEnumerator() | ForEach-Object { "{0,-36} {1}" -f $_.Key, $_.Value }
"artifacts: $out"
