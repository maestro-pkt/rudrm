<#
.SYNOPSIS
  What the real-Office scripts need from the test stack, and putting it back afterwards.
.DESCRIPTION
  Dot-source it. Start-RudrmTestAgent puts alice's test certificate in CurrentUser\My, sets
  HKCU\Software\RUDRM EnableTestAutomation and TestAgentPath, and starts a rudrm-agent
  pipe-server with the test stack's device key. It records each change in $State, so that
  Stop-RudrmTestAgent also undoes a setup that failed half way.
.NOTES
  Needs the test stack up, no rudrm-agent running and `cargo build --release` in agent\.
#>

# The agent closes its process to everyone but for termination, which Stop-Process asks too much for.
Add-Type -Namespace RudrmTest -Name Kill -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int access, bool inherit, int id);
[DllImport("kernel32.dll")] public static extern bool TerminateProcess(IntPtr process, uint code);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
'@

function Start-RudrmTestAgent([hashtable] $State, [string] $Server, [string] $Out) {
    if (Get-Process rudrm-agent -ErrorAction SilentlyContinue) { throw "stop rudrm-agent first - the script runs its own" }
    $repo = (Resolve-Path "$PSScriptRoot\..\..").Path
    $pki = Join-Path $repo "pki\out-test"
    $agentExe = Join-Path $repo "agent\target\release\rudrm-agent.exe"
    $alice = "alice@rudrm.test"

    # alice's certificate, for the agent to sign in with
    $password = [guid]::NewGuid().ToString("N")
    $pfx = Join-Path $Out "alice.pfx"
    # Git for Windows carries an openssl; PowerShell's PATH usually has none.
    $openssl = (Get-Command openssl -ErrorAction SilentlyContinue).Source
    if (-not $openssl) { $openssl = Join-Path (Split-Path (Split-Path (Get-Command git).Source)) "usr\bin\openssl.exe" }
    & $openssl pkcs12 -export -in "$pki\web\users\alice.crt" -inkey "$pki\web\users\alice.key" -out $pfx -passout "pass:$password"
    if ($LASTEXITCODE -ne 0) { throw "openssl couldn't make the .p12" }
    $State.Cert = Import-PfxCertificate -FilePath $pfx -CertStoreLocation Cert:\CurrentUser\My -Password (ConvertTo-SecureString $password -AsPlainText -Force)
    Remove-Item $pfx

    $key = "HKCU:\Software\RUDRM"
    if (-not (Test-Path $key)) { New-Item $key | Out-Null; $State.Created = $true }
    $State.Saved = @{}
    foreach ($name in "EnableTestAutomation", "TestAgentPath") {
        $State.Saved[$name] = (Get-ItemProperty $key -Name $name -ErrorAction SilentlyContinue).$name
    }
    New-ItemProperty $key -Name EnableTestAutomation -PropertyType DWord -Value 1 -Force | Out-Null
    New-ItemProperty $key -Name TestAgentPath -PropertyType String -Value $agentExe -Force | Out-Null

    $deviceId = (docker exec rudrm-test-postgres-1 psql -U drm -d drm -tAc "select id from devices where name like '%device-01%' limit 1").Trim()
    $config = Join-Path $Out "agent.json"
    @{ deviceId = $deviceId; deviceKey = "$pki\pq\devices\device-01.key"; server = $Server; caBundle = "$pki\web\ca-bundle.pem" } |
        ConvertTo-Json | Set-Content $config
    $State.Agent = Start-Process $agentExe -ArgumentList "pipe-server", "--config", $config, "--user", $alice, "--allow-any-client" `
        -PassThru -WindowStyle Hidden -RedirectStandardError (Join-Path $Out "agent.log")
    Start-Sleep -Seconds 3
}

function Stop-RudrmTestAgent([hashtable] $State) {
    if ($State.Agent -and -not $State.Agent.HasExited) {
        $handle = [RudrmTest.Kill]::OpenProcess(1, $false, $State.Agent.Id)
        [void][RudrmTest.Kill]::TerminateProcess($handle, 0)
        [void][RudrmTest.Kill]::CloseHandle($handle)
    }
    if ($State.Cert) { Remove-Item "Cert:\CurrentUser\My\$($State.Cert.Thumbprint)" -DeleteKey }
    $key = "HKCU:\Software\RUDRM"
    if ($State.Saved) {
        foreach ($name in "EnableTestAutomation", "TestAgentPath") {
            if ($null -ne $State.Saved[$name]) { Set-ItemProperty $key -Name $name -Value $State.Saved[$name] }
            else { Remove-ItemProperty $key -Name $name -ErrorAction SilentlyContinue }
        }
        if ($State.Created) { Remove-Item $key }
    }
}
