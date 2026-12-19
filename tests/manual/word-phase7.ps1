# site/verify/test-plan.md phase 7, the in-Word checks that can be scripted
# (P7-20 insert, P7-23 no plaintext in the saved .docx, P7-25 reopen,
# P7-27 revocation). Copy/print blocking (P7-21/22) and capture (P7-28)
# go through Word's UI and still need a human - COM automation calls
# bypass the ribbon's repurposed commands.
#
# Needs: the mTLS stack up, `rudrm-agent pipe-server` running (no
# --allow-any-client), the add-in built in Debug and already trusted once
# (start Word by hand and click Install at the VSTO prompt), and the
# test-automation opt-in:
#   New-Item HKCU:\Software\RUDRM -Force | Out-Null
#   New-ItemProperty HKCU:\Software\RUDRM -Name EnableTestAutomation -PropertyType DWord -Value 1 -Force
#
#   pwsh tests/manual/word-phase7.ps1 -ContentId <id of text-clip.json created by bob>
param(
    [Parameter(Mandatory)] [string] $ContentId,
    [string] $Repo = (Resolve-Path "$PSScriptRoot\..\.."),
    [string] $Secret = "Saved documents must never contain this sentence."
)
$ErrorActionPreference = "Stop"
$helper = Join-Path $Repo "tests\manual\drm-client.mjs"
$out = Join-Path ([IO.Path]::GetTempPath()) "rudrm-p7-$(Get-Date -Format yyyyMMddHHmmss)"
New-Item -ItemType Directory $out | Out-Null
$results = [ordered]@{}

function Wait-Status($api, [string] $pattern, [int] $seconds = 20) {
    $deadline = (Get-Date).AddSeconds($seconds)
    do {
        $s = $api.Status()
        if ($s -match $pattern) { return $s }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "timed out waiting for /$pattern/; last status: $s"
}

function New-Grant {
    $json = node $helper clip alice $ContentId word | Out-String
    if ($json -notmatch '"grantId": "([0-9a-f-]{36})"') { throw "clip grant failed:`n$json" }
    return $Matches[1]
}

if (Get-Process WINWORD -ErrorAction SilentlyContinue) { throw "close Word first - the script needs its own instance" }
$word = New-Object -ComObject Word.Application
$word.Visible = $true
$wordPid = (Get-Process WINWORD | Sort-Object StartTime | Select-Object -Last 1).Id
try {
    $addin = $word.COMAddIns.Item("Rudrm.WordAddIn")
    if (-not $addin.Connect) { throw "add-in not loaded (File > Options > Add-ins > COM Add-ins)" }
    $api = $addin.Object
    if ($null -eq $api) { throw "no automation object: Debug build + HKCU\Software\RUDRM\EnableTestAutomation=1 needed" }

    # P7-20: insert
    $doc = $word.Documents.Add()
    $doc.Content.Text = "Text the user typed before the clip."
    $grant = New-Grant
    $api.InsertGrant($grant) | Out-Null
    $status = Wait-Status $api "shown"
    $results["P7-20 insert + render"] = if ($doc.Content.Text.Contains($Secret)) { "PASS ($status)" } else { "FAIL: plaintext not in document" }

    # P7-23: save, unzip, grep
    $path = Join-Path $out "clip.docx"
    $saved = $api.SaveAs($path)
    $stillShown = $doc.Content.Text.Contains($Secret)
    # Word keeps the saved file open; copy it with shared read before unzipping.
    $copy = Join-Path $out "clip-copy.zip"
    $src = [IO.File]::Open($path, "Open", "Read", "ReadWrite")
    try { $dst = [IO.File]::Create($copy); $src.CopyTo($dst); $dst.Dispose() } finally { $src.Dispose() }
    $unzipped = Join-Path $out "unzipped"
    Expand-Archive $copy $unzipped
    $leak = Get-ChildItem $unzipped -Recurse -File | Select-String -SimpleMatch $Secret -List
    $pkg = Get-ChildItem (Join-Path $unzipped "customXml") -File | Select-String -SimpleMatch "urn:rudrm:clips:v1" -List
    $results["P7-23 saved file has no plaintext"] =
        if ($leak) { "FAIL: plaintext in $($leak.Path -join ', ')" }
        elseif (-not $pkg) { "FAIL: no clip package in customXml" }
        elseif (-not $stillShown) { "FAIL: plaintext not restored after save ($saved)" }
        else { "PASS ($saved; package in $($pkg.Filename); still shown after save)" }

    # P7-25: close + reopen
    $doc.Close(0)
    $doc = $word.Documents.Open($path)
    $status = Wait-Status $api "shown"
    $results["P7-25 reopen renders again"] = "PASS ($status)"

    # P7-27: revoke as the creator, then re-validate
    $licenseId = (docker exec drm-postgres-1 psql -U drm -d drm -tAc "select license_id from clip_grants where id='$grant'").Trim()
    node $helper call bob POST "api/license/$licenseId/revoke" | Out-Null
    $api.Revalidate()
    $status = Wait-Status $api "license revoked"
    $results["P7-27 revocation reverts"] = if ($doc.Content.Text.Contains($Secret)) { "FAIL: plaintext still shown" } else { "PASS ($status)" }
    $doc.Close(0)
}
catch {
    $results["error"] = $_.Exception.Message
}
finally {
    try { $word.Quit(0) } catch { }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
    # Word + VSTO shutdown takes a few seconds. A modal dialog left by a
    # failure blocks Quit for good; this instance is the script's own.
    for ($i = 0; $i -lt 30 -and (Get-Process -Id $wordPid -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
    if (Get-Process -Id $wordPid -ErrorAction SilentlyContinue) {
        Stop-Process -Id $wordPid -Force
        $results["note"] = "Word didn't quit cleanly (a dialog was probably open) - force-closed"
    }
}
$results.GetEnumerator() | ForEach-Object { "{0,-36} {1}" -f $_.Key, $_.Value }
"artifacts: $out"
