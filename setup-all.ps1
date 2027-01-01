<#
.SYNOPSIS
  Asks for every setting setup.ps1 assumes or defaults, then runs setup.ps1 with the answers.
.DESCRIPTION
  setup.ps1 asks its own questions (PKI source, address, administrators, key backend, whether the
  server is reachable from other computers, OpenSearch and monitoring, TPM attestation, the MSI)
  and derives the rest. This script asks, up front, for the choices setup.ps1 would otherwise
  assume, so the setup logic still exists only once, in setup.ps1:

    identity    Organization (the name in the post-quantum certificates), Company (the company
                this instance is for; with the organization it names the MSI file), and the
                Compose project name (default: the company slug). Passed to setup.ps1 as
                -Organization / -Company / -ComposeProjectName; setup.ps1 applies them where
                they belong and keeps an existing PKI's organization when there is one.
    environment COMPOSE_PROJECT_NAME's companions DRM_DATA_DIR and RUDRM_KEYS_DIR, set in this
                shell, which setup.ps1 honors from the environment.
    -EnvSettings DEVICE_ENROLL_CA_DIR, DEVICE_EK_CA_DIR, DEVICE_REVERIFY_DAYS,
                OPENSEARCH_DASHBOARDS_HOST_PORT, GRAFANA_HOST_PORT, and (only if you type them)
                OPENSEARCH_ADMIN_PASSWORD, VECTOR_OPENSEARCH_PASSWORD, AUDIT_SHIP_TOKEN and
                GRAFANA_ADMIN_PASSWORD. Leaving a password empty lets setup.ps1 generate one, as
                it does for the database passwords. See "Settings setup.ps1 doesn't ask about" in
                site/install/quick-start.md.

  This script writes nothing itself. Those settings go to setup.ps1 in memory (passwords as
  SecureString), which writes deploy/.env once it has restricted the file, so saying no at its
  summary leaves nothing behind.

  This script must sit beside setup.ps1 in the repository root. Run from anywhere; it finds the
  repository from its own folder. With -MsiOnly only the identity questions are asked, because
  the MSI's own choices are setup.ps1's.
.PARAMETER SkipCheckout
  Passed on to setup.ps1: don't offer a git pull.
.PARAMETER MsiOnly
  Passed on to setup.ps1: only build the Windows installer.
.EXAMPLE
  .\setup-all.ps1
.EXAMPLE
  pwsh ./setup-all.ps1
#>
param([switch]$SkipCheckout, [switch]$MsiOnly)

# Any PowerShell error stops the script and lands in the trap below, which explains and exits.
$ErrorActionPreference = 'Stop'
trap {
  Write-Host "`nStopped: $_" -ForegroundColor Red
  Write-Host 'Nothing was started. Run setup-all.ps1 again, or run setup.ps1 on its own.'
  exit 1
}

$repo = $PSScriptRoot
$setup = Join-Path $repo 'setup.ps1'
if (-not (Test-Path -LiteralPath $setup)) {
  throw "No setup.ps1 beside this script ($repo). Put setup-all.ps1 in the RUDRM repository root, beside setup.ps1."
}
$envFile = Join-Path $repo 'deploy/.env'

# --- Helpers ---------------------------------------------------------------------------------

function Write-Problem($text) { Write-Host "!! $text" -ForegroundColor Yellow }

<#
.SYNOPSIS
  Asks one question; Enter takes the default.
.PARAMETER Question
  The text to show.
.PARAMETER Default
  The answer when the person only presses Enter.
.PARAMETER Pattern
  A regular expression the answer must match. Without one, any answer that isn't empty is good.
.PARAMETER Hint
  Shown after a bad answer.
.OUTPUTS
  The answer.
#>
function Read-Answer([string]$Question, [string]$Default = '', [string]$Pattern = '', [string]$Hint = 'That is not valid.') {
  $prompt = if ($Default) { "$Question [$Default]" } else { $Question }
  for ($i = 0; $i -lt 5; $i++) {
    $answer = "$(Read-Host $prompt)".Trim()
    if (-not $answer) { $answer = $Default }
    if ($(if ($Pattern) { $answer -match $Pattern } else { $answer })) { return $answer }
    Write-Problem $Hint
  }
  throw "No valid answer to: $Question"
}

<#
.SYNOPSIS
  Asks for a secret without showing it.
.PARAMETER Question
  The text to show.
.OUTPUTS
  The answer as a SecureString, or nothing when only Enter was pressed.
#>
function Read-Secret([string]$Question) {
  # No secure prompt without a console.
  $secret = if ([Console]::IsInputRedirected) { [Net.NetworkCredential]::new('', "$(Read-Host $Question)".Trim()).SecurePassword }
    else { Read-Host $Question -AsSecureString }
  if ($secret.Length) { return $secret }
}

<#
.SYNOPSIS
  Reads the KEY=value lines of deploy/.env, without quotes around the values.
.PARAMETER Path
  The file. If it doesn't exist, the result is empty.
.OUTPUTS
  A hashtable of the values by name.
#>
function Read-EnvFile([string]$Path) {
  $values = @{}
  if (Test-Path -LiteralPath $Path) {
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
      if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { $values[$Matches[1]] = $Matches[2].Trim().Trim('"', "'") }
    }
  }
  return $values
}

<#
.SYNOPSIS
  Turns a name into the slug the Compose project name and the MSI file name use.
.PARAMETER Name
  The name to slugify.
.OUTPUTS
  The slug, or '' when nothing usable is left.
#>
function ConvertTo-NameSlug([string]$Name) {
  return (($Name.Trim().ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-'))
}

$current = Read-EnvFile $envFile

# --- Identity ----------------------------------------------------------------------------------

Write-Host 'RUDRM setup - your choices first' -ForegroundColor Cyan
Write-Host 'Press Enter to accept the value in [brackets]. Ctrl+C stops at any time.'
Write-Host 'setup.ps1 then asks its own questions (PKI source, address, administrators, key storage, the MSI).'

Write-Host "`n== Organization and company ==" -ForegroundColor Cyan
# Offered default: the organization of the post-quantum PKI already here, else the test default.
$pkiName = if ($current['PKI_DIR'] -and $current['PKI_DIR'] -match '^\.\./pki/([A-Za-z0-9._-]+)/?$') { $Matches[1] } else { 'out' }
$rootCrt = Join-Path $repo "pki/$pkiName/pq/ca/root.crt"
$orgDefault = 'RUDRM Test'
if (Test-Path -LiteralPath $rootCrt) {
  $pqRoot = New-Object Security.Cryptography.X509Certificates.X509Certificate2 $rootCrt
  if ($pqRoot.Subject -match '(?:^|,\s*)O=(?:"([^"]+)"|([^,]+))') { $orgDefault = "$($Matches[1])$($Matches[2])" }
}
$orgPattern = "^[A-Za-z0-9][A-Za-z0-9 .&'-]{0,63}$"
$organization = Read-Answer 'Organization name (shown in the post-quantum certificates; with the company it names the MSI file)' $orgDefault $orgPattern "Use up to 64 letters, digits, spaces and . & ' -"
$company = Read-Answer 'Company this instance is for (names the MSI file with the organization, and the Compose project name)' $organization $orgPattern "Use up to 64 letters, digits, spaces and . & ' -"

# --- MSI only ----------------------------------------------------------------------------------

if ($MsiOnly) {
  & $setup -MsiOnly -Organization $organization -Company $company
  exit $LASTEXITCODE
}

if (-not (Test-Path (Join-Path $repo 'deploy/docker-compose.yml'))) {
  # No checkout here yet: setup.ps1 offers to clone one, then carries on with these answers.
  Write-Host 'No RUDRM checkout here yet, so the settings below are setup.ps1''s to write after the clone.'
  $forward = @{ Organization = $organization; Company = $company }
  if ($SkipCheckout) { $forward['SkipCheckout'] = $true }
  & $setup @forward
  exit $LASTEXITCODE
}

# --- Instance ----------------------------------------------------------------------------------

Write-Host "`n== Instance (environment variables) ==" -ForegroundColor Cyan
# A shell variable beats deploy/.env in setup.ps1 too, so offer the shell's value first.
$project = if ($env:COMPOSE_PROJECT_NAME) { $env:COMPOSE_PROJECT_NAME }
  elseif ($current['COMPOSE_PROJECT_NAME']) { $current['COMPOSE_PROJECT_NAME'] }
  elseif ((ConvertTo-NameSlug $company)) { ConvertTo-NameSlug $company }
  elseif ((ConvertTo-NameSlug $organization)) { ConvertTo-NameSlug $organization }
  else { 'drm' }
$project = (Read-Answer 'Compose project name (names the containers; unique per instance on this machine)' $project '^[a-z0-9][a-z0-9_-]*$' 'Use letters, digits, - and _, starting with a letter or digit.').ToLowerInvariant()
$env:COMPOSE_PROJECT_NAME = $project
$portPattern = '^([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$'
$pathPattern = '^[^=\s][^=\r\n]*$'
$dataDefault = if ($env:DRM_DATA_DIR) { $env:DRM_DATA_DIR } elseif ($current['DRM_DATA_DIR']) { $current['DRM_DATA_DIR'] } else { './data' }
$env:DRM_DATA_DIR = (Read-Answer 'Data folder (all container state; relative paths are next to deploy/)' $dataDefault $pathPattern 'Enter a folder path (no = sign).').TrimEnd('/', '\')
$keysDefault = if ($env:RUDRM_KEYS_DIR) { $env:RUDRM_KEYS_DIR } elseif ($current['RUDRM_KEYS_DIR']) { $current['RUDRM_KEYS_DIR'] } else { './keys' }
$env:RUDRM_KEYS_DIR = (Read-Answer 'Folder for OpenBao''s keys (used only with OpenBao; keep it outside the data folder)' $keysDefault $pathPattern 'Enter a folder path (no = sign).').TrimEnd('/', '\')

Write-Host "`n== Settings setup.ps1 doesn't ask about (deploy/.env) ==" -ForegroundColor Cyan
$settings = [ordered]@{
  DEVICE_ENROLL_CA_DIR              = Read-Answer 'Folder (as the server container sees it) with your company machine-certificate CA and CRL' $(if ($current['DEVICE_ENROLL_CA_DIR']) { $current['DEVICE_ENROLL_CA_DIR'] } else { '/pki/enroll-ca' })
  DEVICE_EK_CA_DIR                  = Read-Answer 'Folder (as the server container sees it) with TPM makers'' certificates' $(if ($current['DEVICE_EK_CA_DIR']) { $current['DEVICE_EK_CA_DIR'] } else { '/pki/ek-ca' })
  DEVICE_REVERIFY_DAYS              = Read-Answer 'How often a PC admitted by machine certificate must show it again (days)' $(if ($current['DEVICE_REVERIFY_DAYS']) { $current['DEVICE_REVERIFY_DAYS'] } else { '90' }) '^\d+$' 'Enter a number of days.'
  OPENSEARCH_DASHBOARDS_HOST_PORT   = Read-Answer 'Port for OpenSearch Dashboards on this computer' $(if ($current['OPENSEARCH_DASHBOARDS_HOST_PORT']) { $current['OPENSEARCH_DASHBOARDS_HOST_PORT'] } else { '5601' }) $portPattern 'Enter a port from 1 to 65535.'
  GRAFANA_HOST_PORT                 = Read-Answer 'Port for Grafana on this computer' $(if ($current['GRAFANA_HOST_PORT']) { $current['GRAFANA_HOST_PORT'] } else { '3300' }) $portPattern 'Enter a port from 1 to 65535.'
}
foreach ($name in 'OPENSEARCH_ADMIN_PASSWORD', 'VECTOR_OPENSEARCH_PASSWORD', 'AUDIT_SHIP_TOKEN', 'GRAFANA_ADMIN_PASSWORD') {
  # setup.ps1 takes only characters that Compose leaves as they are in deploy/.env.
  while (($secret = Read-Secret "$name (Enter to let setup.ps1 generate one)") -and
    ([Net.NetworkCredential]::new('', $secret).Password -notmatch '^[A-Za-z0-9._~!@%^*+=:,?-]+$' -or
    ($name -like '*OPENSEARCH*' -and [Net.NetworkCredential]::new('', $secret).Password -cnotmatch '^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,}$'))) {
    Write-Problem 'Use letters, digits and . _ ~ ! @ % ^ * + = : , ? - only.'
    if ($name -like '*OPENSEARCH*') { Write-Problem 'OpenSearch also needs 8 or more characters with upper case, lower case, a digit and a symbol.' }
    if ([Console]::IsInputRedirected) { throw "No usable $name." }
  }
  if ($secret) { $settings[$name] = $secret }
}

Write-Host "`n== Start setup.ps1 ==" -ForegroundColor Cyan
Write-Host "   Organization        $organization"
Write-Host "   Company             $company"
Write-Host "   COMPOSE_PROJECT_NAME=$env:COMPOSE_PROJECT_NAME"
Write-Host "   DRM_DATA_DIR=$env:DRM_DATA_DIR"
Write-Host "   RUDRM_KEYS_DIR=$env:RUDRM_KEYS_DIR"
$forward = @{ Organization = $organization; Company = $company; ComposeProjectName = $project; EnvSettings = $settings }
if ($SkipCheckout) { $forward['SkipCheckout'] = $true }
& $setup @forward
exit $LASTEXITCODE
