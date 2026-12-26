<#
.SYNOPSIS
  Turns browser-policies.json into Chrome + Edge machine policy.
.DESCRIPTION
  Default: writes a .reg file (import it, or use it in Group Policy
  Preferences). -Apply: writes HKLM\SOFTWARE\Policies\{Google\Chrome,
  Microsoft\Edge} directly (run elevated; this is the Intune "platform
  script" path). The same names are in Google's and Microsoft's ADMX
  templates if you would rather set them by hand in the Group Policy editor.
  Run by: an administrator, by hand or through Intune (site/install/browser-policy.md).
.PARAMETER ServerOrigin
  The RUDRM server origin, e.g. https://drm.example.com (fills {SERVER_ORIGIN}).
.PARAMETER UpdateUrl
  Where the packed extension's update manifest lives (fills {UPDATE_URL}).
.PARAMETER ExtensionId
  The extension ID this policy force-installs/pins (fills {EXTENSION_ID}).
  Default is the development unpacked ID - pass your store ID in production.
.PARAMETER IssuerCn
  Client-certificate issuer CN the browser must auto-select (fills {ISSUER_CN}): the Users CA's
  name. Set the policy again when a new generation of that CA starts issuing.
.PARAMETER OutFile
  Where the .reg file is written (default out\rudrm-browser-policy.reg beside
  this script). Ignored with -Apply.
.PARAMETER Apply
  Write the registry directly instead of producing a .reg file. Elevated only.
.EXAMPLE
  .\deploy\policy\browser-policy.ps1 -ServerOrigin https://drm.example.com -UpdateUrl https://example.com/update.xml
  .\deploy\policy\browser-policy.ps1 -ServerOrigin https://drm.example.com -UpdateUrl https://example.com/update.xml -Apply
#>
param(
  [Parameter(Mandatory)] [string]$ServerOrigin,          # https://drm.example.com
  [Parameter(Mandatory)] [string]$UpdateUrl,             # where your packed .crx's update manifest lives
  [string]$ExtensionId = "jhkemedbachcidmohmgpdjemkocgofnk",
  [string]$IssuerCn = "RUDRM Users CA (users-g1-p384)",
  [string]$OutFile = (Join-Path $PSScriptRoot "out\rudrm-browser-policy.reg"),
  [switch]$Apply
)
# Make any failing cmdlet end the script, so that it never goes on with half a policy.
$ErrorActionPreference = "Stop"
$spec = Get-Content -Raw (Join-Path $PSScriptRoot "browser-policies.json") | ConvertFrom-Json
# Placeholders in browser-policies.json are filled per run, never edited in
# the JSON: one checked-in spec serves every deployment's origin/ID.
# A script block is a small function kept in a variable; & runs it.
$fill = { param($s) $s.Replace("{EXTENSION_ID}", $ExtensionId).Replace("{UPDATE_URL}", $UpdateUrl).Replace("{SERVER_ORIGIN}", $ServerOrigin).Replace("{ISSUER_CN}", $IssuerCn) }
$browsers = @(@{ Key = "SOFTWARE\Policies\Google\Chrome"; Edge = $false }, @{ Key = "SOFTWARE\Policies\Microsoft\Edge"; Edge = $true })

# One entry per value: key (relative to HKLM), name, kind (String|DWord), data.
$values = foreach ($b in $browsers) {
  foreach ($p in $spec.policies) {
    $name = if ($b.Edge -and $p.edgeName) { $p.edgeName } else { $p.name }
    switch ($p.type) {
      # Chrome and Edge read text and JSON policies from string values, on/off and numbers from DWord
      # (32-bit number) values, and lists from a subkey with values named 1, 2, 3 and so on.
      "string" { [pscustomobject]@{ Key = $b.Key; Name = $name; Kind = "String"; Data = (& $fill $p.value) } }
      "dword" { [pscustomobject]@{ Key = $b.Key; Name = $name; Kind = "DWord"; Data = [int]$p.value } }
      "json"  { [pscustomobject]@{ Key = $b.Key; Name = $name; Kind = "String"; Data = (& $fill ($p.value | ConvertTo-Json -Depth 10 -Compress)) } }
      "list"  {
        $i = 1
        foreach ($item in $p.value) {
          $data = if ($item -is [string]) { & $fill $item } else { & $fill ($item | ConvertTo-Json -Depth 10 -Compress) }
          [pscustomobject]@{ Key = "$($b.Key)\$name"; Name = "$i"; Kind = "String"; Data = $data }
          $i++
        }
      }
    }
  }
}

# -Apply: write straight to the registry. HKLM: is PowerShell's drive for HKEY_LOCAL_MACHINE.
if ($Apply) {
  foreach ($v in $values) {
    $path = "HKLM:\$($v.Key)"
    if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
    New-ItemProperty -Path $path -Name $v.Name -PropertyType $v.Kind -Value $v.Data -Force | Out-Null
  }
  Write-Output "applied $($values.Count) policy values"
  return
}

# .reg output must be UTF-16LE with the 5.00 header or regedit rejects it;
# -Apply writes the typed values directly and skips this serialization.
# Prepares text for a quoted .reg value: a double quote gets a backslash in front. (Backslashes
# themselves come out unchanged.)
$esc = { param($s) $s.Replace('\', '\\').Replace('"', '\"') }
$lines = @("Windows Registry Editor Version 5.00", "")
foreach ($group in $values | Group-Object Key) {
  $lines += "[HKEY_LOCAL_MACHINE\$($group.Name)]"
  foreach ($v in $group.Group) {
    # -f fills in {0} and {1}; x8 is eight hexadecimal digits, which .reg files use for a dword.
    $lines += if ($v.Kind -eq "DWord") { '"{0}"=dword:{1:x8}' -f $v.Name, $v.Data } else { '"{0}"="{1}"' -f $v.Name, (& $esc $v.Data) }
  }
  $lines += ""
}
New-Item -ItemType Directory -Force (Split-Path $OutFile) | Out-Null
Set-Content -Path $OutFile -Value $lines -Encoding Unicode   # regedit expects UTF-16
Write-Output "wrote $OutFile ($($values.Count) values)"
