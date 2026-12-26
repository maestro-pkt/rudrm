<#
.SYNOPSIS
  Removes the per-user registry entries set up for RUDRM testing on a dev machine.

.DESCRIPTION
  Deletes, from HKCU only (no admin rights needed):
    HKCU\Software\RUDRM\EnableTestAutomation                         (value; the RUDRM key goes too if left empty)
    HKCU\Software\Google\Chrome\NativeMessagingHosts\com.rudrm.agent (key)
    HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.rudrm.agent (key)
  Afterwards the extension can no longer start rudrm-agent, the debug viewer's
  --debug-port/--no-protect stop working, and tests/manual/viewer-tier-e.mjs
  can't run until they're registered again (extension/README.md).
  Policy keys under HKLM (deploy/policy, the MSI) are not touched.
.EXAMPLE
  .\tests\manual\remove-dev-registry.ps1 -WhatIf   # show what would go
  .\tests\manual\remove-dev-registry.ps1           # remove it
.NOTES
  Takes no parameters of its own; -WhatIf previews the removals.
  Per-user only, no elevation, nothing under HKLM. The HKCU\Software\RUDRM
  key itself is removed only if it is left empty, so other values are kept.
  To undo, repeat the registration steps in extension/README.md: nothing is
  backed up first.
#>
# SupportsShouldProcess adds the standard -WhatIf and -Confirm switches. Each removal below asks
# $PSCmdlet.ShouldProcess(...) first, which answers "no" (and prints the plan) under -WhatIf.
[CmdletBinding(SupportsShouldProcess)]
param()
# Turn every error into an exception, so that the script stops instead of carrying on.
$ErrorActionPreference = 'Stop'

# A native-messaging host is the program a browser extension may start. Chrome and Edge each look it
# up in their own registry key. HKCU: is the current user's part of the registry, as a drive.
$hosts = @(
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.rudrm.agent',
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.rudrm.agent'
)
foreach ($key in $hosts) {
  if (Test-Path $key) {
    if ($PSCmdlet.ShouldProcess($key, 'Remove key')) {
      Remove-Item -Path $key -Recurse -Force
      Write-Host "removed $key"
    }
  } else {
    Write-Host "not present: $key"
  }
}

$rudrm = 'HKCU:\Software\RUDRM'
# A registry key is like a folder and a value like a file in it: here only one value goes.
$prop = Get-ItemProperty -Path $rudrm -Name EnableTestAutomation -ErrorAction SilentlyContinue
if ($prop) {
  if ($PSCmdlet.ShouldProcess("$rudrm\EnableTestAutomation", 'Remove value')) {
    Remove-ItemProperty -Path $rudrm -Name EnableTestAutomation -Force
    Write-Host "removed $rudrm\EnableTestAutomation"
  }
} else {
  Write-Host "not present: $rudrm\EnableTestAutomation"
}
# Remove the RUDRM key itself only if nothing else is left in it.
if ((Test-Path $rudrm) -and -not $WhatIfPreference) {
  $item = Get-Item $rudrm
  if ($item.SubKeyCount -eq 0 -and $item.ValueCount -eq 0) {
    Remove-Item -Path $rudrm -Force
    Write-Host "removed empty $rudrm"
  }
}
