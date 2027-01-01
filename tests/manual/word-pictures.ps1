<#
.SYNOPSIS
  Rich-clip step 3 (site/history/rich-clip-design.md): pictures clipped into
  real Word - P7-80 insert, P7-81 saved .docx has no picture/plaintext,
  P7-82 reopen renders, P7-83 revocation removes.
.DESCRIPTION
  Run by hand on Windows. Prints one PASS or FAIL line per row, then the
  folder with the saved files.
  Same COM setup as word-phase7.ps1, but the content is a document with a
  picture (make it with make-picture-doc.mjs). The picture must arrive
  embedded (word/media in the saved file stays empty) and render again on
  reopen from the clip's CustomXMLPart, with no new grant.
.PARAMETER ContentId
  Id printed by tests/manual/make-picture-doc.mjs.
.PARAMETER Repo
  Repo root (default: two levels up from this script).
.PARAMETER Secret
  Sentinel sentence that must never appear in the saved file.
.EXAMPLE
  node tests/manual/make-picture-doc.mjs
  pwsh tests/manual/word-pictures.ps1 -ContentId <that id>
.NOTES
  Prerequisites as word-phase7.ps1 (stack, pipe-server, trusted Debug add-in,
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
$out = Join-Path ([IO.Path]::GetTempPath()) "rudrm-p7pic-$(Get-Date -Format yyyyMMddHHmmss)"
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
function Wait-Status($api, [string] $pattern, [int] $seconds = 30) {
    $deadline = (Get-Date).AddSeconds($seconds)
    do {
        $s = $api.Status()
        if ($s -match $pattern) { return $s }
        Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "timed out waiting for /$pattern/; last status: $s"
}

# COM (Component Object Model) is how one Windows program drives another: New-Object -ComObject
# starts Word and returns an object whose methods act on it. An instance that was open already
# could be the one we get, and holds someone's work, so refuse to run beside it.
if (Get-Process WINWORD -ErrorAction SilentlyContinue) { throw "close Word first - the script needs its own instance" }
# A grant is a one-time permission to insert protected content. -match fills $Matches: item 1 is the
# text in the pattern's brackets, the grant's id.
$json = node $helper clip alice $ContentId word | Out-String
if ($json -notmatch '"grantId": "([0-9a-f-]{36})"') { throw "clip grant failed:`n$json" }
$grant = $Matches[1]

$word = New-Object -ComObject Word.Application
$word.Visible = $true
# COM doesn't tell us the process id. The newest process is the one just started.
$wordPid = (Get-Process WINWORD | Sort-Object StartTime | Select-Object -Last 1).Id
try {
    # COMAddIns lists the loaded add-ins. An add-in may offer an object for automation: ours does so only
    # in a Debug build with the registry opt-in, so a release build gives $null here.
    $addin = $word.COMAddIns.Item("Rudrm.WordAddIn")
    if (-not $addin.Connect) { throw "add-in not loaded" }
    $api = $addin.Object
    if ($null -eq $api) { throw "no automation object: Debug build + HKCU\Software\RUDRM\EnableTestAutomation=1 needed" }

    $doc = $word.Documents.Add()
    $doc.Content.Text = "Typed before."
    $api.InsertGrant($grant) | Out-Null
    $status = Wait-Status $api '(?m)^["(]'
    $deadline = (Get-Date).AddSeconds(15)
    while ($doc.InlineShapes.Count -eq 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }

    # An InlineShape is a picture that sits in the text. Type 3 = embedded, 4 = linked to a file outside.
    $types = @($doc.InlineShapes | ForEach-Object { $_.Type })
    $results["P7-80 picture inserted, embedded"] =
        if ($types.Count -eq 1 -and $types[0] -eq 3) { "PASS ($status)" } else { "FAIL: inline shapes = [$($types -join ',')] (3 = picture, 4 = linked)" }
    $shape = $doc.InlineShapes.Item(1)
    $results["P7-80b picture size"] =
        if ($shape.Width -gt 100 -and $shape.Height -gt 20) { "PASS ($([int]$shape.Width) x $([int]$shape.Height) pt)" } else { "FAIL: $($shape.Width) x $($shape.Height)" }
    $results["P7-80c text around it"] =
        if ($doc.Content.Text.Contains($Secret) -and $doc.Content.Text.Contains("Picture clip")) { "PASS" } else { "FAIL: text missing" }

    $path = Join-Path $out "pic.docx"
    $api.SaveAs($path) | Out-Null    # the add-in's strip-save-restore; Word's own SaveAs2 bypasses nothing but isn't what the ribbon calls
    $stillShown = $doc.InlineShapes.Count
    # Word keeps the saved file open; copy it with shared read before unzipping.
    $copy = Join-Path $out "pic.zip"
    # FileShare "ReadWrite" lets us read the file while Word still has it open. A .docx is a zip
    # archive of XML files, so the copy is named .zip for Expand-Archive.
    $src = [IO.File]::Open($path, "Open", "Read", "ReadWrite")
    try { $dst = [IO.File]::Create($copy); $src.CopyTo($dst); $dst.Dispose() } finally { $src.Dispose() }
    $results["P7-81b picture still shown after save"] = if ($stillShown -eq 1) { "PASS" } else { "FAIL: shapes=$stillShown" }
    # 0 = wdDoNotSaveChanges: close without asking.
    $doc.Close(0)

    $unzipped = Join-Path $out "unzipped"
    Expand-Archive $copy $unzipped
    $media = @(Get-ChildItem (Join-Path $unzipped "word\media") -File -ErrorAction SilentlyContinue)
    # -SimpleMatch searches for plain text rather than a regular expression; -List stops at the first
    # match in each file.
    $leak = Get-ChildItem $unzipped -Recurse -File | Select-String -SimpleMatch $Secret -List
    $results["P7-81 saved file holds no picture or plaintext"] =
        if ($media.Count -eq 0 -and -not $leak) { "PASS" } else { "FAIL: media=$($media.Count) leak=$([bool]$leak)" }

    $doc = $word.Documents.Open($path)
    $deadline = (Get-Date).AddSeconds(30)
    while ($doc.InlineShapes.Count -eq 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
    $results["P7-82 reopen renders the picture again"] =
        if ($doc.InlineShapes.Count -eq 1 -and $doc.InlineShapes.Item(1).Type -eq 3) { "PASS" } else { "FAIL: shapes=$($doc.InlineShapes.Count)" }

    # psql -tAc runs one statement and prints the bare value. "drm-postgres-1" is the database container
    # of the default development stack.
    $licenseId = (docker exec ($env:DRM_POSTGRES_CONTAINER ?? "drm-postgres-1") psql -U drm -d drm -tAc "select license_id from clip_grants where id='$grant'").Trim()
    # bob made the item, so he may revoke. Revalidate() makes the add-in ask the server again now
    # instead of at its next renewal.
    node $helper call bob POST "api/license/$licenseId/revoke" | Out-Null
    $api.Revalidate()
    $deadline = (Get-Date).AddSeconds(30)
    while ($doc.InlineShapes.Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
    $results["P7-83 revocation removes the picture"] =
        if ($doc.InlineShapes.Count -eq 0 -and -not $doc.Content.Text.Contains($Secret)) { "PASS" } else { "FAIL: shapes=$($doc.InlineShapes.Count)" }
    $doc.Close(0)
}
catch {
    # Any failure above lands here, so that the results so far are still printed.
    $results["error"] = $_.Exception.Message
}
finally {
    try { $word.Quit(0) } catch { }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
    # A modal dialog left by a failure blocks Quit for good; this instance is the script's own.
    # Give Word up to 15 seconds (30 x 500 ms) to close by itself, then end the process.
    for ($i = 0; $i -lt 30 -and (Get-Process -Id $wordPid -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
    if (Get-Process -Id $wordPid -ErrorAction SilentlyContinue) {
        Stop-Process -Id $wordPid -Force
        $results["note"] = "Word didn't quit cleanly - force-closed"
    }
}
$results.GetEnumerator() | ForEach-Object { "{0,-50} {1}" -f $_.Key, $_.Value }
"artifacts: $out"
