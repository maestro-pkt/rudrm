<#
.SYNOPSIS
  Puts this checkout back to how it was before setup.ps1, so that setup starts from nothing.
.DESCRIPTION
  Lists what it will remove, then waits for you to type "reset". It removes this instance's
  containers, deploy/.env, what is in deploy/tls, the data and key folders, pki/out*, server/.kms
  and the server/.env that setup made. The database, the uploaded content and every key go with them and
  can't be recovered.

  It keeps your source edits and commits, Docker images, certificates you imported into Windows or a
  browser, server/.env.keys, the test stack (with its pki/out-test), files in git, and any data or
  key folder that is outside this checkout or holds files from git (it names them).

  Runs on Windows (PowerShell 5.1 or 7) and Linux or WSL (pwsh).
.EXAMPLE
  pwsh ./reset.ps1
#>
$ErrorActionPreference = 'Stop'

<#
.SYNOPSIS
  Stops the script if the last program failed.
.NOTES
  Called by: the main script.
#>
function Assert-Native([string]$What) { if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)." } }

$repo = $PSScriptRoot
$deploy = Join-Path $repo 'deploy'
$envFile = Join-Path $deploy '.env'

$current = @{}
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in [IO.File]::ReadAllLines($envFile)) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $current[$Matches[1]] = $Matches[2].Trim().Trim('"', "'") }
  }
}
$project = if ($env:COMPOSE_PROJECT_NAME) { $env:COMPOSE_PROJECT_NAME } elseif ($current['COMPOSE_PROJECT_NAME']) { $current['COMPOSE_PROJECT_NAME'] } else { 'drm' }

# Everything to delete, and the folders that are left for you.
$remove = @()
$left = @()
foreach ($setting in @(@('DRM_DATA_DIR', './data'), @('RUDRM_KEYS_DIR', './keys'))) {
  $name, $path = $setting
  $fromShell = [Environment]::GetEnvironmentVariable($name)
  if ($fromShell) { $path = $fromShell } elseif ($current[$name]) { $path = $current[$name] }
  if (-not [IO.Path]::IsPathRooted($path)) { $path = Join-Path $deploy $path }
  $path = [IO.Path]::GetFullPath($path).TrimEnd('\', '/')
  if (-not (Test-Path -LiteralPath $path)) { continue }
  # A setting such as "." or "../server" must never take source files with it.
  $inside = $path.StartsWith($repo + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
  if ($inside -and -not (git -C $repo ls-files -- $path)) { $remove += $path } else { $left += $path }
}
# pki/out-test belongs to the test stack.
$remove += @(Get-ChildItem -LiteralPath (Join-Path $repo 'pki') -Directory -Filter 'out*' | Where-Object Name -ne 'out-test' | ForEach-Object FullName)
# deploy/tls also holds the certificate script every stack mounts, so only what git doesn't have goes.
$tls = Join-Path $deploy 'tls'
if (Test-Path -LiteralPath $tls) {
  $remove += @(Get-ChildItem -LiteralPath $tls -Force | Where-Object { -not (git -C $repo ls-files -- $_.FullName) } | ForEach-Object FullName)
}
$remove += @((Join-Path $repo 'server/.kms'), $envFile) | Where-Object { Test-Path -LiteralPath $_ }

# setup.ps1 marks the server/.env it makes with skip-worktree ("S"); without the mark it is yours.
$restoreEnv = "$(git -C $repo ls-files -v -- server/.env)".StartsWith('S ')

Write-Host "This removes the containers of the Compose projects '$project' and 'rudrm-pki-tools', and:" -ForegroundColor Yellow
$remove | ForEach-Object { Write-Host "   $_" }
if ($restoreEnv) { Write-Host "   your settings in server/.env (the committed file comes back)" }
if ($left) { Write-Host 'Left for you to deal with (outside this checkout, or holding files from git):'; $left | ForEach-Object { Write-Host "   $_" } }
Write-Host 'The database, the uploaded content and all keys are lost for good.' -ForegroundColor Yellow
if ((Read-Host 'Type reset to go ahead') -cne 'reset') { Write-Host 'Nothing was changed.'; exit 1 }

# By project name, so that no compose file or deploy/.env is needed, and every profile is included.
foreach ($p in $project, 'rudrm-pki-tools') {
  docker compose -p $p down --remove-orphans
  Assert-Native "Removing the containers of $p (is Docker running?)"
}
foreach ($path in $remove) {
  # Through a container: the containers wrote some of these files as root.
  # On Docker Desktop, rm can list files that are already gone and fail with "No such file or
  # directory", leaving empty folders. So judge by what is left, and try again in a new container.
  foreach ($try in 1..3) {
    $said = docker run --rm -v "$(Split-Path -Parent $path):/d" alpine sh -c 'rm -rf -- "$1" 2>&1' sh "/d/$(Split-Path -Leaf $path)"
    if (-not (Test-Path -LiteralPath $path)) { break }
  }
  if (Test-Path -LiteralPath $path) {
    $said | Select-Object -Last 10 | Write-Host
    throw "Removing $path failed (is Docker running?)."
  }
}
if ($restoreEnv) {
  git -C $repo update-index --no-skip-worktree server/.env
  Assert-Native 'git update-index'
  git -C $repo checkout -- server/.env
  Assert-Native 'git checkout server/.env'
}
Write-Host 'Done. Run setup.ps1 to start again.' -ForegroundColor Green
