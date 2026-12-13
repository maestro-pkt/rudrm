<#
.SYNOPSIS
  Runs pki/device-pki.sh in the alpine/openssl container (needs Docker).
.EXAMPLE
  .\pki\device-pki.ps1 issue pc-042.example.com out\pc-042.spki.der
.NOTES
  The key file must be inside pki\ (the container sees only that folder).
  See docs/user-management.md.
#>
param(
  [Parameter(Mandatory, Position = 0)][ValidateSet('issue')][string]$Command,
  [Parameter(Mandatory, Position = 1)][string]$Name,
  [Parameter(Mandatory, Position = 2)][string]$SpkiFile,
  [int]$Days
)
$ErrorActionPreference = 'Stop'
$args2 = @($Command, $Name, ($SpkiFile -replace '\\', '/'))
if ($Days) { $args2 += @('--days', "$Days") }
docker run --rm -v "${PSScriptRoot}:/pki" -e HOME=/tmp --entrypoint sh alpine/openssl:latest /pki/device-pki.sh @args2
exit $LASTEXITCODE
