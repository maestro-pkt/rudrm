<#
.SYNOPSIS
  Tests the Office add-ins, then builds and checks an MSI with a version higher than the last one.
.DESCRIPTION
  Called by: the build-msi skill. The build itself is deploy/msi/build-msi.ps1.
.PARAMETER Version
  Default: the highest version in deploy/msi/out, plus one in the last place.
.PARAMETER SkipWord
  Leaves out the layout check in real Word, which needs Word closed.
#>
param(
  [string]$Version,
  [string]$Server = "https://drm.example.com",
  [string]$CaBundle,
  [switch]$SkipWord
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$out = Join-Path $repo "deploy\msi\out"
if (-not $CaBundle) { $CaBundle = Join-Path $repo "pki\out\web\ca-bundle.pem" }

$last = Get-ChildItem $out -Filter *.msi -ErrorAction SilentlyContinue |
  ForEach-Object { if ($_.BaseName -match '-(\d+\.\d+\.\d+)$') { [version]$Matches[1] } } | Sort-Object | Select-Object -Last 1
if (-not $Version) {
  if (-not $last) { throw "no earlier MSI in $out, so give -Version" }
  $Version = "$($last.Major).$($last.Minor).$($last.Build + 1)"
}
# Windows installs an upgrade only over a lower version.
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "-Version must look like 1.2.3" }
if ($last -and [version]$Version -le $last) { throw "$Version is not higher than $last, the last one built" }
if (-not $SkipWord -and (Get-Process WINWORD -ErrorAction SilentlyContinue)) { throw "Word is open: close it, or use -SkipWord" }

"== C# tests"
dotnet test (Join-Path $repo "office-addin\Rudrm.Office.Tests") --nologo -v:q
if ($LASTEXITCODE) { throw "C# tests failed" }

if ($SkipWord) { "== NOT RUN: layout check in Word" }
else {
  "== layout check in Word"
  $live = Join-Path $repo "office-addin\Rudrm.Word.Live"
  & "C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Current\Bin\MSBuild.exe" "$live\Rudrm.Word.Live.csproj" -v:q -nologo
  if ($LASTEXITCODE) { throw "Rudrm.Word.Live didn't build" }
  & "$live\bin\Debug\net48\Rudrm.Word.Live.exe" --layout (Join-Path ([IO.Path]::GetTempPath()) "rudrm-word-layout")
  if ($LASTEXITCODE) { throw "the layout check in Word failed" }
}

"== MSI $Version"
$started = Get-Date
& (Join-Path $repo "deploy\msi\build-msi.ps1") -Version $Version -Server $Server -CaBundle $CaBundle
$msi = Get-ChildItem $out -Filter "*-$Version.msi" | Where-Object LastWriteTime -ge $started
if (-not $msi) { throw "no new MSI in $out" }
& (Join-Path $repo "deploy\msi\check-msi.ps1") -Msi $msi.FullName
if ($LASTEXITCODE) { throw "check-msi.ps1 failed" }
"BUILT $($msi.FullName)"
