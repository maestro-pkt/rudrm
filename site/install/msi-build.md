# Build the MSI

`build-msi.ps1` builds `out\rudrm-<version>.msi` from Release builds of rudrm-agent and the Word and
PowerPoint add-ins (`-NoBuild` to skip rebuilding). It needs WiX 7 (`dotnet tool install --global
wix`). WiX 7 refuses to build until you accept its Open Source Maintenance Fee EULA
(`wix eula accept wix7`, once per machine); the script doesn't do that for you. On the dev machine
it was accepted on 2026-12-08, at the user's request.

It installs into `Program Files\RUDRM`, per machine:

- `rudrm-agent.exe` (C runtime linked in, so it needs no Visual C++ redistributable;
  `agent/.cargo/config.toml`), and a sign-in Run entry (`HKLM\...\Run`, "RUDRM agent") that starts
  `rudrm-agent pipe-server --hide-console` in each user's session for the Office add-ins.
- The device service `RudrmDevice` (`rudrm-agent device-service`, LocalSystem, automatic start),
  the only process that holds the device key, and `C:\ProgramData\RUDRM\device`, readable by
  SYSTEM and Administrators only. It runs even before the machine is enrolled, and says so.
- `com.rudrm.agent.json`, the native messaging host manifest, registered for Chrome and Edge
  under `HKLM\SOFTWARE\{Google\Chrome,Microsoft\Edge}\NativeMessagingHosts\com.rudrm.agent`. Its
  `path` is relative (`rudrm-agent.exe`). It allows only the helper extension's fixed ID.
- The Word and PowerPoint add-ins (`Word\`, `PowerPoint\`), registered for all users under
  `HKLM\SOFTWARE\Microsoft\Office\<app>\Addins`, with `LoadBehavior` 3.
- Optional agent defaults in `HKLM\SOFTWARE\RUDRM\Agent`, from properties:

```
msiexec /i rudrm-0.9.0.msi SERVER=https://drm.example.com CABUNDLE="C:\ProgramData\RUDRM\ca-bundle.pem"
```

msiexec /i rudrm-0.10.1.msi SERVER=https://drm.local CABUNDLE=C:\RUDRM\ca-bundle.pem

msiexec /i rudrm-0.9.0.msi SERVER=https://drm.local CABUNDLE=C:\RUDRM\ca-bundle.pem EDGEEXTID=jhkemedbachcidmohmgpdjemkocgofnk

msiexec /i rudrm-0.9.1.msi SERVER=https://drm.local CABUNDLE=C:\RUDRM\ca-bundle.pem EDGEEXTID=jhkemedbachcidmohmgpdjemkocgofnk CHROMEEXTID=jhkemedbachcidmohmgpdjemkocgofnk

msiexec /i rudrm-0.9.1.msi SERVER=https://drm.local CABUNDLE=C:\RUDRM\ca-bundle.pem EDGEEXTID=jhkemedbachcidmohmgpdjemkocgofnk CHROMEEXTID=jhkemedbachcidmohmgpdjemkocgofnk /l\*v C:\RUDRM\install.log

msiexec /i rudrm-0.9.5.msi SERVER=https://drm.local CABUNDLE=C:\RUDRM\ca-bundle.pem EDGEEXTID=jhkemedbachcidmohmgpdjemkocgofnk CHROMEEXTID=jhkemedbachcidmohmgpdjemkocgofnk /l\*v C:\RUDRM\install.log

msiexec /i rudrm-0.9.6.msi SERVER=https://drm.local
CABUNDLE=C:\RUDRM\ca-bundle.pem EDGEEXTID=jhkemedbachcidmohmgpdjemkocgofnk CHROMEEXTID=jhkemedbachcidmohmgpdjemkocgofnk /l\*v C:\RUDRM\install.log

msiexec /i rudrm-0.9.7.msi SERVER=https://drm.local CABUNDLE=C:\RUDRM\ca-bundle.pem EDGEEXTID=jhkemedbachcidmohmgpdjemkocgofnk CHROMEEXTID=jhkemedbachcidmohmgpdjemkocgofnk /l\*v C:\RUDRM\install.log

msiexec /i rudrm-1.0.0.msi SERVER=https://drm.local:8443 CABUNDLE=C:\RUDRM\ca-bundle.pem

To build:

```
deploy/msi/build-msi.ps1 -Version 0.9.4 -IncludeDevExtensionId -ChromeExtensionId jhkemedbachcidmohmgpdjemkocgofnk -EdgeExtensionId jhkemedbachcidmohmgpdjemkocgofnk
```

```
deploy/msi/build-msi.ps1 -Version 1.0.1
-EdgeExtensionId haladcckmbghcakifkgfmkkldpfpjbei
```

Group Policy (`deploy/policy`) overrides any of them. The helpers use the service's key only with
these machine settings, never with `--config` or `RUDRM_AGENT_CONFIG`.

`DEVICEID` and `DEVICEKEY` (a PEM path) are for a machine without the service's own key: the
helpers then read that file themselves, so anyone who can run them can copy the key. Leave them
unset on real machines.

**What it doesn't do:**

- **Enroll the device.** Nothing to run: the service enrols itself. A company certificate admits it at once (set `MachineCertIssuer`, `DEVICE_ENROL_CA_DIR` on the server); otherwise approve it in **Admin → Devices**. See [people and devices guide](/configure/people).
- **Make Office trust the add-ins.** They're signed with whatever certificate the build used. On
  the dev machine that's a self-signed certificate, so each user gets Office's trust prompt. For
  production, sign with a real code-signing certificate and push it to Trusted Publishers by
  policy.
- **Install the browser extension.** That's `ExtensionInstallForcelist`, in `deploy/policy`.
- **Authenticode-sign** `rudrm-agent.exe` or the MSI.

**Verified (2026-12-08):**

- **Built:** `rudrm-0.9.0.msi`, 2 MB.
- **Validation:** `wix msi validate` (Windows Installer's ICE rules) passes.
- **Contents:** decompiling it back (`wix msi decompile`) shows the expected file, registry and
  conditional-setting entries.

**Not verified:** installing it. Installing changes the machine (HKLM, Program Files, Office), so
do it on a test machine or VM. Then check:

- the add-ins load in Word and PowerPoint;
- `chrome://extensions` shows the helper talking to the agent;
- the Run entry starts the pipe server at sign-in;
- uninstall removes it all.

## One installer, three features (2026-12-14)

Features `TierD` > `Office` > `TierE`, setup page for the server address and CA, properties
`SERVER`, `CABUNDLE`, `TRUSTCA`, `WRITEBROWSERPOLICY`, `MACHINECERTISSUER`, and the store extension
IDs fixed at build time (`build-msi.ps1 -ChromeExtensionId ... -EdgeExtensionId ...`): see
[Windows install guide](/install/windows-msi) for people and IT, [extension publishing guide](/install/extension-publishing) for the stores.
`rudrm-setup.ps1` (custom actions) copies and trusts the CA and writes browser policy, recording
exactly what it added. `check-msi.ps1 [-Msi path]` inspects a built MSI's tables (features,
conditions, protocol, setup page). Building needs the WiX UI extension:
`wix extension add -g WixToolset.UI.wixext/7.0.1`.

## Release everything to Forgejo

`deploy/release.ps1 -Version 1.0.1` builds the server container (`server/Dockerfile`, target
`prod`), the MSI above and the extension store package, then publishes them to the Forgejo project
named by `git remote get-url origin`:

- the image goes to the project's container registry as `<host>/<owner>/<repo>:1.0.1` and `:latest`;
- release `v1.0.1` gets the MSI, the extension zip and `SHA256SUMS-1.0.1.txt` as attachments.

Set `FORGEJO_TOKEN` first (an access token with `write:repository` and `write:package`; use
`FORGEJO_USER` or `-User` if the registry login isn't the repo owner). Pass the same
`-ChromeExtensionId` / `-EdgeExtensionId` as for `build-msi.ps1`. `-NoUpload` builds and touches
nothing remote.

Before it builds, the script checks the token, a clean working tree, that `HEAD` is pushed (the
release tag points at it) and that the release doesn't exist yet. It never overwrites a release.
The `prod` image carries the encrypted `.env` only; supply `DOTENV_PRIVATE_KEY` when you run it.
