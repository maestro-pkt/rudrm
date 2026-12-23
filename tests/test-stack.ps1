<#
.SYNOPSIS
  Brings up (or tears down) the self-configuring test stack: a dedicated `rudrm-test`
  Compose project (own data directory in deploy/data-test, own PKI in pki/out-test, loopback
  ports 18443/14443) so `cd tests && npm test` never needs the dev `drm` stack running.
  tests/api/global-setup.ts and tests/e2e/global-setup.ts do this automatically via
  tests/lib/test-stack.mjs; this script is the manual equivalent (and the first-run
  warm-up), sharing one implementation.

.EXAMPLE
  .\tests\test-stack.ps1            # build PKI if needed, up --wait, migrate, seed
  .\tests\test-stack.ps1 -Down      # compose down (data kept)
  .\tests\test-stack.ps1 -Down -Volumes   # also delete the test data directory

.NOTES
  Env knobs (same as in tests/lib/drm.mjs): PKI_USER_DOMAIN (default rudrm.test),
  TEST_APP_PORT (18443), TEST_PROXY_PORT (14443). The test PKI lives in pki/out-test;
  `up` reuses it. To rebuild it from scratch: remove pki/out-test and run again
  (make-pki.sh wipes the output directory either way).
#>
param(
  [switch]$Down,
  [switch]$Volumes
)

$ErrorActionPreference = "Stop"

if ($Down) {
  node (Join-Path $PSScriptRoot "lib/test-stack.mjs") --down
  if ($Volumes) {
    # The whole test data directory is test-only state; removing it is the old
    # `docker volume rm rudrm-test_*` (TEST_DATA_DIR overrides the location, as in test-stack.mjs).
    $dataDir = if ($env:TEST_DATA_DIR) { $env:TEST_DATA_DIR } else { Join-Path $PSScriptRoot '..\deploy\data-test' }
    $dataDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($dataDir)
    if (Test-Path -LiteralPath $dataDir) { Remove-Item -LiteralPath $dataDir -Recurse -Force }
    Write-Host "test data directory removed ($dataDir)"
  }
  exit
}

node (Join-Path $PSScriptRoot "lib/test-stack.mjs")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host ""
Write-Host "test stack up:  app    https://localhost:18443  (direct, debug-free)"
Write-Host "                front  https://localhost:14443  (passthrough proxy)"
Write-Host "run tests:      cd tests; npm test"
Write-Host "stop:           .\tests\test-stack.ps1 -Down"
