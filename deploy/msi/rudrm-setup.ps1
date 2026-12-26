<#
.SYNOPSIS
  MSI custom-action helper: Configure / Unconfigure / DropPolicy, run as SYSTEM.
.DESCRIPTION
  Does what MSI tables cannot: parse a PEM CA bundle, copy it to
  %ProgramData%\RUDRM (the agent reads that copy), optionally trust its
  roots in the machine store, and write Chrome/Edge policy for the server
  origin. Everything it adds is recorded under HKLM\SOFTWARE\RUDRM\Agent,
  and removal/upgrade removes exactly that record - never a root or policy
  somebody else set. Configure first removes what a previous Configure
  recorded, so re-running it (upgrade, feature change) converges instead of
  stacking duplicate policy entries.

  Called by: the MSI's custom actions in Rudrm.wxs: RudrmConfigure (-Action Configure),
  RudrmUnconfigure and RudrmRollback (Unconfigure), and RudrmDropPolicy (DropPolicy). Exits 0 when
  done and 1 after a failure, with the reason in %ProgramData%\RUDRM\msi-setup.log.
.PARAMETER Action
  Configure (apply), Unconfigure (remove recorded entries), DropPolicy
  (remove browser policy only).
.PARAMETER Server
  https://host[:port] of the RUDRM server; reduced to an origin for policy.
.PARAMETER CaBundle
  PEM bundle file to copy/trust. Required for Configure with Office/Tier E.
.PARAMETER TrustCa
  "1" to add the bundle's roots to the machine store (recorded).
.PARAMETER WritePolicy
  "1" (default) to write browser policy; "0" writes none.
.PARAMETER TierE
  "1" when the TierE feature is selected (enables the extension's
  native-messaging host entries and the rudrm:// protocol allow-list).
.PARAMETER Office
  "1" when the Office feature is selected; only used to decide whether a missing TPM matters.
.PARAMETER ChromeId
.PARAMETER EdgeId
  Store extension IDs to force-install; empty means that browser gets none.
.PARAMETER Unpacked
  "1" when the dev extension is included: force-install is then skipped for
  its ID, which would make the browser refuse the unpacked copy.
.EXAMPLE
  (invoked by the MSI, not by hand) rudrm-setup.ps1 -Action Configure -Server https://drm.example.com -CaBundle C:\path\ca-bundle.pem -TrustCa 1
.NOTES
  Values arrive through an MSI command line, so quotes/backticks/control
  characters are refused up front; a bad value fails the install loudly.
#>
param(
  [Parameter(Mandatory)][ValidateSet("Configure", "Unconfigure", "DropPolicy")][string]$Action,
  [string]$Server = "",
  [string]$CaBundle = "",
  [string]$TrustCa = "",
  [string]$WritePolicy = "1",
  [string]$TierE = "",
  [string]$Office = "",
  [string]$ChromeId = "",
  [string]$EdgeId = "",
  [string]$Unpacked = "0"
)
$ErrorActionPreference = "Stop"
# "trap" catches any error of this script, wherever it happens, and runs this block.
# The MSI runs this in a console that closes at once: keep the reason. The folder is
# admin-write only (set by the MSI), and the log stays behind when a failed install rolls back.
# Create the folder here too: a failure before the MSI's own folder exists must not lose the log.
trap {
  $why = "{0:s} {1} failed at line {2}: {3}" -f (Get-Date), $Action, $_.InvocationInfo.ScriptLineNumber, $_.Exception.Message
  try { New-Item -ItemType Directory -Force -Path (Join-Path $env:ProgramData "RUDRM") | Out-Null } catch { }
  Add-Content -LiteralPath (Join-Path $env:ProgramData "RUDRM\msi-setup.log") -Value $why -ErrorAction SilentlyContinue
  [Console]::Error.WriteLine($why)
  exit 1
}
# Values come from MSI properties through a command line: refuse anything that could break out of it.
foreach ($v in $Server, $CaBundle, $TrustCa, $WritePolicy, $TierE, $Office, $ChromeId, $EdgeId, $Unpacked) {
  if ($v -match '["`\r\n]') { throw "a setup value contains a quote or control character" }
}
if ($Server -and $Server -notmatch '^https://[A-Za-z0-9.\-]+(:[0-9]{1,5})?/?$') { throw "the server address must be https://host[:port]" }
foreach ($id in $ChromeId, $EdgeId) { if ($id -and $id -notmatch '^[a-p]{32}$') { throw "not an extension ID: $id" } }
# HKLM: is the part of the registry, Windows' settings database, for the whole computer. PowerShell
# reads it like a drive.
$agentKey = "HKLM:\SOFTWARE\RUDRM\Agent"
$dataDir = Join-Path $env:ProgramData "RUDRM"
$bundleCopy = Join-Path $dataDir "ca-bundle.pem"
$slot = "9001"

<#
.SYNOPSIS
  Reads one of the lists of what this script added earlier.
.DESCRIPTION
  The record is the contract with Unconfigure: only values written there are ever removed later.
.PARAMETER name
  TrustedRoots, PolicyValues or AutoLaunchEntries.
.OUTPUTS
  The entries, or nothing.
.NOTES
  Called by: Remove-RecordedPolicy, Remove-RecordedRoots and the Configure part.
#>
function Get-Recorded($name) {
  if (-not (Test-Path $agentKey)) { return @() }
  @((Get-ItemProperty $agentKey -Name $name -ErrorAction SilentlyContinue).$name | Where-Object { $_ })
}
<#
.SYNOPSIS
  Replaces one of those lists; an empty one is deleted.
.PARAMETER name
  As for Get-Recorded.
.PARAMETER values
  The entries.
.NOTES
  Called by: Remove-RecordedPolicy, Remove-RecordedRoots and the Configure part.
#>
function Set-Recorded($name, $values) {
  if (-not (Test-Path $agentKey)) { New-Item $agentKey -Force | Out-Null }
  if ($values.Count) { New-ItemProperty $agentKey -Name $name -PropertyType MultiString -Value ([string[]]$values) -Force | Out-Null }
  else { Remove-ItemProperty $agentKey -Name $name -ErrorAction SilentlyContinue }
}
<#
.SYNOPSIS
  Reads the certificates in a PEM bundle.
.DESCRIPTION
  Splits it by hand (no certutil dependency as SYSTEM): the Base64 text between each pair of marker
  lines is one certificate. Roots and intermediates alike; callers filter self-signed ones (Subject
  -eq Issuer) when only roots should be trusted.
.PARAMETER path
  The bundle.
.OUTPUTS
  X509Certificate2 objects.
.NOTES
  Called by: the Configure part.
#>
function Get-BundleCerts($path) {
  $text = Get-Content -Raw -LiteralPath $path
  [regex]::Matches($text, "-----BEGIN CERTIFICATE-----(.+?)-----END CERTIFICATE-----", "Singleline") | ForEach-Object {
    $der = [Convert]::FromBase64String(($_.Groups[1].Value -replace "\s", ""))
    New-Object Security.Cryptography.X509Certificates.X509Certificate2 (,$der)
  }
}
<#
.SYNOPSIS
  Opens this computer's store of trusted root certificates for writing.
.OUTPUTS
  The store. The caller must close it.
.NOTES
  Called by: Remove-RecordedRoots and the Configure part.
#>
function Open-Root {
  $s = New-Object Security.Cryptography.X509Certificates.X509Store "Root", "LocalMachine"
  $s.Open("ReadWrite"); $s
}

# ---- browser policy -------------------------------------------------------
# Per browser: the extension's store ID, the registry key that holds its policy, and the address it
# fetches the extension from.
$browsers = @(
  @{ Name = "Chrome"; Id = $ChromeId; Policy = "HKLM:\SOFTWARE\Policies\Google\Chrome"; Update = "https://clients2.google.com/service/update2/crx" },
  @{ Name = "Edge"; Id = $EdgeId; Policy = "HKLM:\SOFTWARE\Policies\Microsoft\Edge"; Update = "https://edge.microsoft.com/extensionwebstorebase/v1/crx" }
)
<#
.SYNOPSIS
  Writes one text value, making the registry key first if needed.
.PARAMETER key
  The registry key.
.PARAMETER name
  The value's name.
.PARAMETER value
  The text.
.NOTES
  Called by: Add-AutoLaunch, Remove-AutoLaunch and the Configure part.
#>
function Write-Policy($key, $name, $value) {
  if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null }
  New-ItemProperty $key -Name $name -PropertyType String -Value $value -Force | Out-Null
}
<#
.SYNOPSIS
  Finds a place in a policy list, whose entries are values named 1, 2, 3 and so on.
.DESCRIPTION
  The first slot from 9001 that is free or already ours, so another entry is never overwritten.
.PARAMETER listKey
  The list's registry key.
.PARAMETER value
  The entry to place.
.OUTPUTS
  The slot's number, as text.
.NOTES
  Called by: the Configure part, for the extension force-install list.
#>
function Find-Slot($listKey, $value) {
  for ($n = [int]$slot; $n -lt [int]$slot + 100; $n++) {
    $existing = if (Test-Path $listKey) { (Get-ItemProperty $listKey -Name "$n" -ErrorAction SilentlyContinue)."$n" } else { $null }
    if ($null -eq $existing -or $existing -eq $value) { return "$n" }
  }
  throw "no free slot in $listKey"
}

<#
.SYNOPSIS
  Lets the server's pages open rudrm:// links without the browser asking.
.DESCRIPTION
  AutoLaunchProtocolsFromOrigins is ONE string value holding a JSON array (a dictionary-list
  policy). We add our entry to whatever array is there and later take out exactly that entry.
.PARAMETER policyKey
  The browser's policy key.
.PARAMETER origin
  The server, as https://host[:port].
.OUTPUTS
  The record that Remove-AutoLaunch needs, or $null when the entry was already there.
.NOTES
  Called by: the Configure part, once per browser.
#>
function Add-AutoLaunch($policyKey, $origin) {
  $entry = [ordered]@{ allowed_origins = @($origin); protocol = "rudrm" }
  $existing = if (Test-Path $policyKey) { (Get-ItemProperty $policyKey -Name "AutoLaunchProtocolsFromOrigins" -ErrorAction SilentlyContinue).AutoLaunchProtocolsFromOrigins } else { $null }
  $list = @(); if ($existing) { $list = @(ConvertFrom-Json -InputObject $existing | ForEach-Object { $_ }) }  # ForEach unrolls the array Windows PowerShell 5.1 wraps
  foreach ($e in $list) { if ($e.protocol -eq "rudrm" -and ($e.allowed_origins -contains $origin)) { return $null } }  # already there: not ours
  $list += [pscustomobject]$entry
  Write-Policy $policyKey "AutoLaunchProtocolsFromOrigins" (ConvertTo-Json -InputObject @($list) -Compress -Depth 5)
  return "$policyKey|$origin"
}
<#
.SYNOPSIS
  Takes one entry out again, and the whole value when nothing is left in it.
.PARAMETER record
  What Add-AutoLaunch returned: the policy key and the origin, separated by "|".
.NOTES
  Called by: Remove-RecordedPolicy.
#>
function Remove-AutoLaunch($record) {
  $policyKey, $origin = $record -split "\|", 2
  $existing = if (Test-Path $policyKey) { (Get-ItemProperty $policyKey -Name "AutoLaunchProtocolsFromOrigins" -ErrorAction SilentlyContinue).AutoLaunchProtocolsFromOrigins } else { $null }
  if (-not $existing) { return }
  $keep = @(@(ConvertFrom-Json -InputObject $existing | ForEach-Object { $_ }) | Where-Object { -not ($_.protocol -eq "rudrm" -and ($_.allowed_origins -contains $origin)) })
  if ($keep.Count) { Write-Policy $policyKey "AutoLaunchProtocolsFromOrigins" (ConvertTo-Json -InputObject @($keep) -Compress -Depth 5) }
  else { Remove-ItemProperty -LiteralPath $policyKey -Name "AutoLaunchProtocolsFromOrigins" -ErrorAction SilentlyContinue }
}

<#
.SYNOPSIS
  Removes all browser policy this script wrote.
.NOTES
  Called by: all three actions; Configure does it before writing the new policy.
#>
function Remove-RecordedPolicy {
  foreach ($entry in (Get-Recorded "PolicyValues")) {
    $key, $name = $entry -split "\|", 2
    Remove-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue
  }
  foreach ($record in (Get-Recorded "AutoLaunchEntries")) { Remove-AutoLaunch $record }
  Set-Recorded "PolicyValues" @()
  Set-Recorded "AutoLaunchEntries" @()
}

<#
.SYNOPSIS
  Takes the roots this script added out of Windows' store.
.PARAMETER keep
  Thumbprints (fingerprints of certificates) to leave there.
.NOTES
  Called by: the Unconfigure and Configure parts.
#>
function Remove-RecordedRoots($keep = @()) {
  $store = Open-Root
  try {
    $left = @()
    foreach ($thumb in (Get-Recorded "TrustedRoots")) {
      if ($keep -contains $thumb) { $left += $thumb; continue }
      $found = $store.Certificates.Find("FindByThumbprint", $thumb, $false)
      if ($found.Count) { $store.Remove($found[0]) }
    }
    Set-Recorded "TrustedRoots" $left
  } finally { $store.Close() }
}

if ($Action -eq "DropPolicy") { Remove-RecordedPolicy; return }
if ($Action -eq "Unconfigure") {
  Remove-RecordedPolicy
  Remove-RecordedRoots
  Remove-Item -LiteralPath $bundleCopy -Force -ErrorAction SilentlyContinue
  Remove-ItemProperty $agentKey -Name "CaBundle" -ErrorAction SilentlyContinue
  return
}

# ---- Configure ------------------------------------------------------------
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory $dataDir | Out-Null }
if (-not (Test-Path $agentKey)) { New-Item $agentKey -Force | Out-Null }

if ($CaBundle) {
  # The bundle path is validated here, deferred, rather than by an early managed custom action:
  # SFXCA hosting failed with a bare 1603 on clean Windows 11 (no .NET 3.5 CLR 2). PowerShell 5.1
  # (CLR 4) is in-box on every supported Windows, so this check loads everywhere.
  if ($CaBundle -notmatch '^([A-Za-z]:\\|\\\\)' -or $CaBundle -match '[<>"|?*\x00-\x1f]') {
    throw "Give the CA file as a full path, such as C:\folder\ca-bundle.pem (not $CaBundle)."
  }
  $onNetworkDrive = $false
  try {
    $onNetworkDrive = $CaBundle[1] -eq ':' -and [IO.DriveInfo]::new($CaBundle.Substring(0, 2)).DriveType -eq 'Network'
  } catch { }
  if ($onNetworkDrive) {
    throw "$CaBundle is on a mapped network drive, which setup can't read. Copy the file to a local disk."
  }
  if (-not (Test-Path -LiteralPath $CaBundle)) {
    throw "CA bundle not found: $CaBundle"
  }
  $certs = @(Get-BundleCerts $CaBundle)
  if (-not $certs.Count) { throw "no certificate in $CaBundle" }
  # The agent reads its own copy (the folder is SYSTEM/Administrators-write only, set by the MSI).
  # Replace it through a temp file, never following a link someone put there.
  if ((Resolve-Path -LiteralPath $CaBundle).Path -ne $bundleCopy) {
    if (Test-Path -LiteralPath $bundleCopy) {
      if ((Get-Item -LiteralPath $bundleCopy -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$bundleCopy is a link" }
    }
    $tmp = Join-Path $dataDir ("ca-bundle." + [guid]::NewGuid().ToString("N") + ".tmp")
    Copy-Item -LiteralPath $CaBundle $tmp
    Move-Item -LiteralPath $tmp $bundleCopy -Force
  }
  New-ItemProperty $agentKey -Name "CaBundle" -PropertyType String -Value $bundleCopy -Force | Out-Null

  if ($TrustCa -eq "1") {
    $store = Open-Root
    try {
      $recorded = @(Get-Recorded "TrustedRoots")
      $now = @()
      foreach ($c in ($certs | Where-Object { $_.Subject -eq $_.Issuer })) {
        $already = $store.Certificates.Find("FindByThumbprint", $c.Thumbprint, $false).Count
        if (-not $already) { $store.Add($c); $now += $c.Thumbprint }
        elseif ($recorded -contains $c.Thumbprint) { $now += $c.Thumbprint }  # ours from before
      }
    } finally { $store.Close() }
    # Roots we added earlier that this bundle no longer has go (one that was already trusted
    # was never recorded, so it is never removed); then the record is what we hold now.
    Remove-RecordedRoots $now
    Set-Recorded "TrustedRoots" $now
  } elseif ($TrustCa -eq "0") {
    Remove-RecordedRoots
  }

  # Say so plainly when the bundle's roots are not in this machine's store and setup was not asked
  # to trust them: browsers then refuse the server certificate ("Your connection isn't private").
  # The install still succeeds (a fleet may push the root separately), so this only warns - into
  # the MSI log (console output) and msi-setup.log, which otherwise records only failures. A
  # warning must never fail the install, hence the catch-all.
  if ($TrustCa -ne "1") {
    try {
      $roots = @($certs | Where-Object { $_.Subject -eq $_.Issuer })
      if ($roots.Count) {
        $store = New-Object Security.Cryptography.X509Certificates.X509Store "Root", "LocalMachine"
        try {
          $store.Open("ReadOnly")
          $missing = @($roots | Where-Object { -not $store.Certificates.Find("FindByThumbprint", $_.Thumbprint, $false).Count })
        } finally { $store.Close() }
        if ($missing.Count) {
          $warn = "WARNING {0} Configure: {1} root certificate(s) in {2} are not trusted on this PC and TRUSTCA was not set ({3}). Browsers will show 'Your connection isn't private' errors for the RUDRM server until this CA is trusted - rerun setup with TRUSTCA=1 or push the root by policy." -f (Get-Date -Format s), $missing.Count, $CaBundle, ($missing.Thumbprint -join ",")
          [Console]::WriteLine($warn)
          try { New-Item -ItemType Directory -Force -Path $dataDir | Out-Null } catch { }
          Add-Content -LiteralPath (Join-Path $dataDir "msi-setup.log") -Value $warn -ErrorAction SilentlyContinue
        }
      }
    } catch { }
  }
}

# A PC without a TPM 2.0 can still be enrolled, but only by an administrator, and its key is
# then in a file instead of a chip. Note it for whoever reads the log; nothing depends on it.
# Detected the way the agent detects it (TBS device info, version 2.0) because the registry
# and CIM views are not reliably readable at install time. Must never fail the install.
$tpm20 = $false
try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TpmCheck {
  [StructLayout(LayoutKind.Sequential)]
  public struct TPM_DEVICE_INFO { public uint structVersion; public uint tpmVersion; public uint tpmInterfaceType; public uint tpmImpRevision; }
  [DllImport("tbs.dll")]
  public static extern uint Tbsi_GetDeviceInfo(uint size, out TPM_DEVICE_INFO info);
  public static bool Present20() {
    TPM_DEVICE_INFO info;
    uint rc = Tbsi_GetDeviceInfo((uint)Marshal.SizeOf(typeof(TPM_DEVICE_INFO)), out info);
    return rc == 0 && info.tpmVersion == 2;
  }
}
'@ -ErrorAction Stop
    $tpm20 = [TpmCheck]::Present20()
  } catch { }
  if (-not $tpm20 -and ($TierE -eq "1" -or $Office -eq "1")) {
    $warn = "WARNING {0} Configure: no TPM 2.0 was detected on this PC. An administrator has to approve it under Admin > Devices before Tier E and the Office add-ins work, and its device key is kept in a file." -f (Get-Date -Format s)
    [Console]::WriteLine($warn)
    try { New-Item -ItemType Directory -Force -Path $dataDir | Out-Null } catch { }
    Add-Content -LiteralPath (Join-Path $dataDir "msi-setup.log") -Value $warn -ErrorAction SilentlyContinue
  }

# What we wrote before goes first, so turning Tier E or policy writing off really removes it.
Remove-RecordedPolicy
if ($TierE -eq "1" -and $WritePolicy -eq "1" -and $Server) {
  # An origin is the scheme, host and port of an address, without a path: what browsers compare.
  $uri = [Uri]$Server
  if ($uri.Scheme -ne "https") { throw "the server address must start with https://" }
  $origin = $uri.GetLeftPart([UriPartial]::Authority)
  $written = @(); $autos = @()
  foreach ($b in $browsers) {
    if ($b.Id) {
      # An unpacked (development) extension is loaded by hand: a force-install entry for its ID
      # would make the browser refuse that copy ("your organization blocks...").
      if ($Unpacked -ne "1") {
        $list = Join-Path $b.Policy "ExtensionInstallForcelist"
        $value = "$($b.Id);$($b.Update)"
        $n = Find-Slot $list $value
        Write-Policy $list $n $value; $written += "$list|$n"
      }
      $ext = Join-Path $b.Policy "3rdparty\extensions\$($b.Id)\policy"
      # A server value IT already set is theirs: leave it, and never record it as ours.
      $mine = if (Test-Path $ext) { (Get-ItemProperty $ext -Name "server" -ErrorAction SilentlyContinue).server } else { $null }
      if (-not $mine) { Write-Policy $ext "server" $origin; $written += "$ext|server" }
    }
    # The rudrm:// allow-list is for the link path, which works without the extension.
    $r = Add-AutoLaunch $b.Policy $origin
    if ($r) { $autos += $r }
  }
  Set-Recorded "PolicyValues" $written
  Set-Recorded "AutoLaunchEntries" $autos
}
