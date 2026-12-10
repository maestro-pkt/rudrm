<#
.SYNOPSIS
  Removes the per-user registry entries set up for PQ-DRM testing on a dev machine.
.DESCRIPTION
  Deletes, from HKCU only (no admin rights needed):
    HKCU\Software\PQ-DRM\EnableTestAutomation                         (value; the PQ-DRM key goes too if left empty)
    HKCU\Software\Google\Chrome\NativeMessagingHosts\com.pq_drm.agent (key)
    HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.pq_drm.agent (key)
  Afterwards the extension can no longer start drm-agent, the debug viewer's
  --debug-port/--no-protect stop working, and tests/manual/viewer-tier-e.mjs
  can't run until they're registered again (extension/README.md).
  Policy keys under HKLM (deploy/policy, the MSI) are not touched.
.EXAMPLE
  .\tests\manual\remove-dev-registry.ps1 -WhatIf   # show what would go
  .\tests\manual\remove-dev-registry.ps1           # remove it
#>
[CmdletBinding(SupportsShouldProcess)]
param()
$ErrorActionPreference = 'Stop'

$hosts = @(
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.pq_drm.agent',
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.pq_drm.agent'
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

$pqdrm = 'HKCU:\Software\PQ-DRM'
$prop = Get-ItemProperty -Path $pqdrm -Name EnableTestAutomation -ErrorAction SilentlyContinue
if ($prop) {
  if ($PSCmdlet.ShouldProcess("$pqdrm\EnableTestAutomation", 'Remove value')) {
    Remove-ItemProperty -Path $pqdrm -Name EnableTestAutomation -Force
    Write-Host "removed $pqdrm\EnableTestAutomation"
  }
} else {
  Write-Host "not present: $pqdrm\EnableTestAutomation"
}
# Remove the PQ-DRM key itself only if nothing else is left in it.
if ((Test-Path $pqdrm) -and -not $WhatIfPreference) {
  $item = Get-Item $pqdrm
  if ($item.SubKeyCount -eq 0 -and $item.ValueCount -eq 0) {
    Remove-Item -Path $pqdrm -Force
    Write-Host "removed empty $pqdrm"
  }
}
