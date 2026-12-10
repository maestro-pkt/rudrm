# Builds deploy/msi/out/pq-drm-<version>.msi from Release builds of the agent and
# both add-ins. Builds them first unless -NoBuild. Needs: cargo, Visual Studio
# 2026 MSBuild (Office workload), and WiX 7 (`dotnet tool install --global wix`).
# WiX 7 asks you to accept its EULA once (`wix eula accept wix7`), which this
# script deliberately doesn't do for you.
param(
  [string]$Version = "0.9.0",
  [switch]$NoBuild
)
$ErrorActionPreference = "Stop"
$repo = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$msbuild = "C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Current\Bin\MSBuild.exe"
$wix = Join-Path $env:USERPROFILE ".dotnet\tools\wix.exe"

if (-not $NoBuild) {
  Push-Location (Join-Path $repo "agent"); cargo build --release; if ($LASTEXITCODE) { throw "cargo failed" }; Pop-Location
  foreach ($p in "PqDrm.Word\PqDrm.Word.csproj", "PqDrm.PowerPoint\PqDrm.PowerPoint.csproj") {
    & $msbuild (Join-Path $repo "office-addin\$p") -restore -p:Configuration=Release -v:minimal -nologo
    if ($LASTEXITCODE) { throw "MSBuild failed: $p" }
  }
}

$out = Join-Path $PSScriptRoot "out"
New-Item -ItemType Directory -Force $out | Out-Null
$msi = Join-Path $out "pq-drm-$Version.msi"
& $wix build (Join-Path $PSScriptRoot "PqDrm.wxs") -arch x64 -o $msi `
  -d "Version=$Version" `
  -d "AgentDir=$repo\agent\target\release" `
  -d "ExtensionDir=$repo\extension" `
  -d "WordDir=$repo\office-addin\PqDrm.Word\bin\Release" `
  -d "PowerPointDir=$repo\office-addin\PqDrm.PowerPoint\bin\Release"
if ($LASTEXITCODE) { throw "wix build failed" }
Write-Output "built $msi"
