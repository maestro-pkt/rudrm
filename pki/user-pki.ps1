<#
.SYNOPSIS
  Runs pki/user-pki.sh in the alpine/openssl container (needs Docker).
.EXAMPLE
  .\pki\user-pki.ps1 add dave@pq-drm.test
  .\pki\user-pki.ps1 add dave@pq-drm.test -Days 365
  .\pki\user-pki.ps1 remove dave@pq-drm.test
  .\pki\user-pki.ps1 list
.NOTES
  See docs/user-management.md. Set $env:P12_PASSWORD first to choose the .p12 password.
#>
param(
  [Parameter(Mandatory, Position = 0)][ValidateSet('add', 'remove', 'list')][string]$Command,
  [Parameter(Position = 1)][string]$Email,
  [int]$Days
)
$ErrorActionPreference = 'Stop'
$args2 = @($Command)
if ($Email) { $args2 += $Email }
if ($Days) { $args2 += @('--days', "$Days") }
$envArgs = @('-e', 'HOME=/tmp')
if ($env:P12_PASSWORD) { $envArgs += @('-e', 'P12_PASSWORD') }
docker run --rm -v "${PSScriptRoot}:/pki" @envArgs --entrypoint sh alpine/openssl:latest /pki/user-pki.sh @args2
exit $LASTEXITCODE
