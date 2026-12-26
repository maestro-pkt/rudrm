<#
.SYNOPSIS
  Builds the Chrome/Edge Web Store package for the RUDRM browser extension.

.DESCRIPTION
  Copies the four store files (background.js, content-bridge.js,
  managed_schema.json, manifest.json) from this directory into out\stage,
  strips the development `key` from the staged manifest.json (the stores
  assign the extension ID), refuses to package if anything test-only -
  a test-server* file, or an externally_connectable entry - survived, and
  writes out\rudrm-extension-<version>.zip.

  Run by deploy/release.ps1 (which attaches the zip to a release), or by hand.
  It takes no parameters. It stops with an error, and writes no zip, if a
  check fails.

  Prerequisites: none beyond PowerShell (this script writes only inside
  out\). It reads manifest.json's version for the zip name.

  Side effects: creates/empties out\stage, deletes the previous
  rudrm-extension-<version>.zip. No registry, service, network or system
  changes; nothing outside this directory is touched.

  Rollback: delete out\stage and the zip; the source files are untouched.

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

# Turn every error into a stop. By default PowerShell prints many errors and
# carries on, which could leave a half-made package behind.
$ErrorActionPreference = "Stop"
# $PSScriptRoot is the folder this script is in, so it works from any directory.
$src = $PSScriptRoot
$manifest = Get-Content -Raw (Join-Path $src "manifest.json") | ConvertFrom-Json
$out = Join-Path $src "out"
$stage = Join-Path $out "stage"
# Start with an empty staging folder. "SilentlyContinue" ignores the error when
# there is none yet; "Out-Null" hides the folder object New-Item prints.
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $stage | Out-Null

# An explicit list, not a wildcard: a new file in this folder is never shipped by accident.
$files = "background.js", "content-bridge.js", "managed_schema.json", "manifest.json"
foreach ($f in $files) { Copy-Item (Join-Path $src $f) $stage }

# test-server.json (the dev-only server override) is simply not copied; a stray
# copy of it anywhere in the stage, or an externally_connectable entry in the manifest, fails the build.
if (Get-ChildItem $stage -Recurse -Filter "test-server*") { throw "test-server file in the package" }
# Edit the staged copy of the manifest, never the original. ConvertFrom-Json
# gives an object; PSObject.Properties lists its fields, so one can be removed.
$m = Get-Content -Raw (Join-Path $stage "manifest.json") | ConvertFrom-Json
$m.PSObject.Properties.Remove("key")
# externally_connectable would let web pages message the extension directly,
# past the content script and its origin check.
if ($m.PSObject.Properties.Name -contains "externally_connectable") { throw "externally_connectable must not be in the package" }
# -Depth 10: ConvertTo-Json cuts nested objects off after 2 levels by default.
# WriteAllText with "UTF8Encoding $false" writes UTF-8 without a byte order
# mark (invisible first bytes that some JSON readers reject), which Windows
# PowerShell's Set-Content would add.
[IO.File]::WriteAllText((Join-Path $stage "manifest.json"), ($m | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding $false))

# The version comes from the original manifest, so the name matches what the stores show.
$zip = Join-Path $out "rudrm-extension-$($manifest.version).zip"
Remove-Item $zip -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip
Write-Host "wrote $zip"
