<#
.SYNOPSIS
  Builds the Chrome/Edge Web Store package for the RUDRM browser extension.

.DESCRIPTION
  Copies the four store files (background.js, content-bridge.js,
  managed_schema.json, manifest.json) from this directory into out\stage,
  strips the development `key` from the staged manifest.json (the stores
  assign the extension ID), refuses to package if anything test-only —
  a test-server* file, or an externally_connectable entry — survived, and
  writes out\rudrm-extension-<version>.zip.

  Prerequisites: none beyond PowerShell (this script writes only inside
  out\). It reads manifest.json's version for the zip name.

  Side effects: creates/empties out\stage, deletes the previous
  rudrm-extension-<version>.zip. No registry, service, network or system
  changes; nothing outside this directory is touched.

  Rollback: delete out\stage and the zip; the source files are untouched.

.PARAMETER None
  This script takes no parameters.

.EXAMPLE
  .\extension\build-package.ps1
  # writes extension\out\rudrm-extension-<version>.zip

.NOTES
  The dev `key` is dropped so the store-assigned ID is stable once
  published; a dev build with the key keeps a fixed ID for testing
  (extension/manifest.json, extension/README.md).
#>
# Builds the store package: out\rudrm-extension-<version>.zip, without the
# development `key` (the stores assign the ID) and without anything test-only.
# It refuses to package a tree that carries a test server.
$ErrorActionPreference = "Stop"
$src = $PSScriptRoot
$manifest = Get-Content -Raw (Join-Path $src "manifest.json") | ConvertFrom-Json
$out = Join-Path $src "out"
$stage = Join-Path $out "stage"
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $stage | Out-Null

$files = "background.js", "content-bridge.js", "managed_schema.json", "manifest.json"
foreach ($f in $files) { Copy-Item (Join-Path $src $f) $stage }

# test-server.js (the dev-only server override) is simply not copied; a stray
# copy of it anywhere in the stage, or a manifest that mentions one, fails the build.
if (Get-ChildItem $stage -Recurse -Filter "test-server*") { throw "test-server file in the package" }
$m = Get-Content -Raw (Join-Path $stage "manifest.json") | ConvertFrom-Json
$m.PSObject.Properties.Remove("key")
if ($m.PSObject.Properties.Name -contains "externally_connectable") { throw "externally_connectable must not be in the package" }
[IO.File]::WriteAllText((Join-Path $stage "manifest.json"), ($m | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding $false))

$zip = Join-Path $out "rudrm-extension-$($manifest.version).zip"
Remove-Item $zip -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip
Write-Host "wrote $zip"
