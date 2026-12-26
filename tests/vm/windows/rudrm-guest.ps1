# Runs inside the Windows test VM; windows-vm.ps1 puts it on the payload CD.
#
# -Stage machine: run once by Windows setup's post-install step, as SYSTEM.
#   Copies the CD to C:\RUDRM, trusts the test PKI's root, adds the
#   intermediate, points drm.local at the host (VirtualBox NAT: 10.0.2.2),
#   sets an Edge policy that picks the RUDRM certificate there without asking,
#   optionally installs the RUDRM MSI, and queues the user stage for the
#   next sign-in.
# -Stage user: run once at the test user's first sign-in. Imports the .p12
#   into CurrentUser\My (key not exportable), deletes the .p12 and its
#   password, and puts a RUDRM shortcut on the desktop.
# Everything is logged to C:\RUDRM\setup.log.
#
# SYSTEM is Windows' own most powerful account. HKLM is the part of the registry (Windows'
# settings database) for the whole computer; CurrentUser\My is a person's own certificate store.
param([ValidateSet("machine", "user")] [string]$Stage = "machine")
$ErrorActionPreference = "Stop"
$Dest = "C:\RUDRM"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
Start-Transcript -Append -Path (Join-Path $Dest "setup.log") | Out-Null
try {
  if ($Stage -eq "machine") {
    Copy-Item -Path (Join-Path $PSScriptRoot "*") -Destination $Dest -Recurse -Force
    $cfg = Get-Content (Join-Path $Dest "config.json") -Raw | ConvertFrom-Json

    # Default C:\ permissions on purpose: the user stage runs at sign-in with a
    # non-elevated token and must read and delete the .p12. The .p12 is
    # password-protected and gone after the first sign-in.

    # "Root" holds the CAs Windows trusts; "CA" holds intermediates, which only help to build a
    # chain.
    Import-Certificate -FilePath (Join-Path $Dest "root.crt") -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
    Import-Certificate -FilePath (Join-Path $Dest "intermediate.crt") -CertStoreLocation Cert:\LocalMachine\CA | Out-Null
    Get-Content (Join-Path $Dest "root.crt"), (Join-Path $Dest "intermediate.crt") | Set-Content (Join-Path $Dest "ca-bundle.pem") -Encoding ascii

    # The hosts file maps names to addresses before DNS is asked.
    $hosts = "$env:windir\System32\drivers\etc\hosts"
    $line = "$($cfg.hostIp) $($cfg.hostName)"
    if (-not (Select-String -Path $hosts -Pattern ([regex]::Escape($cfg.hostName)) -Quiet)) {
      Add-Content -Path $hosts -Value "`r`n$line" -Encoding ascii
    }

    # The value is JSON: for this address, use a certificate issued by the test PKI's Users CA.
    $edge = "HKLM:\SOFTWARE\Policies\Microsoft\Edge\AutoSelectCertificateForUrls"
    New-Item -Force -Path $edge | Out-Null
    $rule = @{ pattern = $cfg.serverOrigin; filter = @{ ISSUER = @{ CN = "TEST ONLY RUDRM Users CA (users-g1-p384)" } } } | ConvertTo-Json -Compress -Depth 4
    New-ItemProperty -Force -Path $edge -Name "1" -Value $rule -PropertyType String | Out-Null

    # Only there with -Msi. /qn installs without any window, /l*v writes a full log.
    $msi = Get-ChildItem -Path $Dest -Filter "*.msi" | Select-Object -First 1
    if ($msi) {
      $log = Join-Path $Dest "msi-install.log"
      $msiArgs = @("/i", "`"$($msi.FullName)`"", "/qn", "/l*v", "`"$log`"", "SERVER=$($cfg.serverOrigin)", "CABUNDLE=`"$Dest\ca-bundle.pem`"")
      $p = Start-Process msiexec.exe -ArgumentList $msiArgs -Wait -PassThru
      Write-Output "msiexec exit code $($p.ExitCode) (log: $log)"
      if ($p.ExitCode -ne 0) { throw "MSI install failed with exit code $($p.ExitCode) (log: $log; setup reason, if any: C:\ProgramData\RUDRM\msi-setup.log)" }
    }

    # Windows runs a RunOnce command at the next sign-in, once, as the person who signs in.
    $cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Dest\rudrm-guest.ps1`" -Stage user"
    New-ItemProperty -Force -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce" -Name "RUDRM-user" -Value $cmd | Out-Null
    Write-Output "machine stage done"
  } else {
    $cfg = Get-Content (Join-Path $Dest "config.json") -Raw | ConvertFrom-Json
    $p12 = Join-Path $Dest "user.p12"
    $passFile = Join-Path $Dest "p12pass.txt"
    if (Test-Path $p12) {
      $pw = ConvertTo-SecureString (Get-Content $passFile -Raw).Trim() -AsPlainText -Force
      $imported = Import-PfxCertificate -FilePath $p12 -CertStoreLocation Cert:\CurrentUser\My -Password $pw
      Write-Output ("imported: " + (($imported | ForEach-Object Subject) -join "; "))
      Remove-Item -Force $p12, $passFile
    }
    $desktop = [Environment]::GetFolderPath("Desktop")
    Set-Content -Path (Join-Path $desktop "RUDRM.url") -Value "[InternetShortcut]`r`nURL=$($cfg.serverOrigin)/" -Encoding ascii
    Write-Output "user stage done"
  }
} catch {
  Write-Output "FAILED: $_"
  throw
} finally {
  Stop-Transcript | Out-Null
}
