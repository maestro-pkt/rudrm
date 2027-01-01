<#
.SYNOPSIS
  Builds every release artifact, then publishes them to this repo's Forgejo.
.DESCRIPTION
  Builds the server container image, the Windows MSI and the browser
  extension store package (plus SHA256SUMS.txt), then pushes the image to
  the Forgejo container registry and uploads the files to release v<version>.
  Everything is built before anything is uploaded, and the cheap checks
  (token present, clean and pushed tree, release not already there) run
  first. A release is never overwritten: delete it in Forgejo, or pick a new version.
  Forgejo's host, owner and repo come from `git remote get-url origin`
  (https://<host>/<owner>/<repo>.git), so the image is <host>/<owner>/<repo>:<version>.
  Run by: a maintainer, by hand on Windows (site/install/msi-build.md).
.PARAMETER Version
  Release version, exactly three numeric parts (e.g. 1.0.1). The image tag
  is the bare version; the Forgejo release is v<version>.
.PARAMETER ChromeExtensionId
.PARAMETER EdgeExtensionId
  Our store listing IDs, passed to build-msi.ps1, which defaults Edge to our Edge
  Add-ons listing; Chrome is empty until a listing exists.
.PARAMETER User
  Registry login name when it is not the repo owner (default $env:FORGEJO_USER).
.PARAMETER NoUpload
  Build only; touch nothing remote.
.PARAMETER AllowDirty
  Allow a dirty working tree. Off by default because the MSI and image are
  built from the tree - a release must be reproducible from a commit.
.EXAMPLE
  $env:FORGEJO_TOKEN = "<access token with write:repository, write:package>"
  .\deploy\release.ps1 -Version 1.0.1
  .\deploy\release.ps1 -Version 1.0.1 -NoUpload
.NOTES
  Needs docker, cargo, Visual Studio 2026 MSBuild (Office workload) and WiX 7.
  Requires PowerShell 7 (the multipart upload uses -Form).
#>
#Requires -Version 7
param(
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
  # Our Chrome Web Store / Edge Add-ons IDs, passed to build-msi.ps1 (Chrome: no listing yet).
  [string]$ChromeExtensionId = "",
  [string]$EdgeExtensionId = "",
  # Registry login name when it isn't the repo owner.
  [string]$User = $env:FORGEJO_USER,
  [switch]$NoUpload,
  # The MSI and image are built from the working tree, so a dirty tree is refused by default.
  [switch]$AllowDirty
)
# Make a failing cmdlet end the script. Programs (git, docker) need the check in Run below.
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tag = "v$Version"

# The image is built from the working tree, and git can be told to ignore changes to server/.env
# (setup.ps1 does that for an unencrypted copy), so the clean-tree check below doesn't see them.
if ((git -C $repo hash-object server/.env) -ne (git -C $repo rev-parse HEAD:server/.env)) {
  throw 'server/.env differs from the committed, encrypted one and would be published in the image. Restore it first: git update-index --no-skip-worktree server/.env; git checkout server/.env'
}

<#
.SYNOPSIS
  Runs one external step and fails on its exit code.
.DESCRIPTION
  Native commands do not throw under $ErrorActionPreference, so skipping this would publish a
  half-built release after a failed docker step.
  Called by: the docker build and push steps below.
.PARAMETER what
  The step's name, for the error message.
.PARAMETER cmd
  The command, in braces.
#>
function Run([string]$what, [scriptblock]$cmd) {
  & $cmd
  if ($LASTEXITCODE) { throw "$what failed (exit $LASTEXITCODE)" }
}

# Work out the Forgejo addresses from the origin URL. -match fills $Matches with the bracketed parts.
$origin = (git -C $repo remote get-url origin).Trim()
if ($origin -notmatch '^https://([^/]+)/([^/]+)/([^/]+?)(\.git)?$') { throw "origin is not an https Forgejo URL: $origin" }
$hostName, $owner, $name = $Matches[1], $Matches[2], $Matches[3]
$api = "https://$hostName/api/v1/repos/$owner/$name"
$image = "$hostName/$owner/$name".ToLowerInvariant()
if (-not $User) { $User = $owner }
$headers = @{ Authorization = "token $env:FORGEJO_TOKEN" }
$sha = (git -C $repo rev-parse HEAD).Trim()

# The checks that need nothing built. The lookup of the release is meant to fail with 404 (not found);
# any other error is a real one.
if (-not $NoUpload) {
  if (-not $env:FORGEJO_TOKEN) { throw "set FORGEJO_TOKEN (scopes write:repository, write:package)" }
  if (-not $AllowDirty -and (git -C $repo status --porcelain)) { throw "working tree is not clean (the artifacts are built from it); commit, or pass -AllowDirty" }
  git -C $repo fetch origin --quiet
  if (-not (git -C $repo branch -r --contains $sha)) { throw "HEAD $sha is not pushed to origin; push it first (the release tag points at it)" }
  $exists = $true
  try { Invoke-RestMethod "$api/releases/tags/$tag" -Headers $headers | Out-Null }
  catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 404) { throw }
    $exists = $false
  }
  if ($exists) { throw "release $tag already exists on $hostName" }
}

# ---- build ------------------------------------------------------------------------------
Run "docker build" { docker build --target prod -t "${image}:$Version" -t "${image}:latest" (Join-Path $repo "server") }

# The MSI. @msiArgs ("splatting") passes the table's entries as named parameters.
$msiArgs = @{ Version = $Version }
if ($ChromeExtensionId) { $msiArgs.ChromeExtensionId = $ChromeExtensionId }
if ($EdgeExtensionId) { $msiArgs.EdgeExtensionId = $EdgeExtensionId }
& (Join-Path $repo "deploy\msi\build-msi.ps1") @msiArgs
$msi = Join-Path $repo "deploy\msi\out\rudrm-$Version.msi"
if (-not (Test-Path $msi)) { throw "MSI not found: $msi" }

& (Join-Path $repo "extension\build-package.ps1")
$extVersion = (Get-Content -Raw (Join-Path $repo "extension\manifest.json") | ConvertFrom-Json).version
$ext = Join-Path $repo "extension\out\rudrm-extension-$extVersion.zip"
if (-not (Test-Path $ext)) { throw "extension package not found: $ext" }

# Checksums in the format `sha256sum -c` reads: hash, two spaces, name. Written without a byte-order
# mark and with Unix line endings, which that tool needs.
$sums = Join-Path $repo "deploy\msi\out\SHA256SUMS-$Version.txt"
$assets = @($msi, $ext)
$lines = foreach ($f in $assets) { "{0}  {1}" -f (Get-FileHash $f -Algorithm SHA256).Hash.ToLowerInvariant(), (Split-Path $f -Leaf) }
[IO.File]::WriteAllText($sums, (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
$assets += $sums
# Apache-2.0 requires the LICENSE and NOTICE to travel with the distribution.
foreach ($f in @((Join-Path $repo "deploy\msi\out\LICENSE"), (Join-Path $repo "deploy\msi\out\NOTICE"))) {
  if (-not (Test-Path $f)) { throw "license file not found (build-msi.ps1 copies it to out/): $f" }
  $assets += $f
}

if ($NoUpload) {
  Write-Output "built (nothing uploaded): ${image}:$Version"
  $assets | ForEach-Object { Write-Output "  $_" }
  return
}

# ---- publish ----------------------------------------------------------------------------
# The token goes in through the pipe, not as an argument, where other processes could see it.
$env:FORGEJO_TOKEN | docker login $hostName -u $User --password-stdin
if ($LASTEXITCODE) { throw "docker login failed" }
Run "docker push $Version" { docker push "${image}:$Version" }
Run "docker push latest" { docker push "${image}:latest" }

# Create the release, which also makes the git tag, on exactly the commit that was built.
$body = @{
  tag_name         = $tag
  target_commitish = $sha
  name             = "RUDRM $Version"
  body             = "Container: ``docker pull ${image}:$Version```n`nSHA-256 of the files below: SHA256SUMS-$Version.txt"
} | ConvertTo-Json
$release = Invoke-RestMethod "$api/releases" -Method Post -Headers $headers -ContentType "application/json" -Body $body

foreach ($f in $assets) {
  # -Form needs PowerShell 7; it throws on a failed upload. (Not curl.exe: hardened machines block it.)
  $leaf = Split-Path $f -Leaf
  Invoke-RestMethod "$api/releases/$($release.id)/assets?name=$([uri]::EscapeDataString($leaf))" -Method Post -Headers $headers -Form @{ attachment = Get-Item $f } | Out-Null
  Write-Output "uploaded $leaf"
}
Write-Output "released $($release.html_url) and ${image}:$Version"
