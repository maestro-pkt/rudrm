<#
.SYNOPSIS
  Runs pki/user-pki.sh in the alpine/openssl container (needs Docker).
.PARAMETER Command
  add (issue), remove (revoke + reissue CRL) or list, forwarded to user-pki.sh.
.PARAMETER Email
  The person's email; becomes the certificate CN and the file names. Required
  for add/remove, ignored for list.
.PARAMETER Days
  Optional (add only): certificate lifetime, forwarded as --days. Omit for the
  script's 825-day default.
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
# Forward only the variables user-pki.sh reads, and P12_PASSWORD by NAME
# (docker resolves it from our environment) so the secret never appears in
# this process's command line. HOME=/tmp gives openssl a writable home in
# the otherwise root-owned container filesystem.
$envArgs = @('-e', 'HOME=/tmp')
if ($env:P12_PASSWORD) { $envArgs += @('-e', 'P12_PASSWORD') }
foreach ($v in 'PKI_OUT_DIR', 'PKI_ORG') { if ((Get-Item "env:$v" -ErrorAction SilentlyContinue).Value) { $envArgs += @('-e', $v) } }
docker run --rm -v "${PSScriptRoot}:/pki" @envArgs --entrypoint sh alpine/openssl:latest /pki/user-pki.sh @args2
exit $LASTEXITCODE
