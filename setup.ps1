<#
.SYNOPSIS
  Guided setup: from nothing (or an existing checkout) to a running RUDRM server and, on
  Windows, an MSI for that server's address.
.DESCRIPTION
  Asks its questions first, shows a summary, and changes nothing on the instance until you confirm:
    1. code      clone the repository, or offer a git pull in this one
    2. PKI       where certificates come from, the post-quantum hierarchy (pki/make-pki.sh) and
                 the first administrator
    3. keys      OpenBao, Eviden KMS or a key file
    4. settings  deploy/.env and server/.env
    5. server    build, start, migrate, seed, then sign in as the administrator to prove it works
    6. MSI       deploy/msi/build-msi.ps1 with the server address and CA bundle baked in

  Safe to run again. It reuses the PKI, database and key server it finds, offers the current
  settings as defaults, and moves content keys when you change the key backend. Only rebuilding
  the PKI is destructive, and that needs a typed confirmation.

  Certificates for browsers, the web server and people come from one of two places:
    a test PKI  made here, for trying RUDRM on this computer only: its keys are readable
    PKI here    a running RUDRM PKI on this computer, by its folder; the script reads its address
                and root, has it issue the web server's certificate, and gets each
                administrator's certificate from its portal
    your PKI    a running RUDRM PKI elsewhere, by its address and root fingerprint; you bring the
                web server's certificate and each administrator's .crt from it
  This script makes no classical CA. For a company CA, use site/install/example-enterprise-pki.md.

  The server part needs only Git and Docker with Compose v2.20+. On Linux, run it with PowerShell 7
  (pwsh).

  Set the COMPOSE_PROJECT_NAME and DRM_DATA_DIR environment variables first to run a second
  instance on one machine (each instance needs its own name and its own data directory).
  Every other setting is a question, or a line in deploy/.env: see "Settings setup.ps1 doesn't ask
  about" in site/install/quick-start.md.

  Called by: people, by hand, and itself after a clone or pull. Exits 0 when done, and 1 when
  stopped or failed, also when only the MSI could not be built.
.PARAMETER MsiOnly
  Only build the Windows installer, for the instance already set up in this checkout.
.PARAMETER SkipCheckout
  Don't offer a git pull. The script passes this to itself after a clone or pull.
.PARAMETER Organization
  The organization named in the post-quantum certificates this run builds (and, with -Company,
  in the MSI file name). Empty keeps the current behaviour: an existing PKI keeps its
  organization's name, a test PKI is "RUDRM Test", and any other new PKI asks. setup-all.ps1
  asks for it up front and passes it here.
.PARAMETER Company
  The company this instance is for. It names the MSI file (with the organization) and, through
  its slug, the Compose project name when neither is set already. Empty means: the organization.
.PARAMETER ComposeProjectName
  The Compose project name for this instance. Empty keeps the current order: the
  COMPOSE_PROJECT_NAME environment variable, then deploy/.env, then the company or organization
  slug, then "drm".
.EXAMPLE
  .\setup.ps1
.EXAMPLE
  pwsh ./setup.ps1
.PARAMETER EnvSettings
  Values for the deploy/.env settings this script doesn't ask about (setup-all.ps1 passes them). They
  are written with the rest, after the file is restricted. Passwords and the token must be
  SecureString. Call this script in the same PowerShell session, so nothing is on a command line.
#>
param([switch]$SkipCheckout, [switch]$MsiOnly, [string]$Organization = '', [string]$Company = '', [string]$ComposeProjectName = '',
  [Collections.IDictionary]$EnvSettings = @{})

# Any PowerShell error stops the script and lands in the trap below, which explains and exits.
$ErrorActionPreference = 'Stop'
$onWindows = $env:OS -eq 'Windows_NT'
trap {
  Write-Host "`nSetup stopped: $_" -ForegroundColor Red
  Write-Host 'Once that is fixed, run setup.ps1 again: it carries on from what is already there.'
  exit 1
}

# --- Helpers ---------------------------------------------------------------------------------

<#
.SYNOPSIS
  Prints the heading of a step.
.NOTES
  Called by: the main script.
#>
function Write-Step($text) { Write-Host "`n== $text ==" -ForegroundColor Cyan }
<#
.SYNOPSIS
  Prints an explanation in gray.
.NOTES
  Called by: the main script.
#>
function Write-Note($text) { Write-Host "   $text" -ForegroundColor DarkGray }
<#
.SYNOPSIS
  Prints a warning. The script goes on.
.NOTES
  Called by: Read-Answer, Read-Path and the main script.
#>
function Write-Problem($text) { Write-Host "!! $text" -ForegroundColor Yellow }

<#
.SYNOPSIS
  Asks one question; Enter takes the default.
.DESCRIPTION
  Gives up after five bad answers, so running out of piped input ends the script instead of looping.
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
.NOTES
  Called by: Read-YesNo, Read-Choice, Read-Path and the main script.
#>
function Read-Answer([string]$Question, [string]$Default = '', [string]$Pattern = '', [string]$Hint = 'That is not valid.') {
  $prompt = if ($Default) { "$Question [$Default]" } else { $Question }
  for ($i = 0; $i -lt 5; $i++) {
    $answer = "$(Read-Host $prompt)".Trim()
    if (-not $answer) { $answer = $Default }
    if ($(if ($Pattern) { $answer -match $Pattern } else { $answer })) { return $answer }   # empty only if the pattern allows it
    Write-Problem $Hint
  }
  throw "No valid answer to: $Question"
}

<#
.SYNOPSIS
  Asks a yes or no question.
.PARAMETER Question
  The text to show.
.PARAMETER Default
  $true for yes when the person only presses Enter.
.OUTPUTS
  $true for yes.
.NOTES
  Called by: the main script.
#>
function Read-YesNo([string]$Question, [bool]$Default) {
  $answer = Read-Answer "$Question (y/n)" $(if ($Default) { 'y' } else { 'n' }) '^(?i)(y|yes|n|no)$' 'Answer y or n.'
  return $answer -match '^(?i)y'
}

<#
.SYNOPSIS
  Shows a numbered list and asks for a number.
.PARAMETER Question
  The text to show.
.PARAMETER Options
  An array of @(value, description), at most nine.
.PARAMETER Default
  The value of the option that Enter picks; the first one if it isn't in the list.
.OUTPUTS
  The value of the chosen option.
.NOTES
  Called by: the main script.
#>
function Read-Choice([string]$Question, [object[]]$Options, [string]$Default) {
  Write-Host $Question
  $number = 1
  for ($i = 0; $i -lt $Options.Count; $i++) {
    Write-Host ("   {0}) {1}" -f ($i + 1), $Options[$i][1])
    if ($Options[$i][0] -eq $Default) { $number = $i + 1 }
  }
  $picked = Read-Answer 'Number' "$number" "^[1-$($Options.Count)]$" "Enter a number from 1 to $($Options.Count)."
  return $Options[[int]$picked - 1][0]
}

<#
.SYNOPSIS
  Stops the script if the last program failed.
.DESCRIPTION
  Programs such as git and docker don't raise PowerShell errors. They leave an exit code in
  $LASTEXITCODE, where 0 means success, so this must follow each of them at once.
.PARAMETER What
  What was being done, for the message.
.NOTES
  Called by: Get-PortalCertificate and the main script.
#>
function Assert-Native([string]$What) {
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE). The output above says why." }
}

<#
.SYNOPSIS
  True when a program of this name can be run.
.NOTES
  Called by: the main script.
#>
function Test-Command([string]$Name) { return [bool](Get-Command $Name -ErrorAction SilentlyContinue) }

<#
.SYNOPSIS
  Makes a random password.
.DESCRIPTION
  Letters and digits only: safe in an .env file, a URL and a shell. The fixed prefix supplies the
  character classes OpenSearch insists on.
.PARAMETER Length
  The number of random characters after the prefix.
.NOTES
  Called by: the main script, for the passwords in deploy/.env.
#>
function New-Secret([int]$Length = 24) {
  $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $byte = New-Object byte[] 1
  $limit = 256 - (256 % $alphabet.Length)   # reject the tail, so every character is equally likely
  $chars = while ($Length -gt 0) {
    $rng.GetBytes($byte)
    if ($byte[0] -lt $limit) { $alphabet[$byte[0] % $alphabet.Length]; $Length-- }
  }
  $rng.Dispose()
  return 'Kx7-' + (-join $chars)
}

<#
.SYNOPSIS
  Reads the KEY=value lines of an .env file, without quotes around the values.
.PARAMETER Path
  The file. If it doesn't exist, the result is empty.
.OUTPUTS
  A hashtable of the values by name.
.NOTES
  Called by: the main script, for deploy/.env and the PKI's own .env.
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
  Sets KEY=value lines in an .env file.
.DESCRIPTION
  In place (also a commented-out "#KEY=" line), so the file keeps its explanations and any setting
  this script doesn't know about. A new key goes at the end.
.PARAMETER Path
  The file. It must exist.
.PARAMETER Values
  The values by name.
.NOTES
  Called by: the main script, for deploy/.env.
#>
function Set-EnvFile([string]$Path, [Collections.IDictionary]$Values) {
  $lines = [Collections.Generic.List[string]]::new()
  $lines.AddRange([string[]][IO.File]::ReadAllLines($Path))
  foreach ($key in $Values.Keys) {
    $entry = "$key=$($Values[$key])"
    $at = $lines.FindIndex([Predicate[string]] { param($l) $l -match "^\s*$key=" })
    if ($at -lt 0) { $at = $lines.FindIndex([Predicate[string]] { param($l) $l -match "^\s*#\s*$key=" }) }
    if ($at -ge 0) { $lines[$at] = $entry } else { $lines.Add($entry) }
  }
  [IO.File]::WriteAllText($Path, (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
}

<#
.SYNOPSIS
  Gives a file or folder that holds keys or passwords to this account alone, and refuses one that
  another account owns.
.DESCRIPTION
  A checkout's permissions are whatever its parent folder gives, often read access for every user
  of the computer. On Windows only this account, administrators and the system remain; elsewhere
  the mode becomes 700 or 600. Call it only for what setup makes, never a folder the operator chose.
.PARAMETER Path
  The file or folder. It must exist.
.NOTES
  Called by: the main script.
#>
function Protect-Private([string]$Path) {
  $folder = Test-Path -LiteralPath $Path -PathType Container
  if ($onWindows) {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $trusted = $me, 'S-1-5-18', 'S-1-5-32-544'
    # Top down, one item at a time: each is checked before it is changed, and a link is never
    # followed, since whoever planted one would choose what gets its permissions changed.
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push((Get-Item -LiteralPath $Path -Force).FullName)
    $top = $true
    while ($pending.Count) {
      $item = Get-Item -LiteralPath $pending.Pop() -Force
      if ($item.LinkType) { throw "$($item.FullName) is a link ($($item.LinkType)), which setup won't follow. Remove it and run this again." }
      # An owner may always change the permissions back, so another user must not own any of it.
      $acl = Get-Acl -LiteralPath $item.FullName
      $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
      if ($trusted -notcontains $owner) { throw "$($item.FullName) belongs to another account ($owner), which could read it again. Delete it, or take ownership as an administrator, and run this again." }
      if ($top) {
        # A new list that takes nothing from the parent folder, in place of the old one: entries set
        # on the item itself would survive an edit. (OI)(CI) is "and on everything inside". SY is
        # SYSTEM and BA the Administrators group.
        $inside = if ($folder) { 'OICI' } else { '' }
        $acl.SetSecurityDescriptorSddlForm("D:P(A;$inside;FA;;;$me)(A;$inside;FA;;;SY)(A;$inside;FA;;;BA)", 'Access')
        # Not Set-Acl: on a list that is already closed (a second run) it asks for SeSecurityPrivilege.
        # This writes only what changed. Windows PowerShell has it as a method, PowerShell 7 doesn't.
        if ($PSVersionTable.PSEdition -eq 'Core') { [IO.FileSystemAclExtensions]::SetAccessControl($item, $acl) }
        else { $item.SetAccessControl($acl) }
        $top = $false
      } else {
        # /reset: exactly what the folder passes on, and nothing of its own.
        icacls $item.FullName /reset /Q | Out-Null
        Assert-Native "Restricting access to $($item.FullName)"
      }
      if ($item.PSIsContainer) {
        foreach ($child in Get-ChildItem -LiteralPath $item.FullName -Force) { $pending.Push($child.FullName) }
      }
    }
  } else {
    chmod $(if ($folder) { '700' } else { '600' }) $Path
    Assert-Native "Restricting access to $Path"
  }
}

<#
.SYNOPSIS
  True when something on this computer answers on a TCP port within two seconds.
.PARAMETER Port
  The port number.
.NOTES
  Called by: the main script, to find a free port and to check the server at the end.
#>
function Test-TcpPort([int]$Port) {
  $client = New-Object Net.Sockets.TcpClient
  try { return $client.ConnectAsync('127.0.0.1', $Port).Wait(2000) -and $client.Connected } catch { return $false } finally { $client.Dispose() }
}

<#
.SYNOPSIS
  The port itself, or a free one well above it when Windows has reserved it.
.DESCRIPTION
  Hyper-V and WinNAT reserve blocks of ports that change between restarts, and Docker then can't
  publish them ("access permissions"). Such a port answers nothing, so only listening shows it. A
  port that is merely in use is returned unchanged: it is usually this instance's own container.
.PARAMETER Port
  The port wanted.
.PARAMETER Name
  What it is for, to say so.
.NOTES
  Called by: the main script, for the admin tools' ports.
#>
function Get-AllowedPort([int]$Port, [string]$Name) {
  $refusal = {
    param($p)
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $p)
    try { $listener.Start(); $listener.Stop(); '' } catch { "$($_.Exception.GetBaseException().SocketErrorCode)" }
  }
  if ((& $refusal $Port) -ne 'AccessDenied') { return $Port }
  # The replacement must really be free: nothing has published it yet.
  for ($candidate = $Port + 20000; $candidate -le 65535; $candidate += 101) {
    if (-not (& $refusal $candidate)) {
      Write-Note "Windows has reserved port $Port, so $Name will be on $candidate."
      return $candidate
    }
  }
  return $Port
}

<#
.SYNOPSIS
  Turns a name into the slug both the Compose project name and the MSI file name use.
.DESCRIPTION
  Lower case, every run of characters that is not a letter or digit becomes one dash, edge
  dashes trimmed: "Acme Corp." becomes "acme-corp" (the same rule build-msi.ps1 names files by).
.PARAMETER Name
  The name to slugify.
.OUTPUTS
  The slug, or '' when nothing usable is left.
.NOTES
  Called by: the main script, for the Compose project name.
#>
function ConvertTo-NameSlug([string]$Name) {
  return (($Name.Trim().ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-'))
}

# --- 1. Code ---------------------------------------------------------------------------------

Write-Host 'RUDRM setup' -ForegroundColor Cyan
Write-Host 'Press Enter to accept the value in [brackets]. Ctrl+C stops at any time.'

$versionPattern = '^(\d{1,2}|1\d\d|2[0-4]\d|25[0-5])\.(\d{1,2}|1\d\d|2[0-4]\d|25[0-5])\.\d{1,4}$'

# The add-ins' manifests must be signed. The certificate is named in a gitignored file per project.
function Get-UnsignedAddins {
  foreach ($a in 'Word', 'PowerPoint', 'Outlook') {
    $file = Join-Path $PSScriptRoot "office-addin\Rudrm.$a\Rudrm.$a.csproj.user"
    if (-not (Test-Path $file)) { $file }
  }
}

# A thumbprint is the 40-digit fingerprint by which Windows names a certificate.
function Read-SigningThumbprint {
  if (-not @(Get-UnsignedAddins).Count) { return '' }
  Write-Note 'The Office add-ins need a code-signing certificate. Self-signed works, but Office then asks each person to trust it.'
  $answer = (Read-Answer 'Thumbprint of a code-signing certificate in your personal store, or "new" for a self-signed one' 'new' '^(new|[0-9A-Fa-f]{40})$' 'Enter 40 hex digits, or new.').ToUpperInvariant()
  if ($answer -ne 'NEW' -and -not (Test-Path "Cert:\CurrentUser\My\$answer")) { throw "No certificate $answer in Cert:\CurrentUser\My." }
  return $answer
}

# Signs the add-ins' projects where needed, builds the MSI and returns its file. The file is
# named for the organization and company ($org, $company), not for the CA bundle's organization.
function Build-Msi([string]$thumbprint, [string]$org, [string]$company, [string]$msiVersion, [string]$url, [string]$caBundle) {
  $unsigned = @(Get-UnsignedAddins)
  if ($thumbprint -eq 'NEW') {
    $subject = "CN=$org RUDRM add-in signing (self-signed)"
    # Use the self-signed certificate of an earlier run while it is valid for another month.
    $signer = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object { $_.Subject -eq $subject -and $_.NotAfter -gt (Get-Date).AddMonths(1) } | Select-Object -First 1
    if (-not $signer) { $signer = New-SelfSignedCertificate -Type CodeSigningCert -Subject $subject -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(3) }
    $thumbprint = $signer.Thumbprint
  }
  foreach ($file in $unsigned) {
    [IO.File]::WriteAllText($file, @"
<?xml version="1.0" encoding="utf-8"?>
<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup>
    <ManifestCertificateThumbprint>$thumbprint</ManifestCertificateThumbprint>
    <ManifestKeyFile></ManifestKeyFile>
    <GenerateManifests>true</GenerateManifests>
    <SignManifests>true</SignManifests>
  </PropertyGroup>
</Project>
"@)
  }
  $started = Get-Date
  $msiOrg = (@($org, $company) | Where-Object { $_ } | Select-Object -Unique) -join ' '
  & (Join-Path $PSScriptRoot 'deploy/msi/build-msi.ps1') -Version $msiVersion -Server $url -CaBundle $caBundle -Organization $msiOrg | Out-Host
  $msi = Get-ChildItem (Join-Path $PSScriptRoot 'deploy/msi/out') -Filter "*-$msiVersion.msi" | Where-Object { $_.LastWriteTime -ge $started } | Select-Object -First 1
  if (-not $msi) { throw 'build-msi.ps1 finished without producing an MSI.' }
  return $msi
}

# --- MSI only --------------------------------------------------------------------------------

if ($MsiOnly) {
  if (-not $onWindows) { throw 'The MSI can only be built on Windows.' }
  $envFile = Join-Path $PSScriptRoot 'deploy/.env'
  if (-not (Test-Path -LiteralPath $envFile)) { throw 'No deploy/.env: run setup.ps1 without -MsiOnly first.' }
  $current = Read-EnvFile $envFile
  $trustDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "deploy/$($current['CLASSICAL_TRUST_DIR'])"))
  $serverCrt = @((Join-Path $trustDir 'server/server.crt'), (Join-Path $PSScriptRoot 'deploy/tls/server.crt')) |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $serverCrt) { throw 'No web server certificate yet: run setup.ps1 without -MsiOnly first.' }
  $cert = New-Object Security.Cryptography.X509Certificates.X509Certificate2 $serverCrt
  $port = $current['PROXY_HOST_PORT']
  # A test PKI's certificate is named drm.local whatever people type, so the chosen name is in deploy/.env.
  $name = if ((Split-Path $trustDir -Leaf) -eq 'web') { if ($current['TESTKIT_SERVER_NAME']) { $current['TESTKIT_SERVER_NAME'] } else { 'localhost' } } else { $cert.GetNameInfo('SimpleName', $false) }
  $url = "https://$name$(if ($port -and $port -ne '443') { ":$port" })"
  Write-Step "Build the Windows installer for $url"
  Write-Note 'WiX 7 is under the Open Source Maintenance Fee EULA: https://wixtoolset.org/osmf/ (companies may owe a fee).'
  if (-not (Read-YesNo 'Do you accept that EULA?' $false)) { throw 'WiX will not build without it.' }
  $msiVersion = Read-Answer 'MSI version (raise it for every build you hand out, or Windows will not upgrade)' '1.0.0' $versionPattern 'Enter three numbers, such as 1.0.0.'
  $wix = Join-Path $env:USERPROFILE '.dotnet\tools\wix.exe'
  & $wix eula accept wix7 | Out-Null
  Assert-Native 'wix eula accept'
  $org = if ($Organization) { $Organization } else { $name }
  $company = if ($Company) { $Company } else { $org }
  $msi = Build-Msi (Read-SigningThumbprint) $org $company $msiVersion $url (Join-Path $trustDir 'ca-bundle.pem')
  Write-Host "Built $($msi.FullName)"
  exit 0
}

if (-not (Test-Path (Join-Path $PSScriptRoot 'deploy/docker-compose.yml'))) {
  Write-Step 'Get the code'
  if (-not (Test-Command git)) { throw 'Git is not installed: https://git-scm.com/downloads' }
  $url = Read-Answer 'Git URL of the RUDRM repository' 'https://github.com/maestro-pkt/rudrm.git' '^(https://|ssh://|git@|file://|/|[A-Za-z]:[\\/])\S+$' 'Enter an https://, ssh:// or git@ address.'
  $target = Read-Answer 'Folder to put it in' (Join-Path (Get-Location).Path 'rudrm')
  $target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($target)
  # "--" ends git's options, so that an address starting with "-" can't be taken for one.
  git clone -- $url $target
  Assert-Native 'git clone'
  $next = Join-Path $target 'setup.ps1'
  if (-not (Test-Path -LiteralPath $next)) { throw "$target has no setup.ps1: that repository or branch predates this script." }
  $forward = @{}
  if ($Organization) { $forward['Organization'] = $Organization }
  if ($Company) { $forward['Company'] = $Company }
  if ($ComposeProjectName) { $forward['ComposeProjectName'] = $ComposeProjectName }
  $forward['EnvSettings'] = $EnvSettings
  & $next -SkipCheckout @forward
  exit $LASTEXITCODE
}

$repo = $PSScriptRoot
$deploy = Join-Path $repo 'deploy'
$server = Join-Path $repo 'server'
$envFile = Join-Path $deploy '.env'
$isGit = (Test-Path (Join-Path $repo '.git')) -and (Test-Command git)

if (-not $SkipCheckout -and $isGit) {
  Write-Step 'Update the code'
  $before = git -C $repo rev-parse HEAD
  Write-Note "On $(git -C $repo rev-parse --abbrev-ref HEAD) at $(git -C $repo log -1 --format='%h %s')"
  if (Read-YesNo 'Pull the latest version first?' $false) {
    git -C $repo pull --ff-only
    if ($LASTEXITCODE -ne 0) {
      Write-Problem 'git pull failed (output above). Your files are unchanged.'
      if (-not (Read-YesNo 'Continue with the code as it is?' $false)) { exit 1 }
    } elseif ((git -C $repo rev-parse HEAD) -ne $before) {
      # This script may have changed too: carry on with the new one.
      $forward = @{}
      if ($Organization) { $forward['Organization'] = $Organization }
      if ($Company) { $forward['Company'] = $Company }
      if ($ComposeProjectName) { $forward['ComposeProjectName'] = $ComposeProjectName }
      $forward['EnvSettings'] = $EnvSettings
      & (Join-Path $repo 'setup.ps1') -SkipCheckout @forward
      exit $LASTEXITCODE
    }
  }
}

# --- Checks ----------------------------------------------------------------------------------

Write-Step 'Check Docker and any existing instance'
if (-not (Test-Command docker)) { throw 'Docker is not installed. Install Docker Desktop (Windows) or Docker Engine with Compose v2 (Linux).' }
docker info --format 'Docker {{.ServerVersion}}'
Assert-Native 'Reaching the Docker daemon (is Docker running, and may this account use it?)'
$composeVersion = "$(docker compose version --short)"
Assert-Native 'docker compose version'
if ($composeVersion -notmatch '^v?(\d+)\.(\d+)' -or ([int]$Matches[1] -lt 2) -or ([int]$Matches[1] -eq 2 -and [int]$Matches[2] -lt 20)) {
  throw "Docker Compose $composeVersion is too old; RUDRM needs v2.20 or later."
}

$current = Read-EnvFile $envFile
# The passwords live one to a file in RUDRM_SECRETS_DIR, which Compose mounts. An instance from
# before that has them in deploy/.env: they are moved out of it when the settings are written.
$passwordNames = 'POSTGRES_PASSWORD', 'AUDIT_DB_PASSWORD', 'METRICS_DB_PASSWORD', 'APP_DB_PASSWORD', 'OPENBAO_DB_PASSWORD',
  'RUSTFS_ROOT_PASSWORD', 'S3_SECRET_KEY', 'OPENSEARCH_ADMIN_PASSWORD', 'VECTOR_OPENSEARCH_PASSWORD', 'AUDIT_SHIP_TOKEN', 'GRAFANA_ADMIN_PASSWORD'
$secretsSetting = "$($current['RUDRM_SECRETS_DIR'])"
if ($secretsSetting -eq './secrets-dev') { $secretsSetting = '' }   # the published development values
if ($secretsSetting) {
  # Resolved by hand: Resolve-DeployPath is declared further down.
  $from = if ([IO.Path]::IsPathRooted($secretsSetting)) { $secretsSetting } else { Join-Path $deploy $secretsSetting }
  foreach ($name in $passwordNames) {
    $file = Join-Path $from $name.ToLowerInvariant()
    if ((Test-Path -LiteralPath $file) -and ($value = [IO.File]::ReadAllText($file).TrimEnd())) { $current[$name] = $value }
  }
}
# Given values stand in for the ones in the file, so they are the defaults and nothing is generated over them.
$secretSettings = 'OPENSEARCH_ADMIN_PASSWORD', 'VECTOR_OPENSEARCH_PASSWORD', 'AUDIT_SHIP_TOKEN', 'GRAFANA_ADMIN_PASSWORD'
$plainSettings = 'DEVICE_ENROLL_CA_DIR', 'DEVICE_EK_CA_DIR', 'DEVICE_REVERIFY_DAYS', 'OPENSEARCH_DASHBOARDS_HOST_PORT', 'GRAFANA_HOST_PORT'
foreach ($name in @($EnvSettings.Keys)) {
  $value = $EnvSettings[$name]
  if ($secretSettings -contains $name) {
    if ($value -isnot [securestring]) { throw "-EnvSettings $name must be a SecureString." }
    $value = [Net.NetworkCredential]::new('', $value).Password
    # Compose reads deploy/.env: $ is expanded there, and quotes, # and spaces change the value. A password
    # changed to nothing would fall back to the published default. setup-all.ps1 asks for the same set.
    if ($value -and $value -notmatch '^[A-Za-z0-9._~!@%^*+=:,?-]+$') { throw "-EnvSettings ${name}: use letters, digits and . _ ~ ! @ % ^ * + = : , ? - only." }
  } elseif ($plainSettings -notcontains $name) { throw "-EnvSettings does not take $name." }
  elseif ("$value" -match '[$"'']|\s#') { throw "-EnvSettings ${name}: no `$, quotes or ' #', which Compose would change." }
  if ("$value" -match '[\r\n]') { throw "-EnvSettings $name must be one line." }
  $current[$name] = "$value"
}
# A shell variable beats deploy/.env, so a leftover one would silently undo the answers below.
foreach ($name in 'PKI_DIR', 'COMPOSE_FILE', 'COMPOSE_PATH_SEPARATOR', 'COMPOSE_PROFILES', 'KMS_PROVIDER', 'LICENSE_SIGNER',
  'PROXY_BIND', 'PROXY_HOST_PORT', 'GRAFANA_HOST_PORT', 'OPENSEARCH_DASHBOARDS_HOST_PORT', 'DEVICE_REQUIRE_TPM', 'DEVICE_ATTESTATION',
  'OPENSEARCH_ADMIN_PASSWORD', 'VECTOR_OPENSEARCH_PASSWORD', 'AUDIT_SHIP_TOKEN',
  'POSTGRES_PASSWORD', 'AUDIT_DB_PASSWORD', 'METRICS_DB_PASSWORD', 'RUSTFS_ROOT_PASSWORD', 'S3_SECRET_KEY', 'APP_DB_PASSWORD',
  'OPENBAO_DB_PASSWORD', 'SERVER_DATABASE_URL', 'SERVER_DATABASE_PASSWORD_FILE', 'RUDRM_SECRETS_DIR', 'CLASSICAL_TRUST_DIR', 'SERVER_TLS_DIR', 'PROXY_TLS_DIR', 'PKI_URL',
  'PKI_ROOT_SHA256', 'PKI_PORTAL_URL', 'PKI_REPO', 'DEMO_ENROLL_DOMAIN', 'DEMO_SAMPLE_OWNER', 'SAMPLE_CONTENT_BUTTON',
  'TESTKIT_DIR', 'TESTKIT_SERVER_NAME') {
  if (Test-Path "Env:$name") {
    Write-Problem "$name is set in this shell and would override deploy/.env; ignoring it. Remove it from your profile if it comes back."
    Remove-Item "Env:$name"
  }
}

if ("$($current['COMPOSE_FILE'])" -match 'enterprise' -or ($current['PKI_DIR'] -and $current['PKI_DIR'] -notmatch '^\.\./pki/[A-Za-z0-9._-]+/?$')) {
  throw "deploy/.env uses a PKI this script didn't build ($($current['PKI_DIR'])). Manage that instance by hand: site/install/example-enterprise-pki.md."
}

# Named by -ComposeProjectName, else the environment, else deploy/.env, else the company or
# organization slug, else the historical default. Slug-derived names only reach an instance that
# has no name saved yet; a saved name keeps its containers.
$project = if ($ComposeProjectName) { $ComposeProjectName.ToLowerInvariant() }
  elseif ($env:COMPOSE_PROJECT_NAME) { $env:COMPOSE_PROJECT_NAME }
  elseif ($current['COMPOSE_PROJECT_NAME']) { $current['COMPOSE_PROJECT_NAME'] }
  elseif ($Company) { ConvertTo-NameSlug $Company }
  elseif ($Organization) { ConvertTo-NameSlug $Organization }
  else { 'drm' }
if ($project -notmatch '^[a-z0-9][a-z0-9_-]*$') { throw "The Compose project name '$project' is not valid. Use letters, digits, - and _, starting with a letter or digit." }
$env:COMPOSE_PROJECT_NAME = $project   # so the name is saved to deploy/.env below, like any other answer
<#
.SYNOPSIS
  Turns a path from deploy/.env into a full one.
.PARAMETER Path
  The path; a relative one starts at deploy/, as it does for Compose.
.NOTES
  Called by: the main script.
#>
function Resolve-DeployPath([string]$Path) {   # as Compose reads it: relative to deploy/
  if (-not [IO.Path]::IsPathRooted($Path)) { $Path = Join-Path $deploy $Path }
  return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
}
# Container state lives in one host directory (DRM_DATA_DIR, default ./data next to the Compose
# files), one subdirectory per service.
$dataDirSetting = if ($env:DRM_DATA_DIR) { $env:DRM_DATA_DIR } elseif ($current['DRM_DATA_DIR']) { $current['DRM_DATA_DIR'] } else { './data' }
$dataDir = Resolve-DeployPath $dataDirSetting
<#
.SYNOPSIS
  True when a service already has data.
.PARAMETER Name
  Its folder in the data folder.
.NOTES
  Called by: the main script, for OpenSearch and Grafana.
#>
function Test-DataPopulated([string]$Name) {
  $dir = Join-Path $dataDir $Name
  return (Test-Path -LiteralPath $dir) -and @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue).Count -gt 0
}
# On Linux only Postgres's own user can look inside its folder, so being refused means it has data.
try { $existing = Test-Path -LiteralPath (Join-Path $dataDir 'postgres_data/PG_VERSION') }
catch [UnauthorizedAccessException] { $existing = $true }

# Two checkouts share containers and data when their Compose project name is the same.
$deployPath = (Resolve-Path $deploy).Path.Replace('\', '/')
$listed = (docker compose ls --all --format json) -join "`n" | ConvertFrom-Json
while ($true) {
  $taken = @($listed | Where-Object { $_.Name -eq $project } | ForEach-Object { "$($_.ConfigFiles)".Split(',')[0].Replace('\', '/') } |
    Where-Object { -not $_.StartsWith("$deployPath/", [StringComparison]::OrdinalIgnoreCase) })[0]
  if (-not $taken) { break }
  # WSL calls S:\ /mnt/s. A second name would give this one checkout two instances on the same data.
  if ($onWindows -and ($taken -replace '^/mnt/([a-z])/', '$1:/').StartsWith("$deployPath/", [StringComparison]::OrdinalIgnoreCase)) {
    throw "This checkout already runs as Compose project '$project', started from WSL. Run 'docker compose down' in its deploy folder in WSL first."
  }
  Write-Problem "The Compose project name '$project' is taken by another checkout: $taken"
  $name = Read-Answer "A different name for this instance, or 'abort'" '' '^[a-z0-9][a-z0-9_-]*$' 'Use letters, digits, - and _, starting with a letter or digit.'
  if ($name -eq 'abort') { throw "Stopped: the project name '$project' is taken." }
  # Saved in deploy/.env further down, and read by every docker compose command until then.
  $project = $env:COMPOSE_PROJECT_NAME = $name.ToLowerInvariant()
}
if ($existing) {
  Write-Host "Found an existing instance (Compose project '$project'). Its database and content are kept."
  if (-not (Test-Path $envFile)) {
    Write-Problem 'There is no deploy/.env here, so that data may come from another checkout. Content made there opens only with its keys (server/.kms, or its key server).'
    if (-not (Read-YesNo 'Use that data for this instance?' $false)) { throw 'Set the COMPOSE_PROJECT_NAME and DRM_DATA_DIR environment variables to new names to start with empty data, then run this again.' }
  }
}

# --- 2. PKI questions ------------------------------------------------------------------------

Write-Step 'Address and certificates'
$pkiName = if ($current['PKI_DIR']) { $current['PKI_DIR'].TrimEnd('/').Substring('../pki/'.Length) } else { 'out' }
$pki = Join-Path (Join-Path $repo 'pki') $pkiName
if (Test-Path (Join-Path $pki 'classical')) {
  throw "pki/$pkiName has the old built-in classical CA. Move this instance to the RUDRM PKI first: site/maintain/move-to-rudrm-pki.md."
}

$source = Read-Choice 'Where do certificates for browsers, the web server and people come from?' @(
  @('test', 'A test PKI made now. This computer only: its keys are readable'),
  @('local', 'A running RUDRM PKI on this computer (you need only its folder)'),
  @('pki', 'A running RUDRM PKI elsewhere (you need its address and its root fingerprint)')
) $(if ($current['PKI_REPO']) { 'local' } elseif ("$($current['COMPOSE_FILE'])" -match 'trust-sync') { 'pki' } else { 'test' })
# Both kinds of running PKI are used alike; on this computer the script also does what you would there.
$pkiHere = $source -eq 'local'
if ($pkiHere) { $source = 'pki' }
$demoDomain = ''
$trustDir = if ($source -eq 'test') { 'web' } else { 'trust' }
$trust = Join-Path $pki $trustDir
# The last file make-pki.sh needs for signing licenses; if it is there, the hierarchy was built.
$pqComplete = Test-Path (Join-Path $pki 'pq/license/license-signing.crt')
$buildPki = -not $pqComplete
$email = '[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+'

<#
.SYNOPSIS
  Asks for a path until the files that should be there are there.
.PARAMETER Question
  The text to show.
.PARAMETER Default
  The answer when the person only presses Enter. Offered once.
.PARAMETER Holding
  Files the folder must contain. An empty name means the path itself must be a file.
.OUTPUTS
  The full path.
.NOTES
  Called by: the main script.
#>
function Read-Path([string]$Question, [string]$Default, [string[]]$Holding) {
  while ($true) {
    $path = Read-Answer $Question $Default '^\S.*$' 'Enter a path.'
    $path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($path.Trim('"'))
    $missing = @($Holding | Where-Object { -not (Test-Path -LiteralPath $(if ($_) { Join-Path $path $_ } else { $path }) -PathType Leaf) })
    if (-not $missing.Count) { return $path }
    Write-Problem "Not found: $(if ($missing[0]) { Join-Path $path $missing[0] } else { $path })"
    $Default = ''
  }
}

<#
.SYNOPSIS
  Runs a command of the PKI on this computer.
.DESCRIPTION
  Its output is shown; $LASTEXITCODE says how it went. Out-Host prints the output, so that it
  doesn't become part of the calling function's result. @Arguments passes each item of the array as
  an argument of its own.
.PARAMETER Arguments
  The command and its arguments.
.NOTES
  Called by: Get-PortalCertificate, and the main script to issue the server's certificates.
#>
function Invoke-Pki([string[]]$Arguments) {
  $ours = $env:COMPOSE_PROJECT_NAME   # RUDRM's, which would beat the name in the PKI's own .env
  $env:COMPOSE_PROJECT_NAME = $null
  try {
    if ($onWindows) { pwsh -NoProfile -File (Join-Path $pkiRepo 'scripts/pki.ps1') @Arguments | Out-Host }
    else { & (Join-Path $pkiRepo 'scripts/pki.sh') @Arguments | Out-Host }
  } finally { $env:COMPOSE_PROJECT_NAME = $ours }
}

<#
.SYNOPSIS
  Gets the .crt that the portal of the PKI on this computer issued someone.
.DESCRIPTION
  Invites them if there is none, and then waits for them to make it.
.PARAMETER Who
  Their email address.
.PARAMETER Folder
  Where to put the file.
.OUTPUTS
  The file's path.
.NOTES
  Called by: the main script, for each administrator.
#>
function Get-PortalCertificate([string]$Who, [string]$Folder) {
  $file = Join-Path $Folder "$Who.crt"
  Write-Host "Looking for the certificate of $Who in the portal."
  Invoke-Pki 'portal', 'certificate', $Who, '--out', $file
  if ($LASTEXITCODE -eq 0) { return $file }
  Invoke-Pki 'portal', 'invite', $Who
  Assert-Native "Inviting $Who"
  for ($i = 0; $i -lt 20; $i++) {
    Read-Host 'Make the certificate with that link, then press Enter' | Out-Null
    Invoke-Pki 'portal', 'certificate', $Who, '--out', $file
    if ($LASTEXITCODE -eq 0) { return $file }
  }
  throw "$Who has no certificate yet. Run setup again once they do."
}

if ($pqComplete) {
  $pqRoot = New-Object Security.Cryptography.X509Certificates.X509Certificate2 (Join-Path $pki 'pq/ca/root.crt')
  $org = if ($pqRoot.Subject -match '(?:^|,\s*)O=(?:"([^"]+)"|([^,]+))') { "$($Matches[1])$($Matches[2])" } else { 'RUDRM' }
  Write-Host "pki/$pkiName already holds the post-quantum PKI ($org)."
  if ($Organization -and $Organization -ne $org) {
    Write-Problem "An organization was given ($Organization), but pki/$pkiName was built for $org, so its certificates keep $org. The given name still applies to the MSI file name."
  }
}

if ($source -eq 'test') {
  # testkit's server certificate is for localhost, 127.0.0.1, drm.local and the name given here. Once
  # it exists the name is fixed: a new one needs a new PKI (reset.ps1).
  $domain = if ($current['TESTKIT_SERVER_NAME']) { $current['TESTKIT_SERVER_NAME'] } else { 'localhost' }
  if (Test-Path -LiteralPath (Join-Path $pki 'web/server/server.crt')) {
    Write-Host "The test server certificate already exists, for $domain. To use another name, run reset.ps1 first."
  } else {
    $domain = Read-Answer 'Name people will open this server by, such as drm.example.com' $domain '^(?-i)(localhost|([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*)$' 'Enter localhost or a DNS name in lower case, without https:// or a port.'
  }
  if (-not $pqComplete) { $org = if ($Organization) { $Organization } else { 'RUDRM Test' } }
  Write-Note 'The administrators get test certificates with a password everybody knows.'
  $admin = Read-Answer 'Administrator email' 'alice@rudrm.test' "^$email$" 'Enter an email address.'
} else {
  if (-not $pqComplete) {
    $org = Read-Answer 'Organization name (shown in the post-quantum certificates)' $Organization "^[A-Za-z0-9][A-Za-z0-9 .&'-]{0,63}$" "Use up to 64 letters, digits, spaces and . & ' -"
  }
  if ($pkiHere) {
    if ($onWindows -and -not (Test-Command pwsh)) { throw 'The PKI''s commands need PowerShell 7: winget install Microsoft.PowerShell' }
    $pkiRepo = Read-Path 'Folder of the PKI (where its compose.yml is)' $current['PKI_REPO'] 'compose.yml', '.env', 'scripts/pki.sh'
    $pkiEnv = Read-EnvFile (Join-Path $pkiRepo '.env')
    $pkiData = if ($pkiEnv['PKI_DATA_DIR']) { $pkiEnv['PKI_DATA_DIR'] } else { './data' }
    if (-not [IO.Path]::IsPathRooted($pkiData)) { $pkiData = Join-Path $pkiRepo $pkiData }
    $rootFile = Join-Path $pkiData 'public/root.crt'
    if (-not (Test-Path -LiteralPath $rootFile)) { throw "The PKI in $pkiRepo has no root certificate yet. Hold its ceremony and import the CAs first." }
    if (-not $pkiEnv['PKI_PUBLIC_URL']) { throw "$pkiRepo/.env doesn't set PKI_PUBLIC_URL." }
    $pkiUrl = $pkiEnv['PKI_PUBLIC_URL'].TrimEnd('/')
    $portalUrl = "$($pkiEnv['PKI_PORTAL_URL'])".TrimEnd('/')
    if (-not $portalUrl) { throw "$pkiRepo/.env doesn't set PKI_PORTAL_URL. Set up the PKI's portal first: administrators get their certificates from it." }
    $rootCert = New-Object Security.Cryptography.X509Certificates.X509Certificate2 $rootFile
    # The fingerprint: the SHA-256 hash of the certificate, in hex.
    $sha256 = [Security.Cryptography.SHA256]::Create()
    $pkiRoot = [BitConverter]::ToString($sha256.ComputeHash($rootCert.RawData)).Replace('-', ':')
    Write-Host "The PKI is $pkiUrl, with the root $($rootCert.GetNameInfo('SimpleName', $false))"
    Write-Host "   $pkiRoot"

    # Issued once you confirm, into a folder that setup keeps. A name the PKI may not certify is refused then.
    $tls = Join-Path $deploy 'tls'
    $oldCert = Join-Path $tls 'server.crt'
    $domainDefault = if (Test-Path -LiteralPath $oldCert) { (New-Object Security.Cryptography.X509Certificates.X509Certificate2 $oldCert).GetNameInfo('SimpleName', $false) } else { '' }
    $domain = Read-Answer 'Name people will open this server by, such as drm.example.com' $domainDefault '^(?-i)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$' 'Enter a DNS name in lower case, without https:// or a port.'

    if ($pkiEnv['PKI_PORTAL_DEMO_DOMAIN']) {
      Write-Note "This PKI is a public demo: anyone can get a certificate for an address in $($pkiEnv['PKI_PORTAL_DEMO_DOMAIN'])."
      if (Read-YesNo 'Let those people in without an administrator? For a public demo only: strangers can then store files here' ([bool]$current['DEMO_ENROLL_DOMAIN'])) {
        $demoDomain = $pkiEnv['PKI_PORTAL_DEMO_DOMAIN']
      }
    }
  } else {
    Write-Note 'The public address of the PKI, where its CA certificates and revocation lists are.'
    $pkiUrl = (Read-Answer 'PKI address, such as http://pki.example.com:8080' $current['PKI_URL'] '^https?://[^\s/]+(/\S*)?$' 'Enter an http:// or https:// address.').TrimEnd('/')
    Write-Note 'From the ceremony record. It is how this server knows the certificates it fetches are yours.'
    $pkiRoot = Read-Answer 'SHA-256 fingerprint of the root' $current['PKI_ROOT_SHA256'] '^([0-9A-Fa-f]{2}:?){31}[0-9A-Fa-f]{2}$' 'Enter 64 hex digits, with or without colons.'
    $portalUrl = (Read-Answer 'Address of the certificate portal, or Enter for none' $current['PKI_PORTAL_URL'] '^(https://\S+)?$' 'Enter an https:// address, or nothing.').TrimEnd('/')
    Write-Note "The web server's certificate and the admin tools', issued on the PKI's machine (site/install/pki.md)."
    $tlsFiles = 'server.crt', 'server.key', 'admin.crt', 'admin.key'
    $tlsDefault = if ($current['SERVER_TLS_DIR']) { Resolve-DeployPath $current['SERVER_TLS_DIR'] } else { '' }
    $tls = Read-Path "Folder holding $($tlsFiles -join ', ')" $tlsDefault $tlsFiles
    $cert = New-Object Security.Cryptography.X509Certificates.X509Certificate2 (Join-Path $tls 'server.crt')
    $domain = $cert.GetNameInfo('SimpleName', $false)
    Write-Host "The server certificate is for $domain, valid to $($cert.NotAfter.ToString('yyyy-MM-dd'))."
  }
  $adminDefault = if ($domain -match '^[^.]+\.(.+\..+)$') { "admin@$($Matches[1])" } else { '' }
  $admin = Read-Answer 'Administrator email' $adminDefault "^$email$" 'Enter an email address.'
}
# The company this instance is for: named on the MSI file (with the organization) and, through
# its slug, in the Compose project name. Given by -Company, else the organization just settled.
$company = if ($Company) { $Company } elseif ($Organization) { $Organization } else { $org }
Write-Note 'Administrators add everyone else in the console. An existing person is made an administrator.'
$more = Read-Answer 'Other administrators: emails separated by commas, or Enter for none' '' "^($email(\s*,\s*$email)*)?$" 'Enter email addresses separated by commas, or nothing.'
$admins = @($admin)
foreach ($who in $more.Split(',').Trim()) { if ($who -and $admins -notcontains $who) { $admins += $who } }
$certNames = @{}
foreach ($who in $admins) { $certNames[$who] = $who }
$adminCerts = [ordered]@{}
if ($pkiHere) {
  $fetched = Join-Path ([IO.Path]::GetTempPath()) "rudrm-setup-$([Guid]::NewGuid().ToString('N'))"
  New-Item -ItemType Directory -Path $fetched | Out-Null
  foreach ($who in $admins) { $adminCerts[$who] = Get-PortalCertificate $who.ToLowerInvariant() $fetched }
} elseif ($source -eq 'pki') {
  Write-Note 'Each administrator needs their certificate from the portal first: the .crt, never the .p12 or a key.'
  foreach ($who in $admins) {
    $kept = Join-Path $pki "admins/$who.crt"
    $adminCerts[$who] = Read-Path "$who's .crt file" $(if (Test-Path -LiteralPath $kept) { $kept } else { '' }) @('')
  }
}

# --- 3. Key backend --------------------------------------------------------------------------

Write-Step 'Key storage'
$provider = Read-Choice 'Where should the content-encryption and license-signing keys live?' @(
  @('openbao', 'OpenBao (recommended): keys never leave the key server. MPL 2.0'),
  @('kmip', 'Eviden KMS: the same over KMIP. BSL 1.1, free in production up to 2 vCPUs')
  # Not offered: a key file on the server is readable by whoever takes the server (threat model T-11).
  # @('file', 'A key file on this server. For trials only')
) $(if ($current['KMS_PROVIDER'] -in 'openbao', 'kmip') { $current['KMS_PROVIDER'] } else { 'openbao' })
if ($current['KMS_PROVIDER'] -eq 'file') {
  Write-Note 'This server used a key file. Once it is running, run npm run kms:rewrap in the server container to move existing keys.'
}
# The Compose profile (a group of optional services) that each key backend needs.
$keyProfile = @{ openbao = 'openbao'; kmip = 'kms'; file = '' }

# --- 4. Settings -----------------------------------------------------------------------------

Write-Step 'Settings'
$public = $source -eq 'pki' -and (Read-YesNo 'Should other computers be able to reach this server?' ($current['PROXY_BIND'] -ne '127.0.0.1' -and ($current['PROXY_BIND'] -or -not $existing)))
$bind = if (-not $public) { '127.0.0.1' } elseif ($current['PROXY_BIND'] -and $current['PROXY_BIND'] -ne '127.0.0.1') { $current['PROXY_BIND'] } else { '0.0.0.0' }
$oldPort = if ($current['PROXY_HOST_PORT']) { $current['PROXY_HOST_PORT'] } else { '443' }
for ($i = 0; ; $i++) {
  $port = Read-Answer 'HTTPS port' $oldPort '^([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$' 'Enter a port from 1 to 65535.'
  if (($existing -and $port -eq $oldPort) -or -not (Test-TcpPort $port)) { break }
  if ($i -ge 4) { throw "Port $port is in use." }
  Write-Problem "Something on this machine already uses port $port."
}
$url = "https://$domain$(if ($port -ne '443') { ":$port" })"

Write-Note 'Container data (database, content objects, certificates, caches) goes in one folder, one subdirectory per service. Relative paths are next to the Compose files in deploy/.'
$newDataDir = (Read-Answer 'Data folder' $dataDirSetting '^[^=\s][^=\r\n]*$' 'Enter a folder path (no = sign), or Enter for the default.').TrimEnd('/', '\')
if (-not $newDataDir) { $newDataDir = $dataDirSetting }
if ($newDataDir -ne $dataDirSetting) {
  if ($existing) {
    Write-Problem "This instance's data is in $dataDirSetting. A different folder starts empty there: the database and content stay behind in the old folder (nothing is moved or deleted)."
    if (-not (Read-YesNo 'Use the new folder anyway?' $false)) { throw 'Stopped. Nothing was changed.' }
  }
  $dataDirSetting = $newDataDir
  $dataDir = Resolve-DeployPath $dataDirSetting
}

# OpenBao's unseal key lives apart from the data, or a copy of the data folder would open itself.
$usesOpenbao = $provider -eq 'openbao' -or ($existing -and $current['KMS_PROVIDER'] -eq 'openbao')
$keysDirSetting = if ($env:RUDRM_KEYS_DIR) { $env:RUDRM_KEYS_DIR } elseif ($current['RUDRM_KEYS_DIR']) { $current['RUDRM_KEYS_DIR'] } else { './keys' }
$keysDir = Resolve-DeployPath $keysDirSetting
$moveSeal = $false
# An HSM for OpenBao's unseal key: '' (a key file), 'softhsm' (simulated) or 'external'.
$hsmMode = "$($current['HSM_MODE'])"
$hsm = [ordered]@{}
$hsmPin = ''
$newRotator = $usesOpenbao -and (-not $current['OPENBAO_DB_PASSWORD'] -or $current['OPENBAO_DB_PASSWORD'] -match '^drm(-|$)')
if ($usesOpenbao) {
  Write-Note 'OpenBao unseals itself at start with a key file. Keep it off the disk or backup that holds the data folder: whoever has both can open everything, and without the key nobody can.'
  for ($i = 0; ; $i++) {
    $keysDirSetting = (Read-Answer 'Folder for OpenBao''s keys' $keysDirSetting '^[^=\s][^=\r\n]*$' 'Enter a folder path (no = sign), or Enter for the default.').TrimEnd('/', '\')
    $keysDir = Resolve-DeployPath $keysDirSetting
    # Compare with a slash at the end, or "data2" would seem to lie inside "data".
    $a = $keysDir.Replace('\', '/').TrimEnd('/') + '/'; $b = $dataDir.Replace('\', '/').TrimEnd('/') + '/'
    if (-not $a.StartsWith($b, [StringComparison]::OrdinalIgnoreCase) -and -not $b.StartsWith($a, [StringComparison]::OrdinalIgnoreCase)) { break }
    if ($i -ge 4) { throw 'The keys folder must be outside the data folder.' }
    Write-Problem 'The keys folder and the data folder must not contain each other.'
  }
  # OpenBao can't move to or from an HSM here, so it is asked for a new instance only, and then kept.
  $hasStore = Test-Path -LiteralPath (Join-Path $dataDir 'openbao_data/vault.db')
  if (-not $existing -and -not $hasStore) {
    $hsmMode = Read-Choice 'What should hold the key that unseals OpenBao? This can''t be changed later.' @(
      @('', 'A key file in the keys folder'),
      @('softhsm', 'A simulated HSM (SoftHSM2), to try out an HSM setup. Software: it protects no better than the key file'),
      @('external', 'A hardware or network HSM, through its PKCS#11 library')
    ) $hsmMode
    if ($hsmMode -eq 'external') {
      Write-Note 'Before going on: install nothing here, but have the HSM''s Linux x86-64 client files in one folder (its PKCS#11 library, their configuration and certificates, and an hsm.env file of VAR=value lines if the library needs environment variables), and make an AES-256 key on the HSM.'
      $folder = (Read-Answer 'Folder with the HSM client files' "$($current['HSM_VENDOR_DIR'])" '^[^=\r\n]+$' 'Enter a folder path (no = sign).').Trim('"')
      $folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($folder)
      if (-not (Test-Path -LiteralPath $folder -PathType Container)) { throw "No folder $folder." }
      $hsm.HSM_VENDOR_DIR = $folder.Replace('\', '/')
      $lib = Read-Answer 'PKCS#11 library file, as a path inside that folder' '' '^[^=\\\r\n"$]+\.so[.\d]*$' 'Enter the .so file, with / between folders.'
      if (-not (Test-Path -LiteralPath (Join-Path $hsm.HSM_VENDOR_DIR $lib) -PathType Leaf)) { throw "No $lib in $($hsm.HSM_VENDOR_DIR)." }
      $hsm.HSM_LIB = "/hsm/$($lib.TrimStart('/'))"
      $label = '^[A-Za-z0-9][A-Za-z0-9 ._-]*$'
      $hsm.HSM_TOKEN_LABEL = Read-Answer 'Token (partition) label' "$($current['HSM_TOKEN_LABEL'])" $label 'Letters, digits, space, . _ -'
      $hsm.HSM_KEY_LABEL = Read-Answer 'Label of the unseal key on it' 'rudrm-unseal' $label 'Letters, digits, space, . _ -'
      $hsm.HSM_MECHANISM = Read-Choice 'Which kind of key is it?' @(
        @('CKM_AES_GCM', 'AES-256 (recommended)'), @('CKM_RSA_PKCS_OAEP', 'RSA, used with OAEP')
      ) 'CKM_AES_GCM'
      Write-Note 'Check the PIN: several wrong ones lock an HSM partition.'
      $secure = Read-Host 'PIN of that token' -AsSecureString
      $hsmPin = [Net.NetworkCredential]::new('', $secure).Password
      if (-not $hsmPin) { throw 'The HSM needs its PIN.' }
    }
  } else {
    $holder = switch ($hsmMode) { 'softhsm' { 'a simulated HSM (SoftHSM2)' } 'external' { 'an external HSM' } default { 'a key file' } }
    Write-Note "OpenBao's unseal key is held in $holder. That was chosen when this instance was created and can't be changed (for a fresh one: reset.ps1)."
  }
  # Before 2026-12-23 the unseal key was kept in the data folder; openbao-init moves it once.
  $moveSeal = Test-Path -LiteralPath (Join-Path $dataDir 'openbao_init/init.json')
  if (-not $moveSeal -and $hasStore) {
    $keyFile = if ($hsmMode) { 'openbao/hsm/pin' } else { 'openbao/unseal/unseal.key' }
    if (-not (Test-Path -LiteralPath (Join-Path $keysDir $keyFile))) {
      throw "OpenBao's data is in $dataDir, but $keyFile is not in $keysDir. Give the folder that has it, or move the old keys folder there first."
    }
    if (($buildPki -or $newRotator) -and -not (Test-Path -LiteralPath (Join-Path $keysDir 'openbao/recovery/recovery.key'))) {
      throw "This changes OpenBao's settings (new certificates, or the daily database password), which needs its recovery key. Put recovery.key back in $(Join-Path $keysDir 'openbao/recovery') and run this again."
    }
  }
}

$oldProfiles = @("$($current['COMPOSE_PROFILES'])".Split(',') | Where-Object { $_ })
$logs = Read-YesNo 'Run OpenSearch for logs, audit search, metrics and alerts? (about 2.5 GB more memory)' ($oldProfiles -contains 'opensearch')
$monitoring = Read-YesNo 'Run Prometheus and Grafana for metrics percentiles, Postgres metrics and alerts too? (about 900 MB more)' ($oldProfiles -contains 'monitoring')
$grafanaPort = if ($current['GRAFANA_HOST_PORT']) { [int]$current['GRAFANA_HOST_PORT'] } else { 3300 }
if ($monitoring) { $grafanaPort = Get-AllowedPort $grafanaPort 'Grafana' }
$dashboardsPort = if ($current['OPENSEARCH_DASHBOARDS_HOST_PORT']) { [int]$current['OPENSEARCH_DASHBOARDS_HOST_PORT'] } else { 5601 }
if ($logs) { $dashboardsPort = Get-AllowedPort $dashboardsPort 'OpenSearch Dashboards' }

$sampleOwner = ''
if (Read-YesNo 'Offer an "Add sample content" button on "Shared with me"?' ($current['SAMPLE_CONTENT_BUTTON'] -eq '1')) {
  $sampleOwner = Read-Answer 'Account whose items it sends (post the samples as this person, see deploy/demo/README.md)' $current['DEMO_SAMPLE_OWNER'] "^$email$" 'Enter an email address.'
}

$attestation = Read-Choice 'Which PCs may use the Office add-ins and the protected viewer (Tier E)?' @(
  @('require', 'Only a PC with a verified TPM that booted safely, or one an administrator exempts (recommended)'),
  @('report', 'A verified TPM gets in by itself; boot problems are recorded but not refused'),
  @('off', 'An administrator approves every PC (TPMs are not checked)')
) $(if ($current['DEVICE_ATTESTATION']) { $current['DEVICE_ATTESTATION'] } else { 'require' })
if ($attestation -ne 'off') {
  Write-Note 'A verified TPM proves a real PC, not one of yours: any PC that can reach this server can enroll. People still need their own certificate to open anything.'
}
$requireTpm = Read-YesNo 'Refuse PCs without a TPM key, unless an administrator approved them that way? (recommended for real use)' ($current['DEVICE_REQUIRE_TPM'] -ne '0')

# --- 6 (questions). MSI ----------------------------------------------------------------------

$buildMsi = $false
if ($onWindows) {
  Write-Step 'Windows installer (MSI)'
  Write-Note "Installs the agent, the Office add-ins and browser settings on people's PCs, preset for $url."
  $buildMsi = Read-YesNo 'Build it?' $true
}
if ($buildMsi) {
  $wix = Join-Path $env:USERPROFILE '.dotnet\tools\wix.exe'                       # the paths build-msi.ps1 uses
  $vs = 'C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild'
  while ($true) {
    $missing = @()
    if (-not (Test-Command cargo)) { $missing += 'Rust:                      winget install Rustlang.Rustup   (then open a new terminal)' }
    if (-not (Test-Path "$vs\Current\Bin\MSBuild.exe")) { $missing += 'Visual Studio 2026 Community, with "Desktop development with C++" and "Office/SharePoint development"' }
    elseif (-not (Test-Path "$vs\Microsoft\VisualStudio\v18.0\OfficeTools")) { $missing += 'Visual Studio workload:    "Office/SharePoint development" (Visual Studio Installer > Modify)' }
    if (-not (Test-Path $wix)) { $missing += 'WiX 7:                     dotnet tool install --global wix' }
    elseif (-not ((& $wix extension list -g) -match 'WixToolset\.UI\.wixext')) { $missing += 'WiX UI extension:          wix extension add -g WixToolset.UI.wixext/7.0.1' }
    if (-not $missing.Count) { break }
    Write-Problem 'The MSI build needs these first:'
    $missing | ForEach-Object { Write-Host "     $_" }
    if (-not (Read-YesNo 'Check again? (n sets up the server without an MSI)' $false)) { $buildMsi = $false; break }
  }
}
if ($buildMsi) {
  Write-Note 'WiX 7 is under the Open Source Maintenance Fee EULA: https://wixtoolset.org/osmf/ (companies may owe a fee).'
  if (-not (Read-YesNo 'Do you accept that EULA?' $false)) {
    Write-Problem 'WiX will not build without it, so no MSI this time.'
    $buildMsi = $false
  }
}
if ($buildMsi) {
  $msiVersion = Read-Answer 'MSI version (raise it for every build you hand out, or Windows will not upgrade)' '1.0.0' $versionPattern 'Enter three numbers, such as 1.0.0.'
  $thumbprint = Read-SigningThumbprint
}

# --- Server images ---------------------------------------------------------------------------

# Pulling is offered only when the registry's name for an image means exactly the source here.
. (Join-Path $repo 'deploy/images.ps1')
$registry = if ($isGit) { Get-RudrmRegistry $repo } else { '' }
$imageSource = 'build'
$pushImages = $false
if ($registry -and (Test-RudrmSourceClean $repo)) {
  Write-Step 'Server images'
  $registryHost = $registry.Split('/')[0]
  Write-Note "Whoever can write packages on $registryHost decides what runs here. Pulling private packages needs 'docker login $registryHost' once."
  $imageSource = Read-Choice 'Where should the server images come from?' @(
    @('build', 'Build them from this source'),
    @('ci', "Pull the ones CI built and tested ($registry)"),
    @('dev', 'Pull -dev ones, pushed by a person with setup.ps1 (not tested by CI)')
  ) 'build'
  if ($imageSource -eq 'build') { $pushImages = Read-YesNo 'Also push them to the registry, as -dev images?' $true }
  if ($pushImages) {
    # Now, while someone is answering questions. Docker asks and keeps the credentials itself, and asks
    # nothing when it already has them.
    Write-Note "Signing in to $registryHost. The password is an access token with write access to packages."
    docker login $registryHost
    if ($LASTEXITCODE -ne 0) {
      Write-Problem "Could not sign in to $registryHost, so the images will be built but not pushed."
      $pushImages = $false
    }
  }
} elseif ($registry) {
  Write-Note 'Server images are built here: their source has changes that are not committed.'
}

# --- Summary ---------------------------------------------------------------------------------

Write-Step 'Summary'
$providerText = @{ openbao = 'OpenBao'; kmip = 'Eviden KMS'; file = 'key file (trial only)' }
Write-Host "   Address         $url ($(if ($public) { 'reachable from other computers' } else { 'this computer only' }))"
Write-Host "   Certificates    $(if ($source -eq 'test') { "a test PKI in pki/$pkiName/web" } else { "$pkiUrl, root $pkiRoot" })"
if ($demoDomain) { Write-Host "   Open to         anyone with a certificate for an address in $demoDomain" }
if ($sampleOwner) { Write-Host "   Sample button   sends the items of $sampleOwner" }
Write-Host "   Post-quantum    $(if ($buildPki) { "build pki/$pkiName for $org" } else { "keep pki/$pkiName ($org)" })"
Write-Host "   Company         $company"
Write-Host "   Data            $dataDirSetting$(if (-not [IO.Path]::IsPathRooted($dataDirSetting)) { " ($dataDir)" })"
Write-Host "   Administrators  $($admins -join ', ')"
Write-Host "   Keys            $($providerText[$provider])$(if ($existing -and $current['KMS_PROVIDER'] -and $current['KMS_PROVIDER'] -ne $provider) { ", moving existing content keys from $($providerText[$current['KMS_PROVIDER']])" })"
if ($usesOpenbao) { Write-Host "   Unseal key      $(switch ($hsmMode) { 'softhsm' { "simulated HSM (SoftHSM2), its token in $keysDir" } 'external' { "hardware HSM, its PIN in $keysDir" } default { $keysDir } })$(if ($moveSeal) { ' (moved out of the data folder)' })" }
Write-Host "   Logs            $(if ($logs) { 'OpenSearch' } else { 'container logs only' })"
Write-Host "   Monitoring      $(if ($monitoring) { "Prometheus + Grafana (127.0.0.1:$grafanaPort)" } else { 'not running' })"
Write-Host "   Tier E          TPM $(if ($requireTpm) { 'required' } else { 'optional' }), attestation $attestation"
Write-Host "   MSI             $(if ($buildMsi) { "version $msiVersion" } else { 'no' })"
if ($existing) { Write-Host '   The running instance will be offline for a few minutes.' }
if (-not (Read-YesNo 'Go ahead?' $true)) { Write-Host 'Stopped. Nothing was changed.'; exit 1 }

# --- Write settings --------------------------------------------------------------------------

if ($pkiHere) {
  Write-Step "Issue the web server's certificate and the admin tools'"
  # Into a new folder first, so that a refusal leaves the current ones in place.
  $newTls = Join-Path $deploy 'tls/new'
  if (Test-Path -LiteralPath $newTls) { Remove-Item -LiteralPath $newTls -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $newTls | Out-Null
  # Before the keys are written, so they are never readable by others.
  Protect-Private $tls
  Protect-Private $newTls
  Invoke-Pki 'cert', 'service', $domain, '--out', $newTls
  Assert-Native "Issuing the certificate for $domain"
  Invoke-Pki 'cert', 'service', 'logs.rudrm.internal', 'logs.localhost', '--out', $newTls
  Assert-Native 'Issuing the certificate for the admin tools'
  foreach ($kind in 'crt', 'key') {
    Move-Item -LiteralPath (Join-Path $newTls "$domain.$kind") -Destination (Join-Path $tls "server.$kind") -Force
    Move-Item -LiteralPath (Join-Path $newTls "logs.rudrm.internal.$kind") -Destination (Join-Path $tls "admin.$kind") -Force
  }
  Remove-Item -LiteralPath $newTls
}

Write-Step 'Write settings'
# The committed server/.env is encrypted with the maintainers' key. Without that key, use the
# plain template, whose values match the Compose services.
$serverEnv = Join-Path $server '.env'
$serverKeys = Join-Path $server '.env.keys'
if (-not (Test-Path $serverKeys)) { [IO.File]::WriteAllText($serverKeys, '') }   # Compose requires the file
$hasKey = [IO.File]::ReadAllText($serverKeys) -match 'DOTENV_PRIVATE_KEY'
if (-not (Test-Path $serverEnv) -or ([IO.File]::ReadAllText($serverEnv) -match 'encrypted:' -and -not $hasKey)) {
  Copy-Item (Join-Path $server '.env.example') $serverEnv -Force
  if ($isGit) { git -C $repo update-index --skip-worktree server/.env }          # never commit the plain copy
  Write-Host 'server/.env: created from .env.example'
} else { Write-Host 'server/.env: kept' }

if (-not (Test-Path $envFile)) {
  Copy-Item (Join-Path $deploy $(@{ openbao = 'local-openbao.env'; kmip = 'local-kms.env'; file = 'local.env' }[$provider])) $envFile
}
# While keys move from one key server to another both must run, so the old one stays in the
# profiles until the move has succeeded. A rerun after a failure picks up from there.
$finalProfiles = @(@($keyProfile[$provider], $(if ($logs) { 'opensearch' }), $(if ($monitoring) { 'monitoring' })) | Where-Object { $_ })
$oldKeyProfiles = @()
if ($existing) {
  $oldKeyProfiles = @(@($oldProfiles) + @($(if ($current['KMS_PROVIDER']) { $keyProfile[$current['KMS_PROVIDER']] })) |
    Where-Object { $_ -in 'openbao', 'kms' -and $_ -ne $keyProfile[$provider] } | Select-Object -Unique)
}
$serverTls = if ($source -eq 'test') { "../pki/$pkiName/web/server" } else { $tls.Replace('\', '/') }
# Everything the answers decide in deploy/.env. Set-EnvFile writes it at the end of this part.
# The test PKI's CA names carry the organization too, where testkit takes it; else they keep "RUDRM".
$testkitOrg = ''
if ($source -eq 'test' -and $org -notin 'RUDRM', 'RUDRM Test') {   # the default names stay
  if ($org -match '^[A-Za-z0-9]([A-Za-z0-9 ._-]{0,22})$' -and $org -notmatch ' $') { $testkitOrg = $org }
  else { Write-Note "The browser certificates will say RUDRM: '$org' is longer than 23 characters or has characters other than letters, digits, spaces and . _ -" }
}
$settings = [ordered]@{
  PKI_DIR                = "../pki/$pkiName"
  TESTKIT_SERVER_NAME    = $(if ($source -eq 'test') { $domain } else { '' })
  TESTKIT_ORG            = $testkitOrg
  CLASSICAL_TRUST_DIR    = "../pki/$pkiName/$trustDir"
  SERVER_TLS_DIR         = $serverTls
  PROXY_TLS_DIR          = $serverTls
  PKI_URL                = $(if ($source -eq 'pki') { $pkiUrl } else { '' })
  PKI_ROOT_SHA256        = $(if ($source -eq 'pki') { $pkiRoot } else { '' })
  PKI_PORTAL_URL         = $(if ($source -eq 'pki') { $portalUrl } else { '' })
  PKI_REPO               = $(if ($pkiHere) { $pkiRepo.Replace('\', '/') } else { "$($current['PKI_REPO'])" })
  PKI_UID                = $(if ($onWindows) { '1000' } else { "$(id -u)" })
  PKI_GID                = $(if ($onWindows) { '1000' } else { "$(id -g)" })
  DRM_DATA_DIR           = $dataDirSetting
  COMPOSE_FILE           = "docker-compose.yml,docker-compose.pki-local.yml$(if (($(if ($env:LICENSE_SIGNER) { $env:LICENSE_SIGNER } elseif ($current['LICENSE_SIGNER']) { $current['LICENSE_SIGNER'] } else { $provider })) -ne 'file') { ',docker-compose.pki-local-keyserver.yml' })$(if ($source -eq 'pki') { ',docker-compose.trust-sync.yml' })$(if ($usesOpenbao -and $hsmMode) { ',docker-compose.hsm.yml' })"
  COMPOSE_PATH_SEPARATOR = ','
  COMPOSE_PROFILES       = ($finalProfiles + $oldKeyProfiles) -join ','
  KMS_PROVIDER           = $provider
  PROXY_BIND             = $bind
  PROXY_HOST_PORT        = $port
  DEVICE_REQUIRE_TPM     = $(if ($requireTpm) { '1' } else { '0' })
  DEVICE_ATTESTATION     = $attestation
  GRAFANA_HOST_PORT      = $grafanaPort
  OPENSEARCH_DASHBOARDS_HOST_PORT = $dashboardsPort
}
if ($usesOpenbao) {
  $settings['RUDRM_KEYS_DIR'] = $keysDirSetting
  # Our own subfolder, never the folder chosen.
  $private = Join-Path $keysDir 'openbao'
  if (-not (Test-Path -LiteralPath $private)) { New-Item -ItemType Directory -Force -Path $private | Out-Null }
  Protect-Private $private
  # Written also when empty, so that an abandoned run leaves no choice behind.
  $settings['HSM_MODE'] = $hsmMode
  foreach ($name in $hsm.Keys) { $settings[$name] = $hsm[$name] }
  if ($hsmPin) {
    # In the keys folder, not deploy/.env.
    $hsmKeys = Join-Path $private 'hsm'
    New-Item -ItemType Directory -Force -Path $hsmKeys | Out-Null
    [IO.File]::WriteAllText((Join-Path $hsmKeys 'pin'), $hsmPin)
  }
}
if ($pkiHere) { $settings['DEMO_ENROLL_DOMAIN'] = $demoDomain }
$settings['SAMPLE_CONTENT_BUTTON'] = if ($sampleOwner) { '1' } else { '' }
# Kept when the button is off: demo enrollment uses it too.
if ($sampleOwner) { $settings['DEMO_SAMPLE_OWNER'] = $sampleOwner }
if ($env:COMPOSE_PROJECT_NAME) { $settings['COMPOSE_PROJECT_NAME'] = $env:COMPOSE_PROJECT_NAME }
# Database and object store passwords. $current is deploy/.env as it was before this run, so an
# instance from before they were generated gets new ones too: the init jobs apply them at start.
foreach ($name in 'POSTGRES_PASSWORD', 'AUDIT_DB_PASSWORD', 'METRICS_DB_PASSWORD', 'RUSTFS_ROOT_PASSWORD', 'S3_SECRET_KEY', 'APP_DB_PASSWORD') {
  if (-not $current[$name] -or $current[$name] -match '^drm(-|$)') { $settings[$name] = New-Secret 32 }
}
# With OpenBao, the server uses a limited account whose password OpenBao changes daily.
if ($newRotator) { $settings['OPENBAO_DB_PASSWORD'] = New-Secret 32 }
$settings['SERVER_DATABASE_URL'] = if ($provider -eq 'openbao') { 'postgresql://rudrm_app@postgres:5432/drm' } else { '' }
# With OpenBao the server gets its database password from there, not from a file.
$settings['SERVER_DATABASE_PASSWORD_FILE'] = if ($provider -eq 'openbao') { '' } else { '/run/secrets/app_db_password' }
# A published default is no password of the person's own, wherever it was read from: an empty store
# gets a new one, and one that already took it is warned about at every run.
$published = @{ OPENSEARCH_ADMIN_PASSWORD = 'Rudrm-Dev-2026'; VECTOR_OPENSEARCH_PASSWORD = 'Rudrm-Ship-2026'
  AUDIT_SHIP_TOKEN = 'rudrm-dev-audit'; GRAFANA_ADMIN_PASSWORD = 'rudrm-dev' }
foreach ($name in $published.Keys) { if ($current[$name] -ceq $published[$name]) { $current[$name] = '' } }

# OpenSearch takes its admin password only when its data directory is first created.
if ($logs -and -not (Test-DataPopulated 'opensearch_data')) {
  foreach ($name in 'OPENSEARCH_ADMIN_PASSWORD', 'VECTOR_OPENSEARCH_PASSWORD', 'AUDIT_SHIP_TOKEN') {
    # OpenSearch exits on a password without all four kinds of character, and takes the stack down with it.
    $weak = $name -like '*_PASSWORD' -and $current[$name] -and
      $current[$name] -cnotmatch '^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,}$'
    if ($weak) { Write-Problem "OpenSearch would refuse $name (it needs 8 or more characters with upper case, lower case, a digit and a symbol), so a new one is generated. It is in the secrets folder." }
    if ($weak -or -not $current[$name]) { $settings[$name] = New-Secret }
  }
} elseif ($logs -and $current['OPENSEARCH_ADMIN_PASSWORD'] -in $null, '', 'Rudrm-Dev-2026') {
  Write-Problem "OpenSearch still has the published default admin password. Only this computer can reach its login page. To get new passwords, delete the directory $(Join-Path $dataDir 'opensearch_data') (this loses the stored logs, not the audit log in the database) and run setup again."
}
# Grafana likewise takes its admin password only when its data directory is first created.
if ($monitoring -and -not (Test-DataPopulated 'grafana_data') -and -not $current['GRAFANA_ADMIN_PASSWORD']) {
  $settings['GRAFANA_ADMIN_PASSWORD'] = New-Secret
} elseif ($monitoring -and -not $current['GRAFANA_ADMIN_PASSWORD']) {
  Write-Problem "Grafana still has the published default admin password (rudrm-dev). Only this computer can reach it. To change it, delete the directory $(Join-Path $dataDir 'grafana_data') (this loses Grafana's own settings, not metrics: Prometheus keeps them) and run setup again."
}
foreach ($name in @($EnvSettings.Keys)) { if (-not $settings.Contains($name)) { $settings[$name] = $current[$name] } }

# The password files. One with no value yet gets a random one, unless its store already took the
# published default when it was first made. OpenBao's stays empty without OpenBao.
if (-not $secretsSetting) { $secretsSetting = "$($keysDirSetting.TrimEnd('/', '\'))/secrets" }
$secretsDir = Resolve-DeployPath $secretsSetting
New-Item -ItemType Directory -Force -Path $secretsDir | Out-Null
Protect-Private $secretsDir
foreach ($name in $passwordNames) {
  $value = if ($settings.Contains($name)) { $settings[$name] } else { $current[$name] }
  if (-not $value -and $name -ne 'OPENBAO_DB_PASSWORD') {
    $value = if ($name -eq 'OPENSEARCH_ADMIN_PASSWORD' -and (Test-DataPopulated 'opensearch_data')) { 'Rudrm-Dev-2026' }
      elseif ($name -eq 'GRAFANA_ADMIN_PASSWORD' -and (Test-DataPopulated 'grafana_data')) { 'rudrm-dev' }
      else { New-Secret 32 }
  }
  [IO.File]::WriteAllText((Join-Path $secretsDir $name.ToLowerInvariant()), "$value")
  $settings.Remove($name)
}
# The folder keeps other users out. Inside it the files must be readable by the containers' own
# users, who reach them through the mount, not through the folder.
if (-not $onWindows) {
  chmod 700 $secretsDir
  foreach ($name in $passwordNames) { chmod 644 (Join-Path $secretsDir $name.ToLowerInvariant()) }
}
$settings['RUDRM_SECRETS_DIR'] = $secretsSetting

Protect-Private $envFile
Set-EnvFile $envFile $settings
# Passwords from before they had files, and the scenario file's comment about them.
$kept = [IO.File]::ReadAllLines($envFile) | Where-Object { $_ -notmatch "^\s*($($passwordNames -join '|'))=" }
[IO.File]::WriteAllText($envFile, (($kept -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
Write-Host 'deploy/.env: written'

# Docker makes a missing data folder as root, and these services run as other users.
if (-not $onWindows) {
  New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
  docker run --rm -v "${dataDir}:/d" alpine sh -c 'cd /d && mkdir -p rustfs_data rustfs_logs prometheus_data grafana_data opensearch_data && chown 10001:10001 rustfs_data rustfs_logs && chown 65534:65534 prometheus_data && chown 472:472 grafana_data && chown 1000:1000 opensearch_data'
  Assert-Native "Setting the owners of the data folders in $dataDir"
}

# Docker Compose looks for its files in the current folder. "finally" at the end goes back, also
# after an error.
Push-Location $deploy
try {
  # --- 5. Build and start ----------------------------------------------------------------------

  $pulled = $false
  if ($imageSource -ne 'build') {
    Write-Step 'Pull the server images'
    $pulled = Get-RudrmImages $repo $registry $(if ($imageSource -eq 'dev') { '-dev' } else { '' })
    if (-not $pulled) {
      Write-Problem 'The registry has no image for this source (or refused; see above), so they are built here instead.'
    }
  }
  if (-not $pulled) {
    Write-Step 'Build the server image'
    docker compose build
    Assert-Native 'docker compose build'
    if ($pushImages) {
      Write-Step 'Push the images as -dev'
      # A failed push doesn't stop setup: the images it needs are already here.
      try { Publish-RudrmImages $repo $registry } catch { Write-Problem "$_" }
    }
  }

  if ($existing) {
    Write-Step 'Stop the running instance (data is kept)'
    docker compose --profile '*' down
    Assert-Native 'docker compose down'
    # Only a cache of the image's packages; an old one would hide packages the new image added.
    # Removed through a container: the containers wrote the files as root.
    foreach ($v in 'nuxt_node_modules', 'nuxt_mtls_node_modules') {
      $dir = Join-Path $dataDir $v
      if (Test-Path -LiteralPath $dir) {
        # Not "rm /cache/*": that keeps .rudrm-lock, and the container would then skip npm ci.
        docker run --rm -v "${dir}:/cache" alpine find /cache -mindepth 1 -delete
        Assert-Native "Clearing the package cache $dir"
      }
    }
  }

  # A way back while the seal moves; deleted once content opens after a restart. A copy left by a
  # run that failed is the good one, so it is kept.
  $sealBackup = Join-Path $dataDir 'openbao_before_move'
  # The folder is made here and restricted first; the container only empties and fills it. A copy
  # kept from an earlier run is restricted too.
  if ($moveSeal) {
    New-Item -ItemType Directory -Force -Path $sealBackup | Out-Null
    Protect-Private $sealBackup
  }
  if ($moveSeal -and -not (Test-Path -LiteralPath (Join-Path $sealBackup 'complete'))) {
    docker run --rm -v "${dataDir}:/d" alpine sh -c 'find /d/openbao_before_move -mindepth 1 -delete && cp -a /d/openbao_data /d/openbao_init /d/openbao_before_move/ && touch /d/openbao_before_move/complete'
    Assert-Native 'Copying OpenBao''s data before the change'
  }

  # Before the keys are made, so that they are never readable by others.
  if ($onWindows) {
    New-Item -ItemType Directory -Force -Path $pki | Out-Null
    Protect-Private $pki
  } else {
    # Through a container: an earlier run that failed leaves the folder owned by root.
    docker run --rm -v "$(Join-Path $repo 'pki'):/pki" --entrypoint sh alpine/openssl:latest -c 'mkdir -p "$2" && chown "$1" "$2" && chmod 700 "$2"' sh "$(id -u):$(id -g)" "/pki/$pkiName"
    Assert-Native 'Restricting who can read the PKI'
  }
  if ($buildPki) {
    Write-Step 'Build the post-quantum PKI'
    $caName = if ($org.Length -le 35) { $org } else { 'RUDRM' }   # "<name> PQ Intermediate CA" must fit in 64
    docker run --rm -v "$(Join-Path $repo 'pki'):/pki" -e HOME=/tmp -e "PKI_OUT_DIR=$pkiName" -e "PKI_ORG=$org" -e "PKI_CA_NAME=$caName" `
      -e "PKI_SERVER_NAME=$domain" -e PKI_SAMPLES=0 --entrypoint sh alpine/openssl:latest /pki/make-pki.sh
    Assert-Native 'make-pki.sh'
  }
  if ($attestation -ne 'off') {
    # Refresh the bundled TPM maker list from Microsoft. Not worth failing the whole setup:
    # make-pki.sh already seeded ek-ca from the committed snapshot, so this only matters
    # when that snapshot is stale for a very new chip.
    try { & (Join-Path $repo 'pki/tpm-makers.ps1') -Out $pkiName | Out-Host }
    catch { Write-Problem "Could not refresh the TPM makers' certificates: $($_.Exception.Message) The bundled list still applies; run pki/tpm-makers.ps1 -Out $pkiName to update it." }
  }

  # The containers write the PKI as root, and make-pki.sh leaves it readable by everyone, CA keys
  # included. Give it to this account alone; the containers run as root, so they still read it.
  if (-not $onWindows) {
    docker run --rm -v "$(Join-Path $repo 'pki'):/pki" --entrypoint sh alpine/openssl:latest -c 'chown -R "$1" "$2" && chmod -R go-rwx "$2"' sh "$(id -u):$(id -g)" "/pki/$pkiName"
    Assert-Native 'Restricting who can read the PKI'
  }

  # Made here, so that it belongs to the account the PKI's containers write it as.
  New-Item -ItemType Directory -Force -Path $trust | Out-Null
  if ($source -eq 'test') {
    Write-Step 'Make the test PKI'
    $env:TESTKIT_DIR = "../pki/$pkiName/web"
    if (-not (Test-Path (Join-Path $trust 'server/server.crt'))) {
      docker compose -f docker-compose.pki.yml run --rm --build testkit
      Assert-Native 'testkit'
    }
    # Checked on every run: a certificate from an earlier one may lack the name, because the testkit
    # predated it or the name has changed. Say so now, not at the first sign-in.
    $sans = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 (Join-Path $trust 'server/server.crt')).Extensions['2.5.29.17'].Format($false)
    if ($sans -notmatch "(DNS Name=|DNS:)$([regex]::Escape($domain))(,|$)") {
      throw "The test server certificate doesn't name $domain (its names: $sans). Delete pki/$pkiName/web, which makes new test certificates on the next run. If it was only just made, the testkit is too old for TESTKIT_SERVER_NAME: first set PKI_SOURCE to a newer checkout's images/pki, or move the pinned commit in deploy/docker-compose.pki.yml."
    }
    # The same for the organization in the CA names.
    $rootName = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 (Join-Path $trust 'root.crt')).GetNameInfo('SimpleName', $false)
    if ($testkitOrg -and $rootName -ne "TEST ONLY $testkitOrg Root CA") {
      Write-Problem "The test certificates say '$rootName', not $testkitOrg. Delete pki/$pkiName/web to make new ones on the next run (everyone's browser certificate changes). If they were only just made, the testkit is too old for TESTKIT_ORG: set PKI_SOURCE to a newer checkout's images/pki, or move the pinned commit in deploy/docker-compose.pki.yml."
    }
    # testkit names its sample people's files by first name (alice.p12) and everyone it adds later
    # by email. state/users/issued has one "serial email filename" line for each certificate.
    $issued = Join-Path $trust 'state/users/issued'
    foreach ($who in $admins) {
      if (Test-Path (Join-Path $trust "users/$who.p12")) { continue }
      $held = Get-Content -LiteralPath $issued -ErrorAction SilentlyContinue |
        ForEach-Object { , ($_ -split ' ') } |
        Where-Object { $_[1] -eq $who -and (Test-Path (Join-Path $trust "users/$($_[2]).p12")) } |
        Select-Object -Last 1
      if ($held) { $certNames[$who] = $held[2]; continue }
      docker compose -f docker-compose.pki.yml run --rm testkit testkit user add $who
      Assert-Native "testkit user add $who"
    }
    Remove-Item Env:TESTKIT_DIR
  } else {
    Write-Step 'Fetch the CA certificates and revocation lists'
    docker compose run --rm --build -T trust-sync trust-sync once
    Assert-Native 'trust-sync (check the PKI address and the root fingerprint)'
    New-Item -ItemType Directory -Force -Path (Join-Path $pki 'admins') | Out-Null
    foreach ($who in $admins) {
      $kept = Join-Path $pki "admins/$who.crt"
      if ($adminCerts[$who] -ne $kept) { Copy-Item -LiteralPath $adminCerts[$who] -Destination $kept -Force }
    }
  }

  # docker-compose.pki-local.yml hides this folder from the server, so it has to exist (testkit makes
  # it; a PKI without testkit has none).
  New-Item -ItemType Directory -Force -Path (Join-Path $pki 'web/state') | Out-Null

  Write-Step 'Start the server'
  docker compose up -d
  # OpenSearch also refuses passwords it finds easy to guess, by rules only it has. On a new store,
  # where changing the password costs nothing, take a generated one and start again.
  if ($LASTEXITCODE -ne 0 -and $logs -and -not (Test-DataPopulated 'opensearch_data') -and
    (docker compose logs --no-log-prefix --tail 5 opensearch 2>&1 | Select-String 'failed validation')) {
    Write-Problem "OpenSearch refused the admin password as too weak, so a generated one replaces it ($(Join-Path $secretsDir 'opensearch_admin_password')). Starting again."
    [IO.File]::WriteAllText((Join-Path $secretsDir 'opensearch_admin_password'), (New-Secret))
    docker compose up -d
  }
  Assert-Native 'docker compose up'

  # Asks the server who we are, through the front door, over the same hybrid key exchange a
  # browser uses. Run in the container: it has the CA, the certificate and a TLS stack that can.
  $probe = @'
import https from "node:https";
import { readFileSync } from "node:fs";
const { RUDRM_HOST: host, RUDRM_WHO: who, RUDRM_EMAIL: email } = process.env;
const id = who ? { cert: readFileSync(`/trust/users/${who}.crt`), key: readFileSync(`/trust/users/${who}.key`) } : {};
https.get({ host: "proxy", port: 443, servername: host, headers: { host }, path: "/api/session", timeout: 10000,
  ca: readFileSync("/trust/ca-bundle.pem"), ecdhCurve: "X25519MLKEM768", ...id }, (res) => {
  let body = "";
  res.on("data", (d) => (body += d)).on("end", () => {
    console.log(body);
    let session = {};
    try { session = JSON.parse(body); } catch {}
    process.exit(res.statusCode === 200 && (!who || (session.signedIn && session.isAdmin && session.email === email)) ? 0 : 1);
  });
}).on("timeout", () => process.exit(1)).on("error", (e) => { console.log(e.message); process.exit(1); });
'@
  Write-Host 'Waiting for the app to build itself (1-3 minutes, longer on a slow disk)' -NoNewline
  # Each round pipes the program above into Node in the server's container ("-" reads it from
  # there).
  $deadline = (Get-Date).AddMinutes(20)
  while ($true) {
    $said = $probe | docker compose exec -T -e "RUDRM_HOST=$domain" nuxt-mtls node --input-type=module -
    if ($LASTEXITCODE -eq 0) { break }
    $running = @(docker compose ps --status running --services) -contains 'nuxt-mtls'
    if (-not $running -or (Get-Date) -gt $deadline) {
      Write-Host ''
      docker compose logs --tail 40 nuxt-mtls
      throw "The server $(if ($running) { "did not answer in 20 minutes: $said" } else { 'stopped' }). Its log is above."
    }
    Write-Host '.' -NoNewline
    Start-Sleep -Seconds 5
  }
  Write-Host ' ready'

  Write-Step 'Create the database and the administrator'
  docker compose run --rm -T migrate
  Assert-Native 'Applying database migrations'
  foreach ($who in $admins) {
    $seedCert = if ($source -eq 'test') { "/trust/users/$($certNames[$who]).crt" } else { "/pki/admins/$who.crt" }
    docker compose exec -T -e "SEED_ADMIN_CERT=$seedCert" nuxt-mtls npm run db:seed
    Assert-Native 'db:seed'
  }

  if ($existing) {
    Write-Step 'Move content keys to the chosen key storage'
    docker compose exec -T nuxt-mtls npm run kms:rewrap
    Assert-Native 'kms:rewrap (both key stores are still running; run this script again once fixed)'
    if ($oldKeyProfiles.Count) {
      foreach ($p in $oldKeyProfiles) { docker compose --profile $p stop $p; Assert-Native "Stopping $p" }
      Set-EnvFile $envFile ([ordered]@{ COMPOSE_PROFILES = $finalProfiles -join ',' })
    }
  }

  if (Test-Path -LiteralPath $sealBackup) {   # whatever the key storage is now: it holds the old key
    Write-Step 'Check that content still opens without the old unseal key'
    if ($provider -eq 'openbao') {
      docker compose --profile openbao restart openbao
      Assert-Native 'Restarting OpenBao'
    }
    $check = @'
import { db } from "/app/server/db/index.ts";
import { segments } from "/app/server/db/schema.ts";
import { unwrapKey } from "/app/server/utils/kms.ts";
import { like } from "/app/node_modules/drizzle-orm/index.js";
const [row] = await db.select().from(segments).where(like(segments.wrappedDek, "openbao:%")).limit(1);
if (row) await unwrapKey(row.wrappedDek);
console.log(row ? "opened a stored content key" : "no content keys to check");
process.exit(0);
'@
    for ($i = 0; ; $i++) {
      $said = $check | docker compose exec -T nuxt-mtls node --input-type=module - 2>&1
      if ($LASTEXITCODE -eq 0) { break }
      if ($i -ge 12) { throw "Content does not open: $said. Its data from before the change is in $sealBackup." }
      Start-Sleep -Seconds 5
    }
    Write-Host $said
    docker run --rm -v "${dataDir}:/d" alpine rm -rf /d/openbao_before_move
    Assert-Native 'Deleting the copy with the old unseal key'
    Write-Problem 'Older backups of the data folder still contain the old unseal key. Delete them once you have a new backup.'
  }

  if (-not $usesOpenbao -and (Test-Path -LiteralPath (Join-Path $dataDir 'openbao_init/init.json'))) {
    Write-Problem "$dataDir still has an OpenBao store that this instance doesn't use, with its unseal key (openbao_init, openbao_data). Delete both folders if no backup or other instance needs them."
  }

  Write-Step 'Check it works'
  # Signing in needs a person's key, and only the test PKI's are here. Yours never leave their browsers.
  foreach ($who in $(if ($source -eq 'test') { $admins } else { @() })) {
    $said = $probe | docker compose exec -T -e "RUDRM_HOST=$domain" -e "RUDRM_WHO=$($certNames[$who])" -e "RUDRM_EMAIL=$who" nuxt-mtls node --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw "Signing in as $who failed: $said" }
    Write-Host "Signed in through the front door as $who (administrator)."
  }
  if (-not (Test-TcpPort $port)) { throw "Port $port doesn't answer on this machine: docker compose logs proxy" }
  Write-Host "Port $port answers on this machine."
} finally {
  Pop-Location
}

# --- 6. MSI ------------------------------------------------------------------------------------

$msi = $null
$msiError = ''
if ($buildMsi) {
  Write-Step 'Build the MSI'
  $here = Get-Location
  try {
    & $wix eula accept wix7
    Assert-Native 'wix eula accept'
    $msi = Build-Msi $thumbprint $org $company $msiVersion $url (Join-Path $trust 'ca-bundle.pem')
  } catch {
    # The server is up and unaffected, so finish the instructions before failing.
    $msiError = "$_"
    Write-Problem "The MSI was not built: $msiError"
  } finally { Set-Location $here }
}

# --- Finish ------------------------------------------------------------------------------------

# Whether this computer can turn the server's name into an address; if not, the steps below say so.
$resolves = $false
try { $resolves = @([Net.Dns]::GetHostAddresses($domain)).Count -gt 0 } catch { }

$rootCrt = Join-Path $trust 'root.crt'
if ($onWindows -and $source -eq 'test') {
  Write-Step 'This PC'
  Write-Note "Trusts this PKI's root certificate and adds $admin's certificate, for your Windows account only."
  if (Read-YesNo "Set up this PC's Chrome and Edge to sign in as ${admin}?" $false) {
    try {
      Write-Host 'Windows asks you to confirm the root certificate.'
      Import-Certificate -FilePath $rootCrt -CertStoreLocation Cert:\CurrentUser\Root | Out-Null
      Import-PfxCertificate -FilePath (Join-Path $trust "users/$($certNames[$admin]).p12") -CertStoreLocation Cert:\CurrentUser\My -Password (ConvertTo-SecureString 'drm-dev' -AsPlainText -Force) | Out-Null
      Write-Host 'Done. Restart the browser.'
    } catch { Write-Problem "Not imported: $_" }
  }
}

Write-Step 'RUDRM is running'
Write-Host "   Address         $url"
Write-Host "   Administrators  $($admins -join ', ')"
if ($source -eq 'test') { Write-Host "   Certificates    $(Join-Path $trust 'users') ($(@($admins | ForEach-Object { "$($certNames[$_]).p12" }) -join ', '), password drm-dev)" }
Write-Host "   Root to trust   $rootCrt"
if ($logs) { Write-Host "   Dashboards      http://127.0.0.1:$dashboardsPort (admin / the password in $(Join-Path $secretsDir 'opensearch_admin_password'))" }
if ($monitoring) { Write-Host "   Grafana         http://127.0.0.1:$grafanaPort (admin / the password in $(Join-Path $secretsDir 'grafana_admin_password'))" }
Write-Host "`nWindows installer (MSI):"
if ($msi) { Write-Host "   $($msi.FullName)" }
elseif ($msiError) { Write-Host '   Not built: see the error at the end.' }
else { Write-Host '   Not built. To build it on Windows, run setup again and answer yes to the MSI, or see site/install/msi-build.md.' }
Write-Host '   People need it only for the protected viewer (Tier E) and for Word, PowerPoint and Outlook.'

$keyDir = switch ($provider) { 'openbao' { Join-Path $dataDir 'openbao_data' } 'kmip' { Join-Path $dataDir 'kms_data' } default { Join-Path $repo 'server/.kms' } }
Write-Host "`nWhere the data is stored:"
Write-Host "   Data folder     $dataDir"
Write-Host "   Database        $(Join-Path $dataDir 'postgres_data')"
Write-Host "   Content         $(Join-Path $dataDir 'rustfs_data') (encrypted)"
Write-Host "   Master key      $keyDir"
if ($provider -eq 'openbao') { Write-Host "   Unseal key      $(Join-Path $keysDir 'openbao/unseal/unseal.key') (opens the master key)" }

$steps = @(
  if (-not $resolves) { "Make $domain resolve: add a DNS record, or this line to each PC's hosts file: <this server's IP>  $domain" }
  if ($public) { "Open TCP port $port in this machine's firewall, if it has one." }
  if ($source -eq 'test') {
    "Sign in as an administrator: trust the root certificate, import your .p12 (password drm-dev), then open $url (site/install/pki-clients.md)."
    "Add test people from deploy/:  `$env:TESTKIT_DIR='../pki/$pkiName/web'; docker compose -f docker-compose.pki.yml run --rm testkit testkit user add person@rudrm.test  then Admin > People > Add person, and enroll the .crt."
  } else {
    "Sign in as an administrator: open $url in the browser that holds your certificate from the portal."
    'Add people: invite them in the portal, then Admin > People > Add person, and enroll their .crt (site/configure/people.md).'
    "Renew the server's certificates weekly from cron: deploy/renew-certs.sh (site/install/front-door.md)."
  }
  'For Tier E or Office, install the MSI on their PCs, then approve any that wait in Admin > Devices (site/install/windows-msi.md).'
  'Protect something: New item, choose who can open it and what they may do. Read site/guide/limits.md before using valuable content.'
)
Write-Host "`nStart using RUDRM:"
for ($n = 0; $n -lt $steps.Count; $n++) { Write-Host "   $($n + 1). $($steps[$n])" }

Write-Host "`nKeep it safe:"
Write-Host "   - Back up the database and content in one place, and the $(if ($provider -eq 'openbao') { 'keys folder' } else { 'master key' }), pki/$pkiName and deploy/.env in another (site/maintain/backup.md). Losing the keys loses the content."
Write-Host "   - pki/$pkiName holds the post-quantum CA keys. For content that matters, read site/install/production-pki.md first."
if ($provider -eq 'openbao') {
  $recoveryKey = Join-Path $keysDir 'openbao/recovery/recovery.key'
  if (Test-Path -LiteralPath $recoveryKey) {
    Write-Host "   - Move $recoveryKey to offline storage. It gives full control of OpenBao while it runs; only a change to the certificates or a RUDRM upgrade may ask for it back."
  }
}
if ($msiError) { Write-Problem "The server is fine, but the MSI was not built: $msiError"; exit 1 }
exit 0
