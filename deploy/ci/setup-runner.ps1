<#
.SYNOPSIS
  Provision an act_runner service on a Windows CI VM (idempotent).
.DESCRIPTION
  Downloads the pinned act_runner, registers it with Forgejo, and installs
  it as a Windows service. Also verifies the toolchain the windows job
  needs (cargo, dotnet). See deploy/ci/README.md.
.PARAMETER Instance
  Forgejo base URL, e.g. https://git.thegoobs.com
.PARAMETER Token
  Runner registration token (Site administration -> Actions -> Runners).
.PARAMETER Labels
  Runner label(s), comma-separated. Default windows-latest.
.PARAMETER Name
  Runner name. Default: <computername>-rudrm.
.NOTES
  Side effects: downloads C:\act_runner\act_runner.exe (pinned by
  $env:ACT_RUNNER_VERSION, default 0.2.13; skipped if already present),
  registers the runner once (.runner file), and installs/starts the
  act_runner Windows service. Failures (missing cargo/dotnet/Node >= 24.7,
  failed register or install) throw before any later step runs. Run elevated.
.EXAMPLE
  .\deploy\ci\setup-runner.ps1 -Instance https://git.thegoobs.com -Token <TOKEN>
#>
param(
  [Parameter(Mandatory)][string]$Instance,
  [Parameter(Mandatory)][string]$Token,
  [string]$Labels = "windows-latest",
  [string]$Name = "$env:COMPUTERNAME-rudrm"
)
# Make a failing cmdlet end the script. Programs such as act_runner.exe don't raise errors: their exit
# code is in $LASTEXITCODE, which is checked after each call.
$ErrorActionPreference = "Stop"

# Settings. The version is pinned so that a runner can't silently pick up a new release.
$ActRunnerVersion = $env:ACT_RUNNER_VERSION
if (-not $ActRunnerVersion) { $ActRunnerVersion = "0.2.13" }
$InstallDir = "C:\act_runner"
$Exe = Join-Path $InstallDir "act_runner.exe"
$Url = "https://codeberg.org/forgejo/runner/releases/download/v$ActRunnerVersion/act_runner-$ActRunnerVersion-windows-amd64.exe"

# Toolchain the windows job needs (cargo for the agent, dotnet for the add-ins).
# Checked before downloading anything: a runner that can never run the
# windows job should fail here, not after a service was installed.
foreach ($tool in @("cargo", "dotnet")) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool not found on PATH. Install it first (see deploy/ci/README.md), then re-run."
  }
}
# '&' runs a program. Node itself compares its version, and exits 1 if it is older than 24.7.
& node -e "const [a,b]=process.versions.node.split('.').map(Number); if(!(a>24||(a===24&&b>=7))) process.exit(1)" 2>$null
if ($LASTEXITCODE -ne 0) { throw "Node >= 24.7 required on this runner." }

# -Force makes it fine for the folder to exist; Out-Null hides the output.
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
if (-not (Test-Path $Exe)) {
  Write-Host "downloading act_runner v$ActRunnerVersion..."
  Invoke-WebRequest -Uri $Url -OutFile $Exe
}

# Register/install only when absent: .runner and the service are the
# runner's identity - recreating them on a re-run would orphan the old one.
Push-Location $InstallDir
try {
  if (-not (Test-Path ".runner")) {
    & $Exe register --no-interactive --instance $Instance --token $Token --name $Name --labels $Labels
    if ($LASTEXITCODE -ne 0) { throw "act_runner register failed ($LASTEXITCODE)" }
  }
  # SilentlyContinue: a missing service gives $null here instead of an error.
  $svc = Get-Service -Name "act_runner" -ErrorAction SilentlyContinue
  if (-not $svc) {
    & $Exe install --name $Name --workdir (Join-Path $InstallDir "work")
    if ($LASTEXITCODE -ne 0) { throw "act_runner install failed ($LASTEXITCODE)" }
  }
  Start-Service act_runner
  Write-Host "act_runner '$Name' registered for label(s) '$Labels' and running."
}
# Runs even after an error, so the caller's folder is always restored.
finally { Pop-Location }
