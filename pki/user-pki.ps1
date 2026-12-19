<#
.SYNOPSIS
  Runs pki/user-pki.sh in the alpine/openssl container (needs Docker).
.EXAMPLE
  .\pki\user-pki.ps1 add dave@rudrm.test
  .\pki\user-pki.ps1 add dave@rudrm.test -Days 365
  .\pki\user-pki.ps1 remove dave@rudrm.test
  .\pki\user-pki.ps1 list
.NOTES
  See site/configure/people.md. Set $env:P12_PASSWORD first to choose the .p12 password.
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
foreach ($v in 'PKI_OUT_DIR', 'PKI_ORG') { if ((Get-Item "env:$v" -ErrorAction SilentlyContinue).Value) { $envArgs += @('-e', $v) } }
docker run --rm -v "${PSScriptRoot}:/pki" @envArgs --entrypoint sh alpine/openssl:latest /pki/user-pki.sh @args2
exit $LASTEXITCODE
