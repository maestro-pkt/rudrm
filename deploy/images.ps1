<#
.SYNOPSIS
  The registry names of the container images this checkout builds, and pushing and pulling them.
.DESCRIPTION
  Dot-source it (setup.ps1). An image is <host>/<owner>/<repo>/<name>:src-<hash>, where the hash is git's
  own for the folder the image is built from, so a name always means the same source. setup.ps1 pushes
  with "-dev" on the end; CI pushes without it, after the tests pass (deploy/ci/push-images.sh, which
  has the same folders and naming: change both together).
#>

# Build folder in the repository -> image name and Dockerfile.
$RudrmImages = [ordered]@{
  'server'             = @{ Name = 'server'; Dockerfile = 'Dockerfile' }
  'deploy/logging'     = @{ Name = 'audit-shipper'; Dockerfile = 'shipper.Dockerfile' }
  'deploy/openbao/hsm' = @{ Name = 'openbao-hsm'; Dockerfile = 'Dockerfile' }
}

# The registry that goes with the origin remote, such as git.example.com/owner/repo; '' if there is none.
function Get-RudrmRegistry([string]$Repo) {
  $url = "$(git -C $Repo remote get-url origin 2>$null)"
  if ($url -notmatch '^(?:https://(?:[^/@]+@)?|ssh://(?:[^/@]+@)?|[\w.-]+@)([^/:]+)(?::\d+/|[:/])(.+?)(?:\.git)?/?$') { return '' }
  if ($Matches[1] -eq 'github.com') { return '' }   # its registry is ghcr.io, which RUDRM doesn't use
  return "$($Matches[1])/$($Matches[2])".ToLowerInvariant()
}

# True when the image folders are exactly as committed, so that their hashes describe them.
function Test-RudrmSourceClean([string]$Repo) {
  return -not (git -C $Repo status --porcelain -- @($RudrmImages.Keys))
}

function Get-RudrmImageRef([string]$Repo, [string]$Registry, [string]$Folder, [string]$Suffix) {
  $hash = "$(git -C $Repo rev-parse "HEAD:$Folder")"
  if ($LASTEXITCODE -ne 0) { throw "git has no folder $Folder in this commit." }
  return "$Registry/$($RudrmImages[$Folder].Name):src-$($hash.Substring(0, 12))$Suffix"
}

# The images Compose would build here (run in deploy/): folder in the repository and local name.
function Get-RudrmComposeImages([string]$Repo) {
  $config = (docker compose --profile '*' config --format json) -join "`n" | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0) { throw 'docker compose config failed.' }
  foreach ($service in $config.services.PSObject.Properties) {
    if (-not $service.Value.build) { continue }
    $folder = $service.Value.build.context.Replace('\', '/')
    $folder = @($RudrmImages.Keys | Where-Object { $folder.EndsWith("/$_") })[0]
    if (-not $folder) { continue }
    $local = if ($service.Value.image) { $service.Value.image } else { "$($config.name)-$($service.Name)" }
    @{ Folder = $folder; Local = $local }
  }
}

# Pulls every image Compose needs and gives it the local name. $false if one isn't in the registry.
function Get-RudrmImages([string]$Repo, [string]$Registry, [string]$Suffix) {
  $wanted = @(Get-RudrmComposeImages $Repo)
  foreach ($folder in @($wanted | ForEach-Object { $_.Folder } | Select-Object -Unique)) {
    $ref = Get-RudrmImageRef $Repo $Registry $folder $Suffix
    docker pull $ref | Out-Host
    if ($LASTEXITCODE -ne 0) { return $false }
    foreach ($image in @($wanted | Where-Object { $_.Folder -eq $folder })) {
      docker tag $ref $image.Local
      if ($LASTEXITCODE -ne 0) { throw "docker tag $ref failed." }
    }
  }
  return $true
}

# Builds the images Compose uses here from the committed files only, and pushes them as -dev. Building
# from an export keeps local files out of what is published, such as an unencrypted server/.env.
function Publish-RudrmImages([string]$Repo, [string]$Registry) {
  foreach ($folder in @(Get-RudrmComposeImages $Repo | ForEach-Object { $_.Folder } | Select-Object -Unique)) {
    $ref = Get-RudrmImageRef $Repo $Registry $folder '-dev'
    $export = Join-Path ([IO.Path]::GetTempPath()) "rudrm-image-$([guid]::NewGuid().ToString('N'))"
    New-Item -ItemType Directory -Path $export | Out-Null
    try {
      # No line-ending conversion: these files run in Linux containers.
      git -C $Repo -c core.autocrlf=false archive -o (Join-Path $export 'source.tar') "HEAD:$folder"
      if ($LASTEXITCODE -ne 0) { throw "git archive of $folder failed." }
      $context = (New-Item -ItemType Directory -Path (Join-Path $export 'context')).FullName
      # Relative names: a GNU tar on PATH (Git's) would take "C:" for another computer.
      Push-Location $export
      try { tar -xf source.tar -C context } finally { Pop-Location }
      if ($LASTEXITCODE -ne 0) { throw "unpacking $folder failed." }
      docker build -t $ref -f (Join-Path $context $RudrmImages[$folder].Dockerfile) $context | Out-Host
      if ($LASTEXITCODE -ne 0) { throw "building $ref failed." }
      docker push $ref | Out-Host
      if ($LASTEXITCODE -ne 0) { throw "pushing $ref failed. Sign in first: docker login $($Registry.Split('/')[0])" }
    } finally { Remove-Item -LiteralPath $export -Recurse -Force }
  }
}
