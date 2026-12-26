<#
.SYNOPSIS
  Creates or destroys a throwaway Debian container with Chromium and one
  person's RUDRM keys installed, for testing the Tier D viewer and console
  from Linux. You use it through noVNC in your own browser.

.DESCRIPTION
  Create builds the image (tests/vm/linux), packs the person's certificate
  and key into a .p12 with a random password (common.ps1), copies it with the
  root and Users CA into the new container, and starts it.
  On its first start the container imports them into Chromium's NSS database
  and deletes the .p12. Chromium opens https://drm.local:8443/, which the
  container resolves to this machine (Docker's host-gateway), and a policy
  picks the RUDRM certificate there without asking.

  noVNC listens on 127.0.0.1 only, with no password: anyone who can open
  ports on this machine can use the browser, and with it the person's key.

  Status shows the container, if there is one. Run it by hand; it needs Docker.

  Nothing on this machine is changed apart from Docker: the image, the
  container and its anonymous filesystem. Destroy removes the container
  (-RemoveImage also removes the image).

.EXAMPLE
  .\tests\vm\linux-browser.ps1 -User bob
  .\tests\vm\linux-browser.ps1 -CertPath .\me.crt -KeyPath .\me.key -Name rudrm-me -Port 6081
  .\tests\vm\linux-browser.ps1 -Action Destroy -User bob
#>
[CmdletBinding()]
param(
  [ValidateSet("Create", "Destroy", "Status")] [string]$Action = "Create",
  # The keys (see common.ps1): a PKI user name or email, a PEM pair, or a .p12.
  [string]$User, [string]$CertPath, [string]$KeyPath, [string]$P12Path, [string]$P12Password,
  # Container name; defaults to rudrm-browser-<user>.
  [string]$Name,
  # Port on 127.0.0.1 for noVNC.
  [int]$Port = 6080,
  [string]$Server = "https://drm.local:8443/",
  [switch]$RemoveImage,
  [switch]$NoOpen
)
# Loads the shared functions into this script.
. (Join-Path $PSScriptRoot "common.ps1")
$Image = "rudrm-linux-browser"

# Name the container after the person or the key file. Docker allows only some characters.
if (-not $Name) {
  $tag = if ($User) { $User } elseif ($CertPath) { [IO.Path]::GetFileNameWithoutExtension($CertPath) } elseif ($P12Path) { [IO.Path]::GetFileNameWithoutExtension($P12Path) } else { "" }
  if (-not $tag) { throw "Give -Name, or the keys (-User, -CertPath, -P12Path) so the name can be derived." }
  $Name = "rudrm-browser-" + ($tag.ToLower() -replace '[^a-z0-9_.-]', '-')
}

<#
.SYNOPSIS
  True when a container of this name exists, running or not.
.NOTES
  Called by: this script, before Create and Destroy.
#>
function Test-Container { (& docker ps -a --filter "name=^/$Name$" --format "{{.Names}}") -eq $Name }

switch ($Action) {
  "Status" {
    & docker ps -a --filter "name=^/$Name$" --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
    return
  }
  "Destroy" {
    if (Test-Container) { & docker rm -f $Name | Out-Null; Write-Host "Removed container $Name." }
    else { Write-Host "No container named $Name." }
    if ($RemoveImage) { & docker image rm $Image 2>$null | Out-Null; Write-Host "Removed image $Image." }
    return
  }
}

# Create
if (Test-Container) { throw "Container $Name already exists. Destroy it first, or pick another -Name." }
$keys = Resolve-UserKeys -User $User -CertPath $CertPath -KeyPath $KeyPath -P12Path $P12Path -P12Password $P12Password
try {
  Write-Host "Building image $Image (first time takes a few minutes)..."
  & docker build -q -t $Image (Join-Path $PSScriptRoot "linux") | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "docker build failed." }
  # Made but not started yet, so that the keys can be copied in first. host-gateway is Docker's name
  # for this machine's address. Chromium needs more shared memory than Docker's default 64 MB.
  & docker create --name $Name --hostname rudrm-linux `
    --add-host "drm.local:host-gateway" --shm-size 1g `
    -p "127.0.0.1:${Port}:6080" -e "START_URL=$Server" $Image | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "docker create failed." }
  foreach ($f in "user.p12", "p12pass.txt", "root.crt", "intermediate.crt") {
    & docker cp (Join-Path $keys.Dir $f) "${Name}:/keys/$f" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "docker cp $f failed." }
  }
  & docker start $Name | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "docker start failed." }
} catch {
  # Don't leave a half-made container behind.
  & docker rm -f $Name 2>$null | Out-Null
  throw
} finally {
  Remove-Item -Recurse -Force $keys.Dir -ErrorAction SilentlyContinue
}

# Wait for the import to finish (the entrypoint prints the NSS listing).
$deadline = (Get-Date).AddSeconds(30)
do { Start-Sleep -Milliseconds 500; $log = (& docker logs $Name 2>&1) -join "`n" } until ($log -match "keys imported" -or (Get-Date) -gt $deadline)
if ($log -notmatch "keys imported") { throw "The container didn't report importing the keys. docker logs ${Name}:`n$log" }

$url = "http://127.0.0.1:$Port/vnc.html?autoconnect=1&resize=remote"
Write-Host ""
Write-Host "Ready: $Name"
Write-Host "  keys     $($keys.Subject) (expires $($keys.Expires))"
Write-Host "  browser  $url"
Write-Host "  opens    $Server (drm.local -> this machine)"
Write-Host "  remove   .\tests\vm\linux-browser.ps1 -Action Destroy -Name $Name"
if (-not $NoOpen) { Start-Process $url }
