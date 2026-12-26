<#
.SYNOPSIS
  Test plan P9-65 to P9-69: the RudrmDevice device service on an installed,
  enrolled machine (the test VM, never the dev machine - it needs the MSI).

.DESCRIPTION
  Run in an ELEVATED PowerShell in the guest, signed in as the test user (an
  administrator), after the MSI is installed and the device enrolled
  (P9-79). The read and the attest are done without elevation, through a
  one-shot scheduled task with the user's limited token.

  Side effects: registers and removes the one-shot scheduled tasks
  "rudrm-limited", "rudrm-viewer" and runs the protected viewer briefly;
  stops RudrmDevice, then restarts it (in a finally block, so a failure
  does not leave it down). Writes the results file ($Out). It installs
  nothing - the MSI and enrollment are prerequisites, not actions here.

  Rollback: the script is self-cleaning (tasks unregistered, service
  restarted); delete the results file. To remove the service itself,
  uninstall the MSI on the VM (never run this on the dev machine).

.PARAMETER ContentId
  A Tier E item the signed-in person can view.
.PARAMETER User
  Person to open the viewer as, passed on as --user. Leave it out for the
  agent's own choice.
.PARAMETER ViewSeconds
  How long the viewer stays open for P9-68.
.PARAMETER Out
  Results file, which is overwritten.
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
# Turn every error into an exception, so that the script stops instead of carrying on.
$ErrorActionPreference = "Stop"
$agent = "$env:ProgramFiles\RUDRM\rudrm-agent.exe"
$data = "$env:ProgramData\RUDRM\device"
# $script: names the script's own variable, so that Check can change it from inside a function.
$script:failed = 0
<#
.SYNOPSIS
  Records one result, on the screen and in the results file, and counts failures.
.DESCRIPTION
  Called by: the checks below, once for each test plan row.
.PARAMETER id
  Test plan row, such as P9-65.
.PARAMETER ok
  Whether it passed.
.PARAMETER detail
  What was seen, for the person who reads the results.
#>
function Check([string]$id, [bool]$ok, [string]$detail) {
  $line = "{0} {1}  {2}" -f $id, $(if ($ok) { "PASS" } else { "FAIL" }), $detail
  if (-not $ok) { $script:failed++ }
  Add-Content -Path $Out -Value $line
  Write-Host $line
}
<#
.SYNOPSIS
  Runs a command as the signed-in user WITHOUT elevation; returns its output.
.DESCRIPTION
  This script runs elevated ("as administrator"), and a child process inherits that. A scheduled
  task can start one with the user's ordinary, limited token instead (RunLevel Limited).
  Called by: the P9-66, P9-67 and P9-69 checks.
.PARAMETER command
  PowerShell command line to run.
#>
function Invoke-Limited([string]$command) {
  $file = "$env:PUBLIC\limited.txt"
  Remove-Item $file -ErrorAction SilentlyContinue
  # -EncodedCommand takes the command as base64 of UTF-16 text, which avoids all quoting problems.
  # *>&1 sends every output stream, errors included, to the file: a task has no output we could read.
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("& { $command } *>&1 | Out-File -Encoding utf8 '$file'"))
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -EncodedCommand $enc"
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName "rudrm-limited" -Action $action -Principal $principal -Force | Out-Null
  Start-ScheduledTask -TaskName "rudrm-limited"
  # The task runs on its own, so check twice a second until it ends, for at most a minute.
  $deadline = (Get-Date).AddSeconds(60)
  do { Start-Sleep -Milliseconds 500 } while ((Get-ScheduledTask -TaskName "rudrm-limited").State -eq "Running" -and (Get-Date) -lt $deadline)
  Unregister-ScheduledTask -TaskName "rudrm-limited" -Confirm:$false
  Get-Content $file -Raw -ErrorAction SilentlyContinue
}

Set-Content -Path $Out -Value "agent-service.ps1 $(Get-Date -Format o)"

# P9-65: the service runs, under LocalSystem (Windows' own account).
$svc = Get-CimInstance Win32_Service -Filter "Name='RudrmDevice'"
Check "P9-65" ($svc.State -eq "Running" -and $svc.StartName -eq "LocalSystem") "state=$($svc.State) account=$($svc.StartName)"

# P9-66: an ordinary user can't read the device's data, so "denied" is the right answer.
$read = Invoke-Limited "Get-ChildItem '$data' -ErrorAction Continue"
Check "P9-66" ($read -match "denied") ("$read".Trim() -replace '\s+', ' ')

# P9-67: the service refuses its key to a program that isn't the protected viewer.
$attest = Invoke-Limited "& '$agent' attest"
Check "P9-67" ($attest -match "may not use the device key") ("$attest".Trim() -replace '\s+', ' ')

# P9-68: starts the viewer without elevation and leaves it running.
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

# P9-69: with the service stopped, the viewer must say so rather than wait.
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
# The exit code is the number of failed checks: 0 means that all passed.
exit $script:failed
