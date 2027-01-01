<#
.SYNOPSIS
Runs every automated test suite before a commit or push, with all output on screen.

.DESCRIPTION
A failed step doesn't stop the run: the summary at the end lists what passed and failed, how long
each step and the whole run took, and the exit code is 1 if anything failed. Needs PowerShell 7, Docker, Node 24.7+, cargo and the
.NET SDK.

On Windows it also drives real Word and PowerPoint against the test stack, when the add-in is
registered (office-addin/README.md; build it Debug and trust it once) and the app is closed.
Leave the PC alone while those run. Anything that can't run is listed as skipped.
Not covered: the installer checks.

.PARAMETER SkipSlow
Leave out the timed checks (test:slow, test:e2e:slow).

.PARAMETER SkipOffice
Leave out the real Word and PowerPoint scripts.

.PARAMETER Headed
Show the browser windows while the browser tests run.
#>
#Requires -Version 7
param([switch]$SkipSlow, [switch]$SkipOffice, [switch]$Headed)

$root = $PSScriptRoot
$results = [System.Collections.Generic.List[object]]::new()
$total = [System.Diagnostics.Stopwatch]::StartNew()

function Format-Duration([timespan]$Time) {
    $seconds = [long][math]::Round($Time.TotalSeconds)
    $units = @(
        @{ Name = 'hour'; Value = [math]::Floor($seconds / 3600) }
        @{ Name = 'minute'; Value = [math]::Floor($seconds / 60) % 60 }
        @{ Name = 'second'; Value = $seconds % 60 }
    )
    $parts = foreach ($unit in $units) {
        if ($unit.Value) { "$($unit.Value) $($unit.Name)$(if ($unit.Value -ne 1) { 's' })" }
    }
    if ($parts) { $parts -join ' ' } else { '0 seconds' }
}

# Commands run straight to the console (nothing captured or piped), so progress and colours show.
function Step([string]$Name, [string]$Dir, [scriptblock]$Command) {
    Write-Host "`n=== $Name ===" -ForegroundColor Cyan
    $timer = [System.Diagnostics.Stopwatch]::StartNew()
    $ok = $false
    Push-Location (Join-Path $root $Dir)
    try {
        $global:LASTEXITCODE = 0
        & $Command
        $ok = $LASTEXITCODE -eq 0
    } catch {
        Write-Host $_ -ForegroundColor Red
    } finally {
        Pop-Location
    }
    $time = Format-Duration $timer.Elapsed
    $result = if ($ok) { 'passed' } else { 'FAILED' }
    Write-Host "--- $Name $result in $time ---" -ForegroundColor Cyan
    $results.Add([pscustomobject]@{ Step = $Name; Result = $result; Time = $time })
}

function Skip([string]$Name, [string]$Why) {
    Write-Host "`n=== ${Name}: skipped, $Why ===" -ForegroundColor Yellow
    $results.Add([pscustomobject]@{ Step = $Name; Result = "skipped: $Why"; Time = '' })
}

# These scripts print PASS/FAIL lines and exit 0 either way, so read their output while showing it.
function Assert-NoFail([scriptblock]$Command) {
    & $Command 2>&1 | Tee-Object -Variable lines | Out-Host
    if ($lines -cmatch '\bFAIL\b|^error\s') { $global:LASTEXITCODE = 1 }
}

# Several suites run openssl. Git for Windows carries one that PowerShell's PATH usually lacks; it goes
# last on PATH so that Git's other Unix tools don't shadow Windows commands.
$git = (Get-Command git -ErrorAction SilentlyContinue).Source
if ($IsWindows -and $git -and -not (Get-Command openssl -ErrorAction SilentlyContinue)) {
    $env:PATH += ';' + (Join-Path (Split-Path (Split-Path $git)) 'usr\bin')
}

# npm ci only when node_modules is missing or older than the lock file.
foreach ($dir in 'server', 'tests', 'site') {
    $lock = Get-Item (Join-Path $root "$dir/package-lock.json")
    $installed = Get-Item (Join-Path $root "$dir/node_modules/.package-lock.json") -ErrorAction SilentlyContinue
    if (-not $installed -or $installed.LastWriteTime -lt $lock.LastWriteTime) {
        Step "npm ci ($dir)" $dir { npm ci }
    }
}

# The agent's tests read the test PKI in pki/out.
if (-not (Test-Path (Join-Path $root 'pki/out/web'))) {
    Write-Host 'pki/out is missing: the agent tests will fail. Build it first (site/install/pki.md).' -ForegroundColor Yellow
}

Step 'Unit tests' tests { npm run test:unit }
Step 'App tests' tests { npm run test:app }
# Started here so that the image build is visible; the suites start it silently otherwise.
if ($env:DRM_MANAGED -ne '1') { Step 'Test stack' tests { npm run test:stack } }
Step 'API tests' tests { npm test }
if ($Headed) { $env:HEADED = '1' }
Step 'Browser tests' tests { npm run test:e2e }
if (-not $SkipSlow) {
    Step 'API tests, timed checks' tests { npm run test:slow }
    Step 'Browser tests, timed checks' tests { npm run test:e2e:slow }
}
# The other scripts in tests/manual that have no Playwright twin in tests/e2e.
$testEnv = 'DRM_MANAGED', 'DRM_SERVER', 'PKI_OUT', 'PKI_USER_DOMAIN', 'DRM_POSTGRES_CONTAINER'
$savedEnv = @{}
foreach ($name in $testEnv) { $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name) }
$env:DRM_MANAGED = '1'
$env:DRM_SERVER = 'https://localhost:18443'
$env:PKI_OUT = Join-Path $root 'pki\out-test'
$env:PKI_USER_DOMAIN = 'rudrm.test'
$env:DRM_POSTGRES_CONTAINER = 'rudrm-test-postgres-1'

Step 'Light and dark mode' . { Assert-NoFail { node tests/manual/theme-browser.mjs } }

$office = [ordered]@{
    Word       = @{ Process = 'WINWORD'; Scripts = 'word-send', 'word-phase7', 'word-pictures' }
    PowerPoint = @{ Process = 'POWERPNT'; Scripts = 'ppt-phase7', 'ppt-pictures' }
}
$ready = @()
foreach ($app in $office.Keys) {
    $addin = "Software\Microsoft\Office\$app\Addins\Rudrm.$($app)AddIn"
    $why = if ($SkipOffice) { '-SkipOffice' }
    elseif (-not $IsWindows) { 'not Windows' }
    elseif (-not ((Test-Path "HKCU:\$addin") -or (Test-Path "HKLM:\$addin"))) { 'add-in not registered' }
    elseif (Get-Process $office[$app].Process -ErrorAction SilentlyContinue) { "close $app first" }
    elseif (Get-Process rudrm-agent -ErrorAction SilentlyContinue) { 'stop rudrm-agent first' }
    if ($why) { Skip "$app scripts" $why } else { $ready += $app }
}

if ($ready) {
    Step 'Agent build' agent { cargo build --release }
    # word-send runs its own agent, so it goes before the shared one starts.
    if ('Word' -in $ready) { Step 'word-send' . { Assert-NoFail { & tests/manual/word-send.ps1 } } }

    . (Join-Path $root 'tests/manual/office-agent.ps1')
    $setup = @{}
    $out = (New-Item -ItemType Directory (Join-Path ([IO.Path]::GetTempPath()) "rudrm-office-$(Get-Date -Format yyyyMMddHHmmss)")).FullName
    try {
        Start-RudrmTestAgent $setup $env:DRM_SERVER $out
        $text = (node tests/manual/drm-client.mjs call bob POST api/content '@tests/manual/fixtures/text-clip.json' | ConvertFrom-Json).id
        $picture = node tests/manual/make-picture-doc.mjs
        foreach ($app in $ready) {
            foreach ($script in $office[$app].Scripts -ne 'word-send') {
                $id = if ($script -like '*-pictures') { $picture } else { $text }
                Step $script . { Assert-NoFail { & "tests/manual/$script.ps1" -ContentId $id } }
            }
        }
    } catch {
        Write-Host $_ -ForegroundColor Red
        $results.Add([pscustomobject]@{ Step = 'Office setup'; Result = 'FAILED'; Time = '' })
    } finally {
        Stop-RudrmTestAgent $setup
    }
}
# PowerShell passes $null to .NET as "", which would leave an empty variable behind, so remove instead.
foreach ($name in $testEnv) {
    if ($savedEnv[$name]) { Set-Item "env:$name" $savedEnv[$name] } else { Remove-Item "env:$name" -ErrorAction SilentlyContinue }
}

Step 'Agent tests' agent { cargo test --workspace }
Step 'Office core tests' . { dotnet test office-addin/Rudrm.Office.Tests/Rudrm.Office.Tests.csproj }
Step 'Office add-in tests' . { dotnet test office-addin/Rudrm.Office.AddIns.Tests/Rudrm.Office.AddIns.Tests.csproj }
Step 'Docs build' site { npm run docs:build }

Write-Host "`n=== Summary ===" -ForegroundColor Cyan
$results | Format-Table -AutoSize -Wrap | Out-Host
Write-Host "The whole test suite took $(Format-Duration $total.Elapsed)."
$failed = @($results | Where-Object Result -eq 'FAILED').Count
if ($failed) {
    Write-Host "$failed step(s) failed: don't push yet." -ForegroundColor Red
    exit 1
}
Write-Host 'Everything passed.' -ForegroundColor Green
