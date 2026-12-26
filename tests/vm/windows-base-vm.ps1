<#
.SYNOPSIS
  Builds a "base" Windows 11 VirtualBox VM to clone for RUDRM tests: two local
  accounts, trust and network set up for the RUDRM server, and no RUDRM
  software or person's keys.

.DESCRIPTION
  You supply the Windows 11 ISO (-IsoPath); Microsoft's evaluation ISO works
  and needs no product key. Create:
    1. builds a small payload CD (in Docker, with xorriso) holding the
       root and intermediate CA certificates and the guest script
       (windows\rudrm-base-guest.ps1);
    2. creates the VM (EFI, Secure Boot, TPM 2.0, NAT), sets up VirtualBox's
       unattended Windows install with the Guest Additions and the first
       account (admUser, an administrator), attaches the payload CD, starts it.
  Windows installs by itself (20 to 40 minutes). At the end of setup the guest
  script, as SYSTEM, trusts the RUDRM root, maps drm.local to the host
  (10.0.2.2, VirtualBox NAT's address for this machine), sets an Edge policy
  that picks the RUDRM certificate for the server, creates the standard user
  "user", turns NumLock on at sign-in, and leaves the CA bundle at
  C:\RUDRM\ca-bundle.pem. Progress is in C:\RUDRM\setup.log in the guest.

  Clipboard sharing is two-way. The Guest Additions (installed by the guest
  script) mount this repo from the host as drive S:, read-write -
  the guest can change it, including pki\out and server\.env.keys. Drag and
  drop stays off.

  --nat-localhostreachable1 on lets the guest's 10.0.2.2 reach services that
  listen only on the host's 127.0.0.1; without it connections to the server
  time out.

  Both accounts have the password "test". That's fine for a throwaway VM on a
  NAT network and wrong anywhere else.

  Edge must support the X25519MLKEM768 key exchange (version 131 or later).
  An older ISO's Edge updates itself once the VM is online.

  Using the base: when the log says "base setup done", shut Windows down, then
  clone it (a full clone, so the base stays untouched):
    VBoxManage clonevm rudrm-win11-base --name rudrm-bob --register --mode machine
  In the clone, sign in as admUser and install the MSI (SERVER=https://drm.local:8443
  CABUNDLE=C:\RUDRM\ca-bundle.pem, see site\install\windows-msi.md), then sign in as
  "user" and import that person's certificate (from testkit or the portal, the .p12
  that tests\vm\windows-vm.ps1 makes) into the user's certificate store.

  On this machine it creates a VirtualBox VM and a work folder,
  %LOCALAPPDATA%\RUDRM-test-vms\<Name> (the payload CD). Destroy powers the VM
  off and deletes both. Clones are separate VMs; Destroy them by name.

.EXAMPLE
  .\tests\vm\windows-base-vm.ps1 -IsoPath D:\iso\Win11_Eval.iso
  .\tests\vm\windows-base-vm.ps1 -Action Destroy
#>
[CmdletBinding()]
param(
  [ValidateSet("Create", "Destroy")] [string]$Action = "Create",
  [string]$Name = "rudrm-win11-base",
  [string]$IsoPath,
  # Edition inside the ISO (1 = first; multi-edition ISOs list Home first).
  [int]$ImageIndex = 1,
  # Without a product key in the answer file, Windows Setup stops on the
  # "Product key" page and the install isn't unattended. This is the generic
  # (non-activating) Windows 11 *Home* edition key, matching the default
  # ImageIndex 1. If you point -ImageIndex at Pro, pass the Pro generic key
  # (W269N-WFGWX-YVC9B-4J6C9-T83GX) or your own via -ProductKey.
  [string]$ProductKey = "TX9XD-98N7V-6WMQ6-BX7FG-H8Q99",
  [int]$MemoryMB = 4096,
  [int]$Cpus = 2,
  [int]$DiskGB = 64,
  [string]$ServerOrigin = "https://drm.local:8443",
  [switch]$Headless
)
# Loads the shared functions and paths into this script. VBoxManage is VirtualBox's command line.
. (Join-Path $PSScriptRoot "common.ps1")

$AdminUser = "admUser"
$StandardUser = "user"
$Password = "test"

$VBox = (Get-Command VBoxManage -ErrorAction SilentlyContinue).Source
if (-not $VBox) { $VBox = Join-Path $env:ProgramFiles "Oracle\VirtualBox\VBoxManage.exe" }
if (-not (Test-Path $VBox)) { throw "VBoxManage not found. Install VirtualBox 7.1 or later." }
$GuestAdditionsIso = Join-Path (Split-Path -Parent $VBox) "VBoxGuestAdditions.iso"
if ($Action -eq "Create" -and -not (Test-Path $GuestAdditionsIso)) { throw "Guest Additions CD not found: $GuestAdditionsIso" }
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
  Called by: this script, before Create and Destroy.
#>
function Test-Vm { [bool](Invoke-VBox list vms | Select-String -SimpleMatch "`"$Name`"") }
<#
.SYNOPSIS
  The VM's state, such as running, poweroff or saved.
.NOTES
  Called by: the Destroy action.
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
<#
.SYNOPSIS
  The folder VirtualBox keeps this VM in, read from the path of its settings file.
.NOTES
  Called by: the Destroy action, and Create for the disk's place.
#>
function Get-VmDir { ((Invoke-VBox showvminfo $Name --machinereadable | Select-String '^CfgFile=') -replace '^CfgFile="(.*)"$', '$1').Replace('\\', '\') | Split-Path -Parent }

if ($Action -eq "Destroy") {
  if (Test-Vm) {
    $vmDir = Get-VmDir
    if ((Get-VmState) -notin "poweroff", "aborted", "saved") {
      Invoke-VBoxQuiet controlvm $Name poweroff
      $deadline = (Get-Date).AddSeconds(60)
      while ((Get-VmState) -notin "poweroff", "aborted" -and (Get-Date) -lt $deadline) { Start-Sleep 1 }
      Start-Sleep 2 # let the session unlock
    }
    Invoke-VBox unregistervm $Name --delete | Out-Null
    if ($vmDir -and (Test-Path $vmDir) -and (Split-Path -Leaf $vmDir) -eq $Name) { Remove-Item -Recurse -Force $vmDir }
    Write-Host "Deleted VM $Name and its disk."
  } else { Write-Host "No VM named $Name." }
  if (Test-Path $Work) { Remove-Item -Recurse -Force $Work; Write-Host "Deleted $Work." }
  return
}

# Create
if (-not $IsoPath) { throw "Create needs -IsoPath, a Windows 11 ISO (Microsoft's evaluation ISO works)." }
$IsoPath = (Resolve-Path $IsoPath).Path
if (Test-Vm) { throw "A VM named $Name already exists. Destroy it first, or pick another -Name." }
foreach ($f in "root.crt", "issuers\users-g1-p384.crt") {
  if (-not (Test-Path (Join-Path $script:PkiOut $f))) { throw "Missing pki\out\web\$f. Build the PKI first (pki\README.md)." }
}
if (Test-Path $Work) { Remove-Item -Recurse -Force $Work }
New-Item -ItemType Directory -Path $Work | Out-Null

$created = $false
try {
  # Payload CD
  $payload = Join-Path $Work "payload"
  New-Item -ItemType Directory -Path $payload | Out-Null
  Copy-Item (Join-Path $script:PkiOut "root.crt") $payload
  Copy-Item (Join-Path $script:PkiOut "issuers\users-g1-p384.crt") (Join-Path $payload "intermediate.crt")
  Copy-Item (Join-Path $PSScriptRoot "windows\rudrm-base-guest.ps1") $payload
  @{ hostIp = "10.0.2.2"; hostName = ([uri]$ServerOrigin).Host; serverOrigin = $ServerOrigin.TrimEnd("/")
     adminUser = $AdminUser; standardUser = $StandardUser; password = $Password } |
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
  $pwFile = Join-Path $Work "pw.tmp"
  Set-Content -Path $pwFile -Value $Password -NoNewline -Encoding ascii

  # VM
  Write-Host "Creating VM $Name..."
  Invoke-VBox createvm --name $Name --ostype Windows11_64 --register | Out-Null
  $created = $true
  Invoke-VBox modifyvm $Name --memory $MemoryMB --cpus $Cpus --firmware efi --tpm-type 2.0 `
    --graphicscontroller vboxsvga --vram 128 --nic1 nat --nat-localhostreachable1 on --audio-enabled off `
    --clipboard-mode bidirectional --drag-and-drop disabled --rtc-use-utc on | Out-Null
  # The host's repo, read-write, as drive S: in the guest once the Guest
  # Additions (installed by the guest script) are running.
  Invoke-VBox sharedfolder add $Name --name DRM --hostpath $script:Repo --automount --auto-mount-point=S: | Out-Null
  # Secure Boot: make the VM's store of UEFI settings, add Microsoft's keys and VirtualBox's
  # platform key, then turn it on. Windows 11 setup asks for it and for a TPM.
  Invoke-VBox modifynvram $Name inituefivarstore | Out-Null
  Invoke-VBox modifynvram $Name enrollmssignatures | Out-Null
  Invoke-VBox modifynvram $Name enrollorclpk | Out-Null
  Invoke-VBox modifynvram $Name secureboot --enable | Out-Null

  $disk = Join-Path (Get-VmDir) "$Name.vdi"
  Invoke-VBox createmedium disk --filename $disk --size ($DiskGB * 1024) --format VDI | Out-Null
  Invoke-VBox storagectl $Name --name SATA --add sata --controller IntelAhci --portcount 6 | Out-Null
  Invoke-VBox storageattach $Name --storagectl SATA --port 0 --device 0 --type hdd --medium $disk | Out-Null

  # The post-install step runs as SYSTEM at the end of Windows setup. It finds
  # the payload CD by its guest script and runs it. Encoded so that no quote
  # or percent sign has to survive VirtualBox's batch-file template.
  $find = 'foreach ($d in Get-PSDrive -PSProvider FileSystem) { $f = Join-Path $d.Root ''rudrm-base-guest.ps1''; ' +
          'if (Test-Path $f) { & $f; break } }'
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($find))
  $post = "powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand $encoded"

  Write-Host "Preparing the unattended install..."
  Invoke-VBox unattended install $Name "--iso=$IsoPath" "--user=$AdminUser" "--user-password-file=$pwFile" `
    "--full-user-name=RUDRM admin" "--hostname=$Name.test" "--image-index=$ImageIndex" `
    "--key=$ProductKey" "--additions-iso=$GuestAdditionsIso" "--post-install-command=$post" | Out-Null
  Remove-Item -Force $pwFile

  # After `unattended install`, which attaches its own DVDs to the SATA controller.
  Invoke-VBox storageattach $Name --storagectl SATA --port 5 --device 0 --type dvddrive --medium $payloadIso | Out-Null
  # The guest script installs the Guest Additions from this CD (the unattended
  # install's own --install-additions didn't install them).
  Invoke-VBox storageattach $Name --storagectl SATA --port 4 --device 0 --type dvddrive --medium $GuestAdditionsIso | Out-Null

  Invoke-VBox startvm $Name --type $(if ($Headless) { "headless" } else { "gui" }) | Out-Null

  # Microsoft's install media shows "Press any key to boot from CD or DVD" and
  # waits ~5s; with no keypress, EFI falls through to the empty disk and stops
  # at "no bootable device". Tap Enter over the first several seconds to start
  # the install hands-off. Harmless once Setup is running.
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
}

Write-Host ""
Write-Host "Started $Name. Windows now installs by itself (20 to 40 minutes, several restarts)."
Write-Host "  accounts  $AdminUser (administrator) and $StandardUser (standard), both with password '$Password'"
Write-Host "  done when C:\RUDRM\setup.log in the guest ends with 'base setup done'; then shut Windows down"
Write-Host "  clone     VBoxManage clonevm $Name --name <new name> --register --mode machine"
Write-Host "  server    must be up on this machine's port $(([uri]$ServerOrigin).Port) (deploy: docker compose up -d)"
Write-Host "  remove    .\tests\vm\windows-base-vm.ps1 -Action Destroy -Name $Name"
