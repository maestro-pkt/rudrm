# Install on a Windows PC (MSI)

This page is for the administrator or IT team putting RUDRM on PCs. When you finish, the PC has what
its user needs and you have checked that it works. The order is: choose what to install, gather the
three things setup needs, install, check, then hand each person their certificate. Building the
installer is a different job: see [Build the MSI](/install/msi-build).

One installer, `rudrm-<version>.msi`, for every kind of user. It installs **per machine**, so it
needs an administrator, either IT pushing it (Intune, Group Policy, SCCM) or an administrator
running it by hand. Pick what the person needs:

| Choice | Feature                      | What the person can do                                                | What gets installed                                                                                 |
| ------ | ---------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **A**  | `TierD`                      | View Tier D content in Chrome or Edge                                 | Settings (server address) and the RUDRM CA. Nothing else                                            |
| **B**  | `TierD` + `Office`           | A, plus copy clips into Word and PowerPoint, and read them in Outlook | The agent, the device service, the Word, PowerPoint and Outlook add-ins                             |
| **C**  | `TierD` + `Office` + `TierE` | B, plus open Tier E content in the protected viewer                   | The browser host registration, the `rudrm://` link handler, and (when set up) the browser extension |

**Pictures in PowerPoint.** PowerPoint can only insert a picture from a file, so the `Office`
feature writes each clipped picture as a plaintext PNG in `%LOCALAPPDATA%\RUDRM\tmp` for a few
milliseconds. The folder is private to the signed-in user, the file is zeroed and deleted straight
away, and leftovers are removed when PowerPoint starts ([threat model](/security/threat-model), T-29).
Word needs no file.

`Office` needs `TierD`, and `TierE` needs `Office`: the protected viewer is the agent, and Tier E
needs the enrolled device. The device enrolls itself after install (see [Enroll a device](/configure/devices)).

## 1. What you need first

- **Server address**: where your RUDRM server answers, for example `https://drm.example.com`.
  It must start with `https://`. It is never `localhost` in production.
- **CA file** (PEM): the CA that signed the server's certificate and people's certificates.
  Required for B and C. For A it is optional if the server's certificate is already trusted.
- For C: the protected viewer connects **directly** to the server. It ignores the system proxy.
- For C: the **Microsoft Edge WebView2 Runtime** (built into current Windows 11 and Microsoft 365).
- For B and C: a TPM 2.0 on the PC (the device key lives there). Without one, an administrator has to approve the PC.

## 2. Install by hand (an administrator)

Double-click the MSI. Pick the features in the tree (A is `TierD` only), then on **Your RUDRM
server** enter the address, the full path of the CA file, and tick **Trust this CA on this PC** if
browsers should accept the server's certificate through it. Setup refuses an address that does not
start with `https://`, and asks for the CA file when Office or Tier E is chosen.

Setup runs the CA and browser-policy steps as SYSTEM, so the CA file must be readable by the
machine account (a local path or a share the computer can read, not a mapped drive letter). On
fleets whose PowerShell execution policy is set by Group Policy to `AllSigned` or `RemoteSigned`,
that policy overrides the installer's `-ExecutionPolicy Bypass` and refuses the unsigned
`rudrm-setup.ps1`; sign the script or allow it by policy first. The server address must be
`https://host[:port]` with no path (the extension serves `https://host/viewer/...`).

**The last page** says whether this PC can open protected content:

| Line       | What it says                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| TPM chip   | TPM 2.0 found, too old (1.2), or not found. Finding a TPM isn't the same as verifying it: only the server can check that it is genuine |
| Enrollment | One of the results below                                                                                                               |

| Enrollment result                       | Meaning                                                                                                                                                                                                          |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enrolled                                | The server accepted this PC.                                                                                                                                                                                     |
| Waiting for an administrator's approval | Shows the approval code and why the PC wasn't approved automatically, for example no TPM 2.0, or a TPM the server couldn't verify. Approve it under **Admin → Devices** ([Enroll a device](/configure/devices)). |
| Rejected by an administrator            | An administrator turned this PC down.                                                                                                                                                                            |
| Not enrolled yet                        | The server couldn't be asked, and why. The PC tries again every 5 minutes.                                                                                                                                       |
| No answer yet                           | Nothing came back within 90 seconds. Look at "Device:" in the tray menu later.                                                                                                                                   |
| Not needed                              | You chose A only, which doesn't enroll the PC.                                                                                                                                                                   |

A silent install (`/qn`) shows no pages. Read the same result from
`C:\ProgramData\RUDRM\enrollment.json`: `status`, `code` and `reason`.

## 2. Or install by script (IT)

```bat
msiexec /i rudrm-0.10.0.msi /qn ADDLOCAL=TierD,Office,TierE ^
  SERVER=https://drm.example.com CABUNDLE=\\files\rudrm\ca.pem TRUSTCA=1 /l*v C:\RUDRM\install.log
if ($LASTEXITCODE -ne 0) { throw "RUDRM setup failed ($LASTEXITCODE); see C:\RUDRM\install.log and C:\ProgramData\RUDRM\msi-setup.log" }
```

`ADDLOCAL=TierD` is A, `ADDLOCAL=TierD,Office` is B, the line above is C. Without `ADDLOCAL` you
get everything. A silent install without `SERVER=` fails; so does B or C without `CABUNDLE=`.
`/qn` shows no dialogs by design, but a failure is never silent: every install writes a verbose
Windows Installer log (the `/l*v` file above, or the newest `MSI*.LOG` in the installing user's
`%TEMP%` folder when no `/l` is given) and returns a nonzero exit code; check it, as above.

The setup page checks that the server address starts with `https://` and, for B and C, that a CA
path was entered. The file itself is validated during install by the setup script: it must be a
full path to a PEM certificate file that exists and can be read. If it is wrong, the install rolls
back and the exact reason is the last line of `C:\ProgramData\RUDRM\msi-setup.log` (and in the MSI
log). The setup script runs as the SYSTEM account, so use a local disk or a share the computer
account can read. A drive letter mapped for your own sign-in is refused. An installer built with
`build-msi.ps1 -Server … -CaBundle …` already carries both values (see
[build the MSI](/install/msi-build)); the usual properties still override them per install.

### If setup fails

- `C:\ProgramData\RUDRM\msi-setup.log`: the setup script's reason (bad `CABUNDLE`, unreadable CA
  file, browser policy refused, and so on). Also holds a `WARNING` line, on an install that
  otherwise succeeds, when the bundle's roots are not trusted on this PC and `TRUSTCA` was not set,
  or when Tier E or Office was selected and no TPM 2.0 was detected (an administrator then has to
  approve the PC before those work).
- The newest `MSI*.LOG` in the installing user's `%TEMP%` folder: the verbose Windows Installer
  log of the whole install, written for every install (interactive or `/qn`). `/l*v <path>` names
  a fixed file instead.
- Event Viewer, Windows Logs, Application, source `MsiInstaller`: events 11708/1033 with the
  final status (1603 and friends); a specific error (for example 11925, insufficient privileges)
  also gets its own event naming it.

| Property                | Default                  | Meaning                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SERVER`                | none (required)          | The server's address, `https://...`. Written to `HKLM\SOFTWARE\RUDRM\Agent\Server`, and to the extension's managed setting                                                                                                                                                                                                                                                                  |
| `CABUNDLE`              | none (required for B, C) | Path of the PEM CA file. Copied to `C:\ProgramData\RUDRM\ca-bundle.pem`; the agent reads the copy                                                                                                                                                                                                                                                                                           |
| `TRUSTCA`               | off                      | `1` trusts the bundle's root certificates machine-wide (browsers then accept the server). Only roots it added are ever removed again. Off (or unset), setup checks whether the bundle's roots are already in the machine store. If they are not, it warns in the MSI log and `msi-setup.log`, and browsers then show "Your connection isn't private" for the server until the CA is trusted |
| `WRITEBROWSERPOLICY`    | `1`                      | `0` writes no browser policy: for fleets that manage Chrome/Edge policy centrally (below)                                                                                                                                                                                                                                                                                                   |
| `MACHINECERTISSUER`     | none                     | Common name of your company CA, so PCs enroll with their machine certificate and nobody approves them ([Enroll a device](/configure/devices))                                                                                                                                                                                                                                               |
| `DEVICEID`, `DEVICEKEY` | none                     | **Test machines without a TPM only.** Never shown in setup                                                                                                                                                                                                                                                                                                                                  |

Upgrade the server first: a newer agent shows no clips against an older server.

**Upgrades** keep what is installed and what was configured: run the new MSI over the old one with
no properties and it keeps the same features, server, CA, whether the CA is trusted, the machine
certificate issuer and the test-machine device settings. (If the old CA file is gone, the copy
in `C:\ProgramData\RUDRM` is kept.) Changing features through Modify does not write browser
policy; removing Tier E that way removes its policy. A 0.9.x install (which had everything)
becomes A+B+C.

**Uninstall** removes what the installer wrote: files, registry, the browser policy values and the
root certificates it added. It does not remove `C:\ProgramData\RUDRM\device` (the device key), so a
reinstall needs no new enrollment, and it leaves any policy or root someone else set.

## 3. Check the install

On the PC, in an elevated PowerShell:

```powershell
# Tier E and Office only: Status should be Running
Get-Service RudrmDevice
Get-ItemProperty HKLM:\SOFTWARE\RUDRM\Agent | Select Server, CaBundle
```

Then, as the person, open the server's address in Chrome or Edge. For Tier E and Office, the device
enrolls itself shortly after the service starts (it retries if the server is unreachable) and appears under Admin → Devices on the server
([Enroll a device](/configure/devices)). If something is off, see [Troubleshooting](/maintain/troubleshooting).

## 4. Each person's certificate

Setup never touches personal certificates. Each person double-clicks their `.p12` file, chooses
**Current User**, enters the file's password, and lets Windows place it in the **Personal** store.
Mark the key **not exportable** if the option is offered. Chrome and Edge then offer it when the
server asks.

## 5. The browser extension and Tier E

Tier E opens in the agent's own protected window. There are two ways to start it from the browser:

1. **The extension** (preferred): installed by browser policy from the Chrome Web Store / Edge
   Add-ons, and told the server's address by policy. The installer writes both (feature `TierE`,
   when this installer was built with our store IDs; [extension publishing guide](/install/extension-publishing)).
2. **A `rudrm://` link**: always available with feature `TierE`. The viewer page offers an
   **Open in protected viewer** link; the browser asks to open the RUDRM agent (the installer
   adds the server's origin to the browsers' `AutoLaunchProtocolsFromOrigins`, merged with any
   entries already there, so the prompt goes away; **not yet verified in a browser**).

If a PC has the agent but no extension, Tier E still works through the link.

### Installing the extension by hand (self-hosted, without a store listing)

The installer writes the extension policy only when it was built with store IDs
(`build-msi.ps1 -ChromeExtensionId ... -EdgeExtensionId ...`; the Edge one defaults to the RUDRM
store listing). Without that build, force-install the packed `.crx` with the browser's
`ExtensionInstallForcelist` policy from a location you host. Without the extension the viewer
shows a notice and the **Open in protected viewer** link still works.

**For IT** (every PC, no user steps):

1. Force-install the packed `.crx` via `ExtensionInstallForcelist` (above), or rebuild the
   installer with your store IDs once you have them.
2. The extension ID depends on the build: the dev/unpacked ID is
   `jhkemedbachcidmohmgpdjemkocgofnk`; store builds get the listing's ID. Install RUDRM with
   `EDGEEXTID=`/`CHROMEEXTID=` set to the ID of the build you deploy, so the installer writes
   the server address under that ID (`edge://policy` should show `server` for it).

**For a user on one PC** (needs a manual-install build of the MSI, built with `-IncludeDevExtensionId`: it puts the folder in `C:\Program Files\RUDRM\extension`, and doesn't force-install from a store):

1. Open `edge://extensions` (or `chrome://extensions`) and turn on **Developer mode**.
2. Choose **Load unpacked** and pick `C:\Program Files\RUDRM\extension`.
3. Check that the ID shown is `jhkemedbachcidmohmgpdjemkocgofnk`, then reload the RUDRM page.

If Edge says "your organization blocks" the extension, an `ExtensionSettings` or
`ExtensionInstallBlocklist` policy applies to that ID (or a force-install entry for it exists): allow
the ID there. If it says native messaging is forbidden, the extension's ID isn't the one in
`com.rudrm.agent.json`, or a `NativeMessagingBlocklist` policy applies: add `com.rudrm.agent` to
`NativeMessagingAllowlist`.

Chrome 137 and later branded builds ignore command-line loading, but **Load unpacked** still
works. Unpacked extensions show a warning at browser start; a force-installed one does not.

## 6. Chrome/Edge policy on managed fleets

With `WRITEBROWSERPOLICY=1` the installer adds, per browser (`HKLM\SOFTWARE\Policies\...`): an
`ExtensionInstallForcelist` entry (slot 9001 or the next free one), the extension's `server` value
and `AutoLaunchProtocolsFromOrigins` for `rudrm` (the last one even without store IDs, so the link path works). It never edits another entry, and a `server` value IT already set is left alone. Builds for customers do not allow the development extension ID to call the agent (`build-msi.ps1 -IncludeDevExtensionId` for a test PC). A Group Policy or
Intune policy that manages the same lists **removes values it did not write**, so such fleets
should install with `WRITEBROWSERPOLICY=0` and set the same three policies centrally
(`deploy/policy/browser-policies.json`).

Force-installing a Web Store extension works on PCs that are not domain-joined, but the browser
then shows "managed by your organization".
