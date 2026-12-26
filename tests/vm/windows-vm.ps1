<#
.SYNOPSIS
  Creates or destroys a throwaway Windows 11 VirtualBox VM with one person's
  RUDRM keys installed, for testing the viewer and console from a clean
  Windows machine (and, with -Msi, the endpoint MSI).

.DESCRIPTION
  You supply the Windows 11 ISO (-IsoPath); Microsoft's evaluation ISO works
  and needs no product key. Create:
    1. packs the person's certificate and key into a .p12 with a random
       password (common.ps1);
    2. builds a small payload CD (in Docker, with xorriso) holding the .p12,
       the root and Users CA certificates, the guest script
       (windows\rudrm-guest.ps1) and, with -Msi, the MSI;
    3. creates the VM (EFI, Secure Boot, TPM 2.0, NAT), sets up VirtualBox's
       unattended Windows install with the Guest Additions, attaches the
       payload CD, and starts it.
  Windows installs by itself (20 to 40 minutes). At the end of setup the guest
  script, as SYSTEM, trusts the RUDRM root, maps drm.local to the host
  (10.0.2.2, VirtualBox NAT's address for this machine), sets an Edge policy
  that picks the RUDRM certificate for the server, and installs the MSI if
  there is one. At the test user's first sign-in it imports the .p12 into the
  user's certificate store (not exportable) and deletes it. Progress is in
  C:\RUDRM\setup.log in the guest.

  Edge must support the X25519MLKEM768 key exchange (version 131 or later).
  An older ISO's Edge updates itself once the VM is online; until then the
  server refuses the connection.

  -Action Start, Stop (as if the power button was pressed) and Status act on an
  existing VM; Status also says where the guest password is. Run it by hand; it
  needs VirtualBox 7.1 or later, and Docker.

  On this machine it creates a VirtualBox VM and a work folder,
  %LOCALAPPDATA%\RUDRM-test-vms\<Name> (payload CD and the guest password).
  Destroy powers the VM off and deletes both.

.EXAMPLE
  .\tests\vm\windows-vm.ps1 -IsoPath D:\iso\Win11_Eval.iso -User bob
  .\tests\vm\windows-vm.ps1 -IsoPath D:\iso\Win11.iso -CertPath .\me.crt -KeyPath .\me.key -Msi .\deploy\msi\out\rudrm-0.9.0.msi
  .\tests\vm\windows-vm.ps1 -Action Destroy
#>
[CmdletBinding()]
param(
  [ValidateSet("Create", "Destroy", "Start", "Stop", "Status")] [string]$Action = "Create",
  [string]$Name = "rudrm-win11",
  # The keys (see common.ps1): a PKI user name or email, a PEM pair, or a .p12.
  [string]$User, [string]$CertPath, [string]$KeyPath, [string]$P12Path, [string]$P12Password,
  [string]$IsoPath,
  # Edition inside the ISO (1 = first; multi-edition ISOs list Home first).
  [int]$ImageIndex = 1,
  # Without a product key in the answer file, Windows Setup stops on the
  # "Product key" page and the install isn't unattended. This is the generic
  # (non-activating) Windows 11 *Home* edition key, matching the default
  # ImageIndex 1. If you point -ImageIndex at Pro, pass the Pro generic key
  # (W269N-WFGWX-YVC9B-4J6C9-T83GX) or your own via -ProductKey.
  [string]$ProductKey = "TX9XD-98N7V-6WMQ6-BX7FG-H8Q99",
  [string]$Msi,
  [int]$MemoryMB = 4096,
  [int]$Cpus = 2,
  [int]$DiskGB = 64,
  [string]$GuestUser = "tester",
  # Default: a random password, shown once and kept in the work folder.
  [string]$GuestPassword,
  [string]$ServerOrigin = "https://drm.local:8443",
  [switch]$Headless
)
# Loads the shared functions and paths into this script. VBoxManage is VirtualBox's command line.
. (Join-Path $PSScriptRoot "common.ps1")

$VBox = (Get-Command VBoxManage -ErrorAction SilentlyContinue).Source
if (-not $VBox) { $VBox = Join-Path $env:ProgramFiles "Oracle\VirtualBox\VBoxManage.exe" }
if (-not (Test-Path $VBox)) { throw "VBoxManage not found. Install VirtualBox 7.1 or later." }
$Work = Join-Path $env:LOCALAPPDATA "RUDRM-test-vms\$Name"

<#
.SYNOPSIS
  Runs VBoxManage with the given arguments and stops the script when it fails.
.OUTPUTS
  VBoxManage's output lines.
.NOTES
  Called by: everything below that needs an answer or must succeed.
#>
function Invoke-VBox {
  # EAP=Stop (set in common.ps1) makes Windows PowerShell 5.1 turn any native
  # stderr line into a terminating NativeCommandError before the $LASTEXITCODE
  # check runs - so scope it to Continue and rely on the exit code instead.
  $eap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try { $out = & $VBox @args 2>&1 } finally { $ErrorActionPreference = $eap }
  if ($LASTEXITCODE -ne 0) { throw "VBoxManage $($args[0]) failed:`n$($out -join "`n")" }
  $out
}
<#
.SYNOPSIS
  True when a VM of this name exists.
.NOTES
  Called by: this script, for every action but Start and Stop.
#>
function Test-Vm { [bool](Invoke-VBox list vms | Select-String -SimpleMatch "`"$Name`"") }
<#
.SYNOPSIS
  The VM's state, such as running, poweroff or saved.
.NOTES
  Called by: the Status and Destroy actions.
#>
function Get-VmState {
  $line = Invoke-VBox showvminfo $Name --machinereadable | Select-String '^VMState='
  ($line -replace '^VMState="?([^"]*)"?$', '$1')
}
<#
.SYNOPSIS
  Runs VBoxManage for cleanup: never throws, so it can't hide the error that led to it.
.DESCRIPTION
  Native error output becomes an exception under ErrorActionPreference Stop in Windows PowerShell
  5.1, hence the switch to Continue.
.NOTES
  Called by: the Destroy action, and the catch block of Create.
#>
function Invoke-VBoxQuiet {
  $eap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try { & $VBox @args 2>&1 | Out-Null } catch { } finally { $ErrorActionPreference = $eap }
}

switch ($Action) {
  "Status" {
    if (-not (Test-Vm)) { Write-Host "No VM named $Name."; return }
    Write-Host "$Name is $(Get-VmState)."
    $pw = Join-Path $Work "guest-password.txt"
    if (Test-Path $pw) { Write-Host "Sign in as $((Get-Content $pw)[0]) (password in $pw)." }
    return
  }
  "Start" { Invoke-VBox startvm $Name --type $(if ($Headless) { "headless" } else { "gui" }) | Out-Null; return }
  "Stop" { Invoke-VBox controlvm $Name acpipowerbutton | Out-Null; Write-Host "Asked $Name to shut down."; return }
  "Destroy" {
    if (Test-Vm) {
      $cfg = (Invoke-VBox showvminfo $Name --machinereadable | Select-String '^CfgFile=') -replace '^CfgFile="(.*)"$', '$1'
      if ((Get-VmState) -notin "poweroff", "aborted", "saved") {
        Invoke-VBoxQuiet controlvm $Name poweroff
        $deadline = (Get-Date).AddSeconds(60)
        while ((Get-VmState) -notin "poweroff", "aborted" -and (Get-Date) -lt $deadline) { Start-Sleep 1 }
        Start-Sleep 2 # let the session unlock
      }
      Invoke-VBox unregistervm $Name --delete | Out-Null
      $vmDir = Split-Path -Parent $cfg.Replace('\\', '\')
      if ($vmDir -and (Test-Path $vmDir) -and (Split-Path -Leaf $vmDir) -eq $Name) { Remove-Item -Recurse -Force $vmDir }
      Write-Host "Deleted VM $Name and its disk."
    } else { Write-Host "No VM named $Name." }
    if (Test-Path $Work) { Remove-Item -Recurse -Force $Work; Write-Host "Deleted $Work." }
    return
  }
}

# Create
if (-not $IsoPath) { throw "Create needs -IsoPath, a Windows 11 ISO (Microsoft's evaluation ISO works)." }
$IsoPath = (Resolve-Path $IsoPath).Path
if ($Msi) { $Msi = (Resolve-Path $Msi).Path }
if (Test-Vm) { throw "A VM named $Name already exists. Destroy it first, or pick another -Name." }
if (Test-Path $Work) { Remove-Item -Recurse -Force $Work }
New-Item -ItemType Directory -Path $Work | Out-Null

$keys = Resolve-UserKeys -User $User -CertPath $CertPath -KeyPath $KeyPath -P12Path $P12Path -P12Password $P12Password
$created = $false
try {
  # Payload CD
  $payload = Join-Path $keys.Dir "payload"
  New-Item -ItemType Directory -Path $payload | Out-Null
  foreach ($f in "user.p12", "p12pass.txt", "root.crt", "intermediate.crt") { Copy-Item (Join-Path $keys.Dir $f) $payload }
  Copy-Item (Join-Path $PSScriptRoot "windows\rudrm-guest.ps1") $payload
  if ($Msi) { Copy-Item $Msi $payload }
  $hostName = ([uri]$ServerOrigin).Host
  @{ hostIp = "10.0.2.2"; hostName = $hostName; serverOrigin = $ServerOrigin.TrimEnd("/") } |
    ConvertTo-Json | Set-Content (Join-Path $payload "config.json") -Encoding ascii
  Write-Host "Building the payload CD..."
  # xorriso prints its identification banner to stderr even with -quiet; under
  # EAP=Stop that aborts PS 5.1 before the exit-code check, so scope to Continue.
  $eap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try {
    $out = & docker run --rm -v "${payload}:/in:ro" -v "${Work}:/out" alpine:3 sh -c `
      "apk add -q --no-cache xorriso >/dev/null && xorriso -as mkisofs -quiet -J -R -V RUDRM -o /out/payload.iso /in" 2>&1
  } finally { $ErrorActionPreference = $eap }
  if ($LASTEXITCODE -ne 0) { throw "Couldn't build the payload CD:`n$($out -join "`n")" }
  $payloadIso = Join-Path $Work "payload.iso"

  if (-not $GuestPassword) { $GuestPassword = New-RandomSecret 12 }
  Set-Content -Path (Join-Path $Work "guest-password.txt") -Value @($GuestUser, $GuestPassword) -Encoding ascii
  $pwFile = Join-Path $Work "pw.tmp"
  Set-Content -Path $pwFile -Value $GuestPassword -NoNewline -Encoding ascii

  # VM
  if (Test-Vm) {
    throw "A VM named '$Name' already exists. Remove it first:  .\windows-vm.ps1 -Action Destroy -Name $Name"
  }
  Write-Host "Creating VM $Name..."
  Invoke-VBox createvm --name $Name --ostype Windows11_64 --register | Out-Null
  $created = $true
  Invoke-VBox modifyvm $Name --memory $MemoryMB --cpus $Cpus --firmware efi --tpm-type 2.0 `
    --graphicscontroller vboxsvga --vram 128 --nic1 nat --audio-enabled off `
    --clipboard-mode disabled --drag-and-drop disabled --rtc-use-utc on | Out-Null
  # Secure Boot: make the VM's store of UEFI settings, add Microsoft's keys and VirtualBox's
  # platform key, then turn it on. Windows 11 setup asks for it and for a TPM.
  Invoke-VBox modifynvram $Name inituefivarstore | Out-Null
  Invoke-VBox modifynvram $Name enrollmssignatures | Out-Null
  Invoke-VBox modifynvram $Name enrollorclpk | Out-Null
  Invoke-VBox modifynvram $Name secureboot --enable | Out-Null

  $cfg = (Invoke-VBox showvminfo $Name --machinereadable | Select-String '^CfgFile=') -replace '^CfgFile="(.*)"$', '$1'
  $disk = Join-Path (Split-Path -Parent $cfg.Replace('\\', '\')) "$Name.vdi"
  Invoke-VBox createmedium disk --filename $disk --size ($DiskGB * 1024) --format VDI | Out-Null
  Invoke-VBox storagectl $Name --name SATA --add sata --controller IntelAhci --portcount 6 | Out-Null
  Invoke-VBox storageattach $Name --storagectl SATA --port 0 --device 0 --type hdd --medium $disk | Out-Null

  # The post-install step runs as SYSTEM at the end of Windows setup. It finds
  # the payload CD by its guest script and runs it. Encoded so that no quote
  # or percent sign has to survive VirtualBox's batch-file template.
  $find = 'foreach ($d in Get-PSDrive -PSProvider FileSystem) { $f = Join-Path $d.Root ''rudrm-guest.ps1''; ' +
          'if (Test-Path $f) { & $f -Stage machine; break } }'
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($find))
  $post = "powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand $encoded"

  Write-Host "Preparing the unattended install..."
  Invoke-VBox unattended install $Name "--iso=$IsoPath" "--user=$GuestUser" "--user-password-file=$pwFile" `
    "--full-user-name=RUDRM tester" "--hostname=$Name.test" "--image-index=$ImageIndex" `
    "--key=$ProductKey" --install-additions "--post-install-command=$post" | Out-Null
  Remove-Item -Force $pwFile

  # After `unattended install`, which attaches its own DVDs to the SATA controller.
  Invoke-VBox storageattach $Name --storagectl SATA --port 5 --device 0 --type dvddrive --medium $payloadIso | Out-Null

  Invoke-VBox startvm $Name --type $(if ($Headless) { "headless" } else { "gui" }) | Out-Null

  # Microsoft's install media shows "Press any key to boot from CD or DVD" and
  # waits ~5s; with no keypress, EFI falls through to the empty disk and stops
  # at "no bootable device". Tap Enter over the first several seconds to start
  # the install hands-off. Harmless once Setup is running - the answer file
  # (with --key above) drives every page from there.
  Write-Host "Starting the install..."
  Start-Sleep -Seconds 2
  $eap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try {
    # 1c is the scan code for Enter pressed, 9c for Enter released.
    for ($i = 0; $i -lt 16; $i++) {
      & $VBox controlvm $Name keyboardputscancode 1c 9c 2>&1 | Out-Null
      Start-Sleep -Milliseconds 700
    }
  } finally { $ErrorActionPreference = $eap }
} catch {
  if ($created) { Invoke-VBoxQuiet unregistervm $Name --delete }
  if (Test-Path $Work) { Remove-Item -Recurse -Force $Work -ErrorAction SilentlyContinue }
  throw
} finally {
  Remove-Item -Recurse -Force $keys.Dir -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "Started $Name. Windows now installs by itself (20 to 40 minutes, several restarts)."
Write-Host "  keys      $($keys.Subject) (expires $($keys.Expires))"
Write-Host "  sign in   $GuestUser / $GuestPassword   (also in $Work\guest-password.txt)"
Write-Host "  then      open the RUDRM shortcut on the desktop ($ServerOrigin/); the guest log is C:\RUDRM\setup.log"
Write-Host "  server    must be up on this machine's port $(([uri]$ServerOrigin).Port) (deploy: docker compose up -d)"
Write-Host "  remove    .\tests\vm\windows-vm.ps1 -Action Destroy -Name $Name"
