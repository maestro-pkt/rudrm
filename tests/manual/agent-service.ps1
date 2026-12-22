<#
.SYNOPSIS
  Test plan P9-65 to P9-69: the RudrmDevice device service on an installed,
  enrolled machine (the test VM, never the dev machine - it needs the MSI).

.DESCRIPTION
  Run in an ELEVATED PowerShell in the guest, signed in as the test user (an
  administrator), after the MSI is installed and the device enrolled
  (P9-79). The read and the attest are done without elevation, through a
  one-shot scheduled task with the user's limited token.

  -ContentId: a Tier E item the signed-in person can view.

  Side effects: registers and removes the one-shot scheduled tasks
  "rudrm-limited", "rudrm-viewer" and runs the protected viewer briefly;
  stops RudrmDevice, then restarts it (in a finally block, so a failure
  does not leave it down). Writes the results file ($Out). It installs
  nothing — the MSI and enrollment are prerequisites, not actions here.

  Rollback: the script is self-cleaning (tasks unregistered, service
  restarted); delete the results file. To remove the service itself,
  uninstall the MSI on the VM (never run this on the dev machine).

.EXAMPLE
  .\tests\manual\agent-service.ps1 -ContentId <tier-e-uuid>
  # runs P9-65..P9-69, results in %Public%\agent-service-results.txt

#>
param(
  [Parameter(Mandatory)] [string]$ContentId,
  [string]$User,
  # How long the viewer stays open for P9-68 (look, or screenshot the VM).
  [int]$ViewSeconds = 30,
  [string]$Out = "$env:PUBLIC\agent-service-results.txt"
)
$ErrorActionPreference = "Stop"
$agent = "$env:ProgramFiles\RUDRM\rudrm-agent.exe"
$data = "$env:ProgramData\RUDRM\device"
$script:failed = 0
function Check([string]$id, [bool]$ok, [string]$detail) {
  $line = "{0} {1}  {2}" -f $id, $(if ($ok) { "PASS" } else { "FAIL" }), $detail
  if (-not $ok) { $script:failed++ }
  Add-Content -Path $Out -Value $line
  Write-Host $line
}
# Runs a command as the signed-in user WITHOUT elevation; returns its output.
function Invoke-Limited([string]$command) {
  $file = "$env:PUBLIC\limited.txt"
  Remove-Item $file -ErrorAction SilentlyContinue
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("& { $command } *>&1 | Out-File -Encoding utf8 '$file'"))
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -EncodedCommand $enc"
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName "rudrm-limited" -Action $action -Principal $principal -Force | Out-Null
  Start-ScheduledTask -TaskName "rudrm-limited"
  $deadline = (Get-Date).AddSeconds(60)
  do { Start-Sleep -Milliseconds 500 } while ((Get-ScheduledTask -TaskName "rudrm-limited").State -eq "Running" -and (Get-Date) -lt $deadline)
  Unregister-ScheduledTask -TaskName "rudrm-limited" -Confirm:$false
  Get-Content $file -Raw -ErrorAction SilentlyContinue
}

Set-Content -Path $Out -Value "agent-service.ps1 $(Get-Date -Format o)"

$svc = Get-CimInstance Win32_Service -Filter "Name='RudrmDevice'"
Check "P9-65" ($svc.State -eq "Running" -and $svc.StartName -eq "LocalSystem") "state=$($svc.State) account=$($svc.StartName)"

$read = Invoke-Limited "Get-ChildItem '$data' -ErrorAction Continue"
Check "P9-66" ($read -match "denied") ("$read".Trim() -replace '\s+', ' ')

$attest = Invoke-Limited "& '$agent' attest"
Check "P9-67" ($attest -match "may not use the device key") ("$attest".Trim() -replace '\s+', ' ')

# Starts the viewer without elevation and leaves it running.
$userArg = if ($User) { "--user $User" } else { "" }
$action = New-ScheduledTaskAction -Execute $agent -Argument "viewer --content $ContentId $userArg"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName "rudrm-viewer" -Action $action -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName "rudrm-viewer"
Start-Sleep -Seconds $ViewSeconds
$viewer = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "rudrm-agent.exe" -and $_.CommandLine -match " viewer " }
Check "P9-68" ([bool]$viewer) "viewer running=$([bool]$viewer); look at the window: the item must be rendered, and device.attested must be in the audit log"
if ($viewer) { $viewer | ForEach-Object { Stop-Process -Id $_.ProcessId -Force } }
Unregister-ScheduledTask -TaskName "rudrm-viewer" -Confirm:$false

Stop-Service RudrmDevice
try {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $down = Invoke-Limited "& '$agent' viewer --content $ContentId"
  $timer.Stop()
  Check "P9-69" ($down -match "device service isn't running") ("$down".Trim() -replace '\s+', ' ')
  Add-Content -Path $Out -Value "  (scheduled task round trip $([int]$timer.Elapsed.TotalSeconds) s; the agent's own connect timeout is 2 s)"
} finally {
  Start-Service RudrmDevice
}
Write-Host "Results in $Out ($script:failed failed)."
exit $script:failed
