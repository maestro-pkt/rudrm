<#
.SYNOPSIS
  Builds deploy/msi/out/rudrm-<version>.msi from Release builds of the agent
  and both Office add-ins.
.DESCRIPTION
  Builds the Rust agent and the Word/PowerPoint VSTO add-ins first (unless
  -NoBuild), generates the native-messaging host manifest for exactly the
  extension IDs this build trusts, then runs WiX. Feature selection at
  install time (ADDLOCAL=TierD,Office,TierE in the MSI) decides what a given
  machine gets; this script always packages everything.
.PARAMETER Version
  MSI version and file name suffix. Default 0.9.0.
.PARAMETER ChromeExtensionId
.PARAMETER EdgeExtensionId
  Our Chrome Web Store / Edge Add-ons listing IDs (32 letters a-p); empty
  until a listing exists, meaning that browser gets no force-install entry.
.PARAMETER IncludeDevExtensionId
  Also trust the unpacked-development extension ID. Test machines only: a
  customer build trusting it would let any unpacked copy call the agent.
.PARAMETER NoBuild
  Package the binaries already under agent\target\release and the add-ins'
  bin\Release, skipping cargo/MSBuild. The packaging equivalent of a stale
  build: only for re-running WiX after a packaging-only change.
.EXAMPLE
  .\deploy\msi\build-msi.ps1 -Version 1.0.1 -ChromeExtensionId <id> -EdgeExtensionId <id>
.NOTES
  Needs cargo, Visual Studio 2026 MSBuild (Office workload) and WiX 7; the
  WiX EULA is accepted once by hand (wix eula accept wix7), not by this script.
#>
# Builds deploy/msi/out/rudrm-<version>.msi from Release builds of the agent and
# both add-ins. Builds them first unless -NoBuild. Needs: cargo, Visual Studio
# 2026 MSBuild (Office workload), and WiX 7 (`dotnet tool install --global wix`).
# WiX 7 asks you to accept its EULA once (`wix eula accept wix7`), which this
# script deliberately doesn't do for you.
param(
  [string]$Version = "0.9.0",
  # The IDs of OUR Chrome Web Store and Edge Add-ons listings (site/install/extension-publishing.md).
  # Empty until a listing exists: the MSI then force-installs nothing for that browser, and
  # Tier E opens through rudrm:// links.
  [string]$ChromeExtensionId = "",
  [string]$EdgeExtensionId = "",
  # The development extension ID (its public key is in the repo) is NOT allowed to call the agent in a build
  # for customers; add it only for a test machine that loads the unpacked extension.
  [switch]$IncludeDevExtensionId,
  [switch]$NoBuild
)
$ErrorActionPreference = "Stop"
$repo = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$msbuild = "C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Current\Bin\MSBuild.exe"
$wix = Join-Path $env:USERPROFILE ".dotnet\tools\wix.exe"

if (-not $NoBuild) {
  Push-Location (Join-Path $repo "agent"); cargo build --release; if ($LASTEXITCODE) { throw "cargo failed" }; Pop-Location
  foreach ($p in "Rudrm.Word\Rudrm.Word.csproj", "Rudrm.PowerPoint\Rudrm.PowerPoint.csproj") {
    & $msbuild (Join-Path $repo "office-addin\$p") -restore -p:Configuration=Release -v:minimal -nologo
    if ($LASTEXITCODE) { throw "MSBuild failed: $p" }
  }
}

# IDs are validated before any build output is packaged: an extension ID is
# exactly 32 letters a-p (Chrome's encoding), and a typo must fail here, not
# as a browser policy that silently installs nothing.
foreach ($id in $ChromeExtensionId, $EdgeExtensionId) {
  if ($id -and $id -notmatch '^[a-p]{32}$') { throw "not an extension ID (32 letters a-p): $id" }
}
$out = Join-Path $PSScriptRoot "out"
New-Item -ItemType Directory -Force $out | Out-Null

# The native-messaging host manifest: the development ID (unpacked testing) and our store IDs.
$devId = ((Get-Content -Raw (Join-Path $repo "extension\com.rudrm.agent.json") | ConvertFrom-Json).allowed_origins[0] -replace '^chrome-extension://([a-p]{32})/$', '$1')
$ids = @(if ($IncludeDevExtensionId) { $devId }) + @($ChromeExtensionId, $EdgeExtensionId | Where-Object { $_ }) | Select-Object -Unique
$origins = ($ids | ForEach-Object { '    "chrome-extension://' + $_ + '/"' }) -join ",`n"
$hostManifest = Join-Path $out "com.rudrm.agent.json"
$template = Get-Content -Raw (Join-Path $PSScriptRoot "com.rudrm.agent.json.template")
[IO.File]::WriteAllText($hostManifest, $template.Replace("@ORIGINS@", $origins), (New-Object Text.UTF8Encoding $false))
$msi = Join-Path $out "rudrm-$Version.msi"
# No managed custom action to build: CABUNDLE is validated by rudrm-setup.ps1 (deferred PowerShell).
& $wix build (Join-Path $PSScriptRoot "Rudrm.wxs") (Join-Path $PSScriptRoot "Dialogs.wxs") -ext WixToolset.UI.wixext -arch x64 -o $msi `
  -d "Version=$Version" `
  -d "AgentDir=$repo\agent\target\release" `
  -d "ChromeExtensionId=$ChromeExtensionId" `
  -d "EdgeExtensionId=$EdgeExtensionId" `
  -d "HostManifest=$hostManifest" `
  -d "ExtensionDir=$(if ($IncludeDevExtensionId) { Join-Path $repo 'extension' })" `
  -d "SetupScript=$PSScriptRoot\rudrm-setup.ps1" `
  -d "WordDir=$repo\office-addin\Rudrm.Word\bin\Release" `
  -d "PowerPointDir=$repo\office-addin\Rudrm.PowerPoint\bin\Release"
if ($LASTEXITCODE) { throw "wix build failed" }
Write-Output "built $msi"
