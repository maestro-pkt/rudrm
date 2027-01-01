<#
.SYNOPSIS
  Builds deploy/msi/out/rudrm-<version>.msi (or rudrm-<organization>-<version>.msi
  when -CaBundle is given) from Release builds of the agent and the three Office add-ins.
.DESCRIPTION
  Builds the Rust agent and the Word/PowerPoint/Outlook VSTO add-ins first (unless
  -NoBuild), generates the native-messaging host manifest for exactly the
  extension IDs this build trusts, then runs WiX. Feature selection at
  install time (ADDLOCAL=TierD,Office,TierE in the MSI) decides what a given
  machine gets; this script always packages everything.

  Called by: setup.ps1, deploy/release.ps1, the CI workflow when started by hand, and people.
  check-msi.ps1 inspects the result.
.PARAMETER Version
  MSI version and file name suffix. Default 0.9.0.
.PARAMETER ChromeExtensionId
.PARAMETER EdgeExtensionId
  Our Chrome Web Store / Edge Add-ons listing IDs (32 letters a-p); empty
  until a listing exists, meaning that browser gets no force-install entry.
.PARAMETER IncludeDevExtensionId
  Also trust the unpacked-development extension ID. Test machines only: a
  customer build trusting it would let any unpacked copy call the agent.
.PARAMETER NoBuild
  Package the binaries already under agent\target\release and the add-ins'
  bin\Release, skipping cargo/MSBuild. The packaging equivalent of a stale
  build: only for re-running WiX after a packaging-only change.
.PARAMETER Server
  Optional https:// server address baked into the MSI as the SERVER default, so
  installs need no SERVER= argument. An install-time SERVER= still overrides it.
.PARAMETER CaBundle
  Optional PEM CA bundle baked into the MSI: it ships inside the installer and
  becomes the CABUNDLE default, so installs need no CABUNDLE= argument. The
  output file is then named rudrm-<organization>-<version>.msi, the organization
  read from the bundle's root certificate with spaces and special characters
  replaced by dashes (for example rudrm-acme-corp-1.0.9.msi). Without
  -Server/-CaBundle the regular generic MSI is built, exactly as before.
.PARAMETER Organization
  Names the output file instead of the bundle's organization: rudrm-<organization>-<version>.msi,
  sanitized the same way. setup.ps1 passes the organization and company it was given (or derived),
  so a customer build is named for the customer, not for whoever issued the CA bundle.
.EXAMPLE
  .\deploy\msi\build-msi.ps1 -Version 1.0.1 -ChromeExtensionId <id> -EdgeExtensionId <id>
.EXAMPLE
  .\deploy\msi\build-msi.ps1 -Version 1.0.8 -Server https://drm.example.com -CaBundle C:\ca\ca-bundle.pem
  Builds out\rudrm-<organization from the bundle>-1.0.8.msi with both baked in.
.NOTES
  Needs cargo, Visual Studio 2026 MSBuild (Office workload) and WiX 7; the
  WiX EULA is accepted once by hand (wix eula accept wix7), not by this script.
#>
param(
  [string]$Version = "0.9.0",
  # The IDs of OUR Chrome Web Store and Edge Add-ons listings (site/install/extension-publishing.md).
  # Empty until a listing exists: the MSI then force-installs nothing for that browser, and
  # Tier E opens through rudrm:// links.
  [string]$ChromeExtensionId = "",
  [string]$EdgeExtensionId = "haladcckmbghcakifkgfmkkldpfpjbei",   # our Edge Add-ons listing
  # The development extension ID (its public key is in the repo) is NOT allowed to call the agent in a build
  # for customers; add it only for a test machine that loads the unpacked extension.
  [switch]$IncludeDevExtensionId,
  [switch]$NoBuild,
  # Baked-in SERVER/CABUNDLE defaults (empty: generic build, both stay install-time properties).
  [string]$Server = "",
  [string]$CaBundle = "",
  # Names the output file (see -Organization); empty: the bundle's organization, else generic.
  [string]$Organization = ""
)
# PowerShell errors stop the script. Programs report errors by exit code instead, so $LASTEXITCODE
# is checked after each; anything but 0 counts as true, and as a failure.
$ErrorActionPreference = "Stop"
$repo = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$msbuild = "C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Current\Bin\MSBuild.exe"
$wix = Join-Path $env:USERPROFILE ".dotnet\tools\wix.exe"

# Push-Location goes to a folder and Pop-Location back. "&" runs a program whose path is in a
# variable.
if (-not $NoBuild) {
  Push-Location (Join-Path $repo "agent"); cargo build --release --workspace; if ($LASTEXITCODE) { throw "cargo failed" }; Pop-Location
  # .NET 11's ProjectData step (editor support) needs a task host Visual Studio's MSBuild may lack.
  foreach ($p in "Rudrm.Word\Rudrm.Word.csproj", "Rudrm.PowerPoint\Rudrm.PowerPoint.csproj", "Rudrm.Outlook\Rudrm.Outlook.csproj") {
    & $msbuild (Join-Path $repo "office-addin\$p") -restore -p:Configuration=Release -v:minimal -nologo -p:EnableProjectDataOnBuild=false
    if ($LASTEXITCODE) { throw "MSBuild failed: $p" }
  }
}

# IDs are validated before any build output is packaged: an extension ID is
# exactly 32 letters a-p (Chrome's encoding), and a typo must fail here, not
# as a browser policy that silently installs nothing.
foreach ($id in $ChromeExtensionId, $EdgeExtensionId) {
  if ($id -and $id -notmatch '^[a-p]{32}$') { throw "not an extension ID (32 letters a-p): $id" }
}

<#
.SYNOPSIS
  Finds the organization that a build with a CA bundle is named after.
.DESCRIPTION
  The root certificate's O= (organization), else any certificate's O=, else CN= (common name). A
  root is a certificate that signed itself: subject and issuer are the same. The names are split on
  commas; one with an escaped comma would be read wrongly, but PKI organization names in bundles
  have none.
.PARAMETER path
  The CA bundle, a PEM file: one or more certificates as Base64 text between marker lines.
.OUTPUTS
  The name as written in the certificate.
.NOTES
  Called by: this script, for the output file's name.
#>
function Get-BundleOrg($path) {
  $text = Get-Content -Raw -LiteralPath $path
  # DER is the certificate in binary. The comma in (,$der) passes the bytes as one argument instead
  # of as many.
  $certs = @([regex]::Matches($text, "-----BEGIN CERTIFICATE-----(.+?)-----END CERTIFICATE-----", "Singleline") | ForEach-Object {
    $der = [Convert]::FromBase64String(($_.Groups[1].Value -replace "\s", ""))
    New-Object Security.Cryptography.X509Certificates.X509Certificate2 (,$der)
  })
  if (-not $certs.Count) { throw "no certificate in CA bundle: $path" }
  $ordered = @($certs | Where-Object { $_.Subject -eq $_.Issuer }) + @($certs | Where-Object { $_.Subject -ne $_.Issuer })
  foreach ($key in "O=", "CN=") {
    foreach ($c in $ordered) {
      foreach ($part in ($c.Subject -split ",")) {
        $part = $part.Trim()
        if ($part.StartsWith($key)) { return $part.Substring(2).Trim() }
      }
    }
  }
  throw "CA bundle has no organization (O=) or common name (CN=) to name the installer after: $path"
}

# Baked-in server/CA: validated here so a typo fails the build, not the customer's install.
# -CaBundle also names the output; without it the generic rudrm-<version>.msi is built.
$bundledCa = ""
$msiName = "rudrm-$Version.msi"
if ($Server -and $Server -notmatch '^https://[A-Za-z0-9.\-]+(:[0-9]{1,5})?/?$') { throw "the server address must be https://host[:port]: $Server" }
if ($CaBundle) {
  if (-not (Test-Path -LiteralPath $CaBundle -PathType Leaf)) { throw "CA bundle not found: $CaBundle" }
  $bundledCa = (Resolve-Path -LiteralPath $CaBundle).Path
}
# An explicit organization (setup.ps1's organization and company) names the file;
# otherwise the bundle's root certificate does, when there is a bundle.
$nameOrg = if ($Organization) { $Organization } elseif ($bundledCa) { Get-BundleOrg $bundledCa } else { '' }
if ($nameOrg) {
  # "Acme Corp." becomes "acme-corp".
  $safeOrg = ($nameOrg.Trim().ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')
  if (-not $safeOrg) { throw "organization is empty after sanitizing: $nameOrg" }
  $msiName = "rudrm-$safeOrg-$Version.msi"
}
$out = Join-Path $PSScriptRoot "out"
New-Item -ItemType Directory -Force $out | Out-Null
# Apache-2.0: LICENSE and NOTICE travel with the MSI (and inside it, to the top of
# Program Files\RUDRM) so every distributor keeps the single legal framework intact.
Copy-Item (Join-Path $repo "LICENSE") (Join-Path $out "LICENSE") -Force
Copy-Item (Join-Path $repo "NOTICE") (Join-Path $out "NOTICE") -Force
# The setup wizard's license page renders RTF: render LICENSE as RTF (paragraphs kept, source
# line wraps joined) so the page shows the Apache text instead of WiXUI's lorem ipsum.
$licenseText = Get-Content -Raw -LiteralPath (Join-Path $repo "LICENSE")
# A blank line ends a paragraph. In RTF, backslashes and braces are commands, so escape them.
$paras = foreach ($p in ($licenseText -split "`r?`n`r?`n")) {
  (($p -replace '\s+', ' ').Trim() -replace '[^\x00-\x7F]', '?').Replace('\', '\\').Replace('{', '\{').Replace('}', '\}')
}
$licenseRtf = Join-Path $out "license.rtf"
$rtf = '{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0\fswiss\fprq2\fcharse0 Arial;}}\f0\fs20 ' + ($paras -join '\par\par ') + '\par}'
[IO.File]::WriteAllText($licenseRtf, $rtf, (New-Object Text.UTF8Encoding $false))

# The native-messaging host manifest: the development ID (unpacked testing) and our store IDs.
$devId = ((Get-Content -Raw (Join-Path $repo "extension\com.rudrm.agent.json") | ConvertFrom-Json).allowed_origins[0] -replace '^chrome-extension://([a-p]{32})/$', '$1')
$ids = @(if ($IncludeDevExtensionId) { $devId }) + @($ChromeExtensionId, $EdgeExtensionId | Where-Object { $_ }) | Select-Object -Unique
$origins = ($ids | ForEach-Object { '    "chrome-extension://' + $_ + '/"' }) -join ",`n"
$hostManifest = Join-Path $out "com.rudrm.agent.json"
$template = Get-Content -Raw (Join-Path $PSScriptRoot "com.rudrm.agent.json.template")
[IO.File]::WriteAllText($hostManifest, $template.Replace("@ORIGINS@", $origins), (New-Object Text.UTF8Encoding $false))
$msi = Join-Path $out $msiName
# No managed custom action to build: CABUNDLE is validated by rudrm-setup.ps1 (deferred PowerShell),
# and the last page is filled in by a native DLL (agent/setup-page).
# Each -d gives a value to $(var.<name>) in the .wxs files. A backtick at the end of a line
# continues the command on the next.
& $wix build (Join-Path $PSScriptRoot "Rudrm.wxs") (Join-Path $PSScriptRoot "Dialogs.wxs") -ext WixToolset.UI.wixext -arch x64 -o $msi `
  -d "Version=$Version" `
  -d "DefaultServer=$Server" `
  -d "BundledCaFile=$bundledCa" `
  -d "AgentDir=$repo\agent\target\release" `
  -d "SetupPageDll=$repo\agent\target\release\rudrm_setup_page.dll" `
  -d "ChromeExtensionId=$ChromeExtensionId" `
  -d "EdgeExtensionId=$EdgeExtensionId" `
  -d "HostManifest=$hostManifest" `
  -d "ExtensionDir=$(if ($IncludeDevExtensionId) { Join-Path $repo 'extension' })" `
  -d "SetupScript=$PSScriptRoot\rudrm-setup.ps1" `
  -d "LicenseFile=$repo\LICENSE" `
  -d "NoticeFile=$repo\NOTICE" `
  -d "LicenseRtf=$licenseRtf" `
  -d "ArtDir=$PSScriptRoot\art" `
  -d "IconFile=$repo\agent\assets\rudrm.ico" `
  -d "WordDir=$repo\office-addin\Rudrm.Word\bin\Release" `
  -d "PowerPointDir=$repo\office-addin\Rudrm.PowerPoint\bin\Release" `
  -d "OutlookDir=$repo\office-addin\Rudrm.Outlook\bin\Release"
if ($LASTEXITCODE) { throw "wix build failed" }
Write-Output "built $msi"
