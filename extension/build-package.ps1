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
foreach ($d in Get-ChildItem $src -Directory | Where-Object { $_.Name -in "offscreen", "icons" }) {
  Copy-Item $d.FullName $stage -Recurse
}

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
