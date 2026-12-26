# Runs inside the base Windows test VM; windows-base-vm.ps1 puts it on the payload CD.
# Run once by Windows setup's post-install step, as SYSTEM. Prepares the machine
# to reach RUDRM, with no RUDRM software and no person's keys:
#   - copies the CD (CA certificates, config) to C:\RUDRM; C:\RUDRM\ca-bundle.pem
#     is what the MSI's CABUNDLE property wants;
#   - trusts the test PKI's root, adds the intermediate;
#   - points the server's name at the host (VirtualBox NAT: 10.0.2.2);
#   - sets an Edge policy that picks the RUDRM certificate for the server
#     without asking (applies to every user; it only matches once a RUDRM
#     certificate is in that user's store);
#   - makes the standard user "user" (admUser is made by Windows setup);
#   - installs the VirtualBox Guest Additions from their CD and restarts once;
#   - makes the network Private and opens discovery/file sharing, and maps the
#     host share \\VBoxSvr\DRM as S: at every sign-in;
#   - puts a RUDRM shortcut on the public desktop.
# Logged to C:\RUDRM\setup.log.
#
# SYSTEM is Windows' own most powerful account. HKLM and HKU below are parts of the registry,
# Windows' settings database: the whole computer's, and each user's. A SID is a fixed id for an
# account or group.
$ErrorActionPreference = "Stop"
$Dest = "C:\RUDRM"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
Start-Transcript -Append -Path (Join-Path $Dest "setup.log") | Out-Null
try {
  # (Skipped when run again from C:\RUDRM itself, to repair an existing base.)
  if ($PSScriptRoot -ne $Dest) { Copy-Item -Path (Join-Path $PSScriptRoot "*") -Destination $Dest -Recurse -Force }
  $cfg = Get-Content (Join-Path $Dest "config.json") -Raw | ConvertFrom-Json

  # "Root" holds the CAs Windows trusts; "CA" holds intermediates, which only help to build a chain.
  Import-Certificate -FilePath (Join-Path $Dest "root.crt") -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  Import-Certificate -FilePath (Join-Path $Dest "intermediate.crt") -CertStoreLocation Cert:\LocalMachine\CA | Out-Null
  Get-Content (Join-Path $Dest "root.crt"), (Join-Path $Dest "intermediate.crt") | Set-Content (Join-Path $Dest "ca-bundle.pem") -Encoding ascii

  # The hosts file maps names to addresses before DNS is asked.
  $hosts = "$env:windir\System32\drivers\etc\hosts"
  if (-not (Select-String -Path $hosts -Pattern ([regex]::Escape($cfg.hostName)) -Quiet)) {
    Add-Content -Path $hosts -Value "`r`n$($cfg.hostIp) $($cfg.hostName)" -Encoding ascii
  }

  # The value is JSON: for this address, use a certificate issued by the test PKI's Users CA.
  $edge = "HKLM:\SOFTWARE\Policies\Microsoft\Edge\AutoSelectCertificateForUrls"
  New-Item -Force -Path $edge | Out-Null
  $rule = @{ pattern = $cfg.serverOrigin; filter = @{ ISSUER = @{ CN = "TEST ONLY RUDRM Users CA (users-g1-p384)" } } } | ConvertTo-Json -Compress -Depth 4
  New-ItemProperty -Force -Path $edge -Name "1" -Value $rule -PropertyType String | Out-Null

  # Groups by well-known SID (544 Administrators, 545 Users) so this works on any Windows language.
  $pw = ConvertTo-SecureString $cfg.password -AsPlainText -Force
  if (-not (Get-LocalUser -Name $cfg.standardUser -ErrorAction SilentlyContinue)) {
    New-LocalUser -Name $cfg.standardUser -Password $pw -PasswordNeverExpires -AccountNeverExpires | Out-Null
  }
  if (-not (Get-LocalGroupMember -SID S-1-5-32-545 | Where-Object Name -like "*\$($cfg.standardUser)")) {
    Add-LocalGroupMember -SID S-1-5-32-545 -Member $cfg.standardUser
  }
  if (-not (Get-LocalGroupMember -SID S-1-5-32-544 | Where-Object Name -like "*\$($cfg.adminUser)")) {
    Add-LocalGroupMember -SID S-1-5-32-544 -Member $cfg.adminUser
  }

  # NumLock on at sign-in: the logon screen (.DEFAULT) and every new account
  # (the Default user hive). Fast Startup is off because it makes Windows
  # ignore this and restore the last NumLock state.
  reg add "HKU\.DEFAULT\Control Panel\Keyboard" /v InitialKeyboardIndicators /t REG_SZ /d 2 /f | Out-Null
  reg load HKU\RudrmDefault "$env:SystemDrive\Users\Default\NTUSER.DAT" | Out-Null
  # The default hive is a file: load it, change it, unload it. The unload fails while anything still
  # holds it open, so collect garbage first.
  try { reg add "HKU\RudrmDefault\Control Panel\Keyboard" /v InitialKeyboardIndicators /t REG_SZ /d 2 /f | Out-Null }
  finally { [gc]::Collect(); reg unload HKU\RudrmDefault | Out-Null }
  reg add "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Power" /v HiberbootEnabled /t REG_DWORD /d 0 /f | Out-Null

  # Shared folder. The host share DRM is \\VBoxSvr\DRM. Windows needs the
  # network to be Private with discovery and file sharing allowed, or the
  # share doesn't open. Every sign-in maps it as S: (drive maps are per user).
  Get-NetConnectionProfile | Set-NetConnectionProfile -NetworkCategory Private -ErrorAction Continue
  Enable-NetFirewallRule -DisplayGroup "Network Discovery", "File and Printer Sharing" -ErrorAction Continue
  foreach ($svc in "fdPHost", "FDResPub", "SSDPSRV", "upnphost") {
    Set-Service -Name $svc -StartupType Automatic -ErrorAction Continue
    Start-Service -Name $svc -ErrorAction Continue
  }
  # Windows runs everything under this Run key at each sign-in, as the person who signs in.
  New-ItemProperty -Force -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "RUDRM-share" -PropertyType String `
    -Value 'cmd.exe /c if not exist S:\ net use S: \\VBoxSvr\DRM /persistent:no' | Out-Null

  # VirtualBox Guest Additions (two-way clipboard, shared folder, screen
  # size). The unattended install's own --install-additions didn't install
  # them, so do it here from the Guest Additions CD, which windows-base-vm.ps1
  # leaves attached. The Oracle certificate is trusted first so the driver
  # install doesn't prompt. The installer needs a restart; one is scheduled
  # at the end.
  $restart = $false
  if (-not (Get-Service VBoxService -ErrorAction SilentlyContinue)) {
    $ga = Get-PSDrive -PSProvider FileSystem | Where-Object { Test-Path (Join-Path $_.Root "VBoxWindowsAdditions.exe") } | Select-Object -First 1
    if (-not $ga) { throw "Guest Additions CD not found (no drive holds VBoxWindowsAdditions.exe)." }
    $cert = Join-Path $ga.Root "cert"
    & (Join-Path $cert "VBoxCertUtil.exe") add-trusted-publisher (Join-Path $cert "vbox-sha256.cer") --root (Join-Path $cert "vbox-sha256.cer")
    $install = Start-Process -FilePath (Join-Path $ga.Root "VBoxWindowsAdditions.exe") -ArgumentList "/S" -Wait -PassThru
    Write-Output "Guest Additions installer exit code $($install.ExitCode)"
    $restart = $true
  }

  Set-Content -Path "$env:PUBLIC\Desktop\RUDRM.url" -Value "[InternetShortcut]`r`nURL=$($cfg.serverOrigin)/" -Encoding ascii
  Write-Output "base setup done"
  if ($restart) { shutdown.exe /r /t 30 /c "RUDRM base: finishing the Guest Additions install" }
} catch {
  Write-Output "FAILED: $_"
  throw
} finally {
  Stop-Transcript | Out-Null
}
