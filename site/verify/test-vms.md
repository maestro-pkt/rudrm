# Test machines

Two scripts that stand up a disposable machine holding one person's RUDRM keys, already
installed, and tear it down again. Both reach the server running on this machine as
`https://drm.local:8443`, so start the stack first (`docker compose --profile pki up -d` in
`deploy/`).

| Script              | Machine                                                                    | Use it for                                                             |
| ------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `linux-browser.ps1` | Docker container: Debian 12, Chromium, shown through noVNC in your browser | Tier D viewer and console from Linux. Ready in a minute                |
| `windows-vm.ps1`    | VirtualBox VM: Windows 11 from your ISO, Edge                              | Tier D from a clean Windows machine; with `-Msi`, the MSI install test |

## Choosing the keys

Both scripts take the keys the same way (`common.ps1`); give exactly one:

| Parameters                         | Keys used                                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `-User bob`                        | `pki\out\classical\users\bob.{crt,key}`. Works for alice, bob, carol, and anyone added with `pki\user-pki.ps1 add <email>` (`-User <email>`) |
| `-CertPath me.crt -KeyPath me.key` | Any PEM pair issued by the classical intermediate                                                                                            |
| `-P12Path me.p12 -P12Password ...` | An existing bundle                                                                                                                           |

The script repacks them into a new `.p12` with a random password, copies that and the classical
root and intermediate certificates into the machine, and deletes its own temporary copy. The
machine imports them on first start and then deletes the `.p12` too. Only the person's
certificate is installed. The server still has to know the person: enrollthe certificate in
**Admin → People** first (see [people and devices guide](/configure/people)).

## Linux: `linux-browser.ps1`

```powershell
.\tests\vm\linux-browser.ps1 -User bob                 # build, import, open noVNC
.\tests\vm\linux-browser.ps1 -Action Status -User bob
.\tests\vm\linux-browser.ps1 -Action Destroy -User bob # add -RemoveImage to drop the image too
```

The container is named `rudrm-browser-<user>` (`-Name` to change it). noVNC is on
`http://127.0.0.1:6080/` (`-Port` for a second container). Chromium opens the server, with
`drm.local` pointing at this machine (Docker's `host-gateway`). A Chromium policy picks the
RUDRM certificate for that address, so there's no certificate prompt.

- **noVNC has no password.** It listens only on 127.0.0.1, but anything on this machine can open
  it and browse as that person.
- **Chromium runs with `--no-sandbox`**, because Docker's default seccomp profile blocks the user
  namespaces Chromium's sandbox needs. That's fine for a throwaway test box, not for real use.

Verified 2026-12-09 with bob:

- Chromium 156 reached the server over the hybrid post-quantum key exchange.
- The certificate was picked by itself, and the landing page said "Signed in as Bob".
- Destroy removed the container.

## Windows 11: `windows-vm.ps1`

```powershell
.\tests\vm\windows-vm.ps1 -IsoPath D:\iso\Win11_Eval.iso -User bob
.\tests\vm\windows-vm.ps1 -IsoPath D:\iso\Win11_Eval.iso -User bob -Msi .\deploy\msi\out\rudrm-0.9.0.msi
.\tests\vm\windows-vm.ps1 -Action Status       # or Start, Stop
.\tests\vm\windows-vm.ps1 -Action Destroy
```

**You provide the ISO.** Microsoft's Windows 11 Enterprise evaluation ISO works without a
product key. On a multi-edition ISO, `-ImageIndex` picks the edition (default 1).

**What Create does:**

1. Builds a payload CD in Docker (xorriso) with the keys and `windows\rudrm-guest.ps1`.
2. Creates `rudrm-win11` with EFI, Secure Boot, TPM 2.0, 4 GB RAM, 2 CPUs, a 64 GB dynamic disk
   and NAT.
3. Runs VirtualBox's unattended install with the Guest Additions, and starts the VM.

Windows installs by itself in 20 to 40 minutes. The script prints the test user (`tester`) and
a random password, which is also kept in `%LOCALAPPDATA%\RUDRM-test-vms\rudrm-win11\`.

**Inside the guest:**

- **At the end of setup (as SYSTEM)**, the guest script:
  - trusts the RUDRM root;
  - adds `10.0.2.2 drm.local` to `hosts` (10.0.2.2 is this machine as seen through VirtualBox
    NAT);
  - sets the Edge policy `AutoSelectCertificateForUrls` for the server;
  - installs the MSI, when there is one, with `SERVER` and `CABUNDLE` set.
- **At `tester`'s first sign-in**, it imports the `.p12` into the user's store (key not
  exportable), deletes it, and puts a **RUDRM** shortcut on the desktop.
- **The log** is `C:\RUDRM\setup.log`, with `msi-install.log` beside it.

**Requirements and limits:**

- **Edge must be 131 or later** for the X25519MLKEM768 key exchange, which is the only one the
  server accepts. An older ISO's Edge updates itself once the VM is online.
- **Tier E needs more than the MSI.** It also needs an enrolled device key
  ([people and devices guide](/configure/people)), and the browser extension pushed by policy
  (`deploy/msi/README.md`). The script doesn't do either. The device service's checks are
  `tests/manual/agent-service.ps1` (test plan P9-65 to P9-69).

**Verified 2026-12-09:**

- All four scripts parse; the guest script also parses in Windows PowerShell 5.1, which is what
  the guest runs.
- A Create run against a dummy ISO built the payload CD (its listing showed the files) and created
  and configured the VM.
- VirtualBox's unattended step then refused the dummy ISO, and the script rolled back: the VM, its
  disk, the work folder and the temporary keys were all gone.

**Real install, 2026-12-10** (Windows 11 ISO, image 1, `-User goober`):

- Setup ran unattended. The post-install command ran as SYSTEM and found the payload CD; the log
  shows `machine stage done`, and the root and intermediate are in `LocalMachine\Root` and `\CA`.
- At the tester's sign-in the user stage imported `CN=goober@rudrm.test` into `CurrentUser\My`
  with its private key, deleted the .p12 and its password, and wrote the desktop shortcut.
- Edge 158 opened `https://drm.local:8443/` with no certificate prompt and showed "Signed in as
  Goober".
- `VBoxManage guestcontrol run` hung against this guest, so the checks were made by typing into
  it (`controlvm keyboardputstring`) and reading `controlvm screenshotpng`.

**Not yet verified:** the `-Msi` install, and Tier D or Tier E viewing from the VM.

If the guest has no `C:\RUDRM\setup.log` after setup, run `rudrm-guest.ps1 -Stage machine` from
the CD as administrator.

---

I wrote the new script, tests/vm/windows-base-vm.ps1, plus a guest script, tests/vm/windows/rudrm-base-guest.ps1. Both parse cleanly, and -Action Destroy runs on a VM that doesn't exist. I haven't done a Create run, so the 20–40 minute Windows install is untested.

Create the base VM:
.\tests\vm\windows-base-vm.ps1 -IsoPath D:\iso\Win11_Eval.iso
The VM is named rudrm-win11-base by default, or whatever you pass as -Name. It uses the same VirtualBox setup as windows-vm.ps1: EFI, Secure Boot, TPM 2.0 and NAT.

What the base VM gets:

- admUser: password test, created by VirtualBox's unattended install. The guest script also makes sure it is in Administrators.
- user: password test, a standard user created by the guest script.
- Reaching the server: drm.local maps to 10.0.2.2 in the hosts file, and the RUDRM root and intermediate CAs are trusted. An Edge policy picks the RUDRM client certificate for https://drm.local:8443 automatically once one is in a user's store. There is also a RUDRM shortcut on the desktop.
- CA bundle for the MSI: C:\RUDRM\ca-bundle.pem, which is what the MSI's CABUNDLE property needs.
- Left out: no MSI and no user keys. The script also never runs user-pki, since it needs no person's certificate.

Making a clone: when C:\RUDRM\setup.log in the guest ends with base setup done, shut Windows down and run:
VBoxManage clonevm rudrm-win11-base --name rudrm-bob --register --mode machine
In the clone, sign in as admUser and install the MSI with SERVER=https://drm.local:8443 CABUNDLE=C:\RUDRM\ca-bundle.pem. Then sign in as user and import that person's keys.

- Shared computer name: clones keep the base's computer name and SID. That's fine on NAT, but don't join them to a domain.
- Cleanup: -Action Destroy -Name &lt;name&gt; removes the base VM, its disk and the work folder. Destroy clones by name with the same command.

I made this a new script with its own copy of the VirtualBox helper code, as you asked, rather than adding a mode to windows-vm.ps1. I reused common.ps1 only to find the PKI folder.

❯ also the base vm should have bidirectional copy/paste with the host os, numlock on, and mount the S:\DRM directory from the host. This may require the base vm installing the virtualbox guest additions during creation.

I added all three to the base VM script. I haven't built a VM with the changes, so none of them have been tested in a guest.

I only checked that both scripts parse and that VirtualBox 7.1.6 accepts the sharedfolder add options.

- Copy/paste: the clipboard is now two-way (--clipboard-mode bidirectional). Drag and drop stays off. It only works once the Guest Additions are running.
- Guest Additions: the unattended install already installs them, because the script passes --install-additions. Nothing extra was needed.
- Host folder: S:\DRM appears in the guest as drive S:. It is mounted read-write and automounted once the Guest Additions load.
- NumLock:
  - The guest script turns it on at the sign-in screen and for every new account, including admUser and user.
  - It also turns off Fast Startup, because Fast Startup makes Windows restore the old NumLock state instead.

The guest can change anything under S:\DRM, including pki\out and server\.env.keys. If you'd rather it be read-only, add --readonly to the sharedfolder add line in tests/vm/windows-base-vm.ps1. I left it writable so you can copy built MSIs and certificates into the guest.

The files changed are tests/vm/windows-base-vm.ps1 and tests/vm/windows/rudrm-base-guest.ps1.

```
Building the payload CD...
Creating VM rudrm-win11-base...
Preparing the unattended install...
Starting the install...

Started rudrm-win11-base. Windows now installs by itself (20 to 40 minutes, several restarts).
  accounts  admUser (administrator) and user (standard), both with password 'test'
  done when C:\RUDRM\setup.log in the guest ends with 'base setup done'; then shut Windows down
  clone     VBoxManage clonevm rudrm-win11-base --name <new name> --register --mode machine
  server    must be up on this machine's port 8443 (deploy: docker compose --profile pki up -d)
  remove    .\tests\vm\windows-base-vm.ps1 -Action Destroy -Name rudrm-win11-base
```
