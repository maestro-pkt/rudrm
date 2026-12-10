# PQ-DRM endpoint MSI

`build-msi.ps1` builds `out\pq-drm-<version>.msi` from Release builds of drm-agent and the Word and
PowerPoint add-ins (`-NoBuild` to skip rebuilding). It needs WiX 7 (`dotnet tool install --global
wix`). WiX 7 refuses to build until you accept its Open Source Maintenance Fee EULA
(`wix eula accept wix7`, once per machine); the script doesn't do that for you. On the dev machine
it was accepted on 2026-12-08, at the user's request.

It installs into `Program Files\PQ-DRM`, per machine:

- `drm-agent.exe`, and a sign-in Run entry (`HKLM\...\Run`, "PQ-DRM agent") that starts
  `drm-agent pipe-server --hide-console` in each user's session for the Office add-ins.
- `com.pq_drm.agent.json`, the native messaging host manifest, registered for Chrome and Edge
  under `HKLM\SOFTWARE\{Google\Chrome,Microsoft\Edge}\NativeMessagingHosts\com.pq_drm.agent`. Its
  `path` is relative (`drm-agent.exe`). It allows only the helper extension's fixed ID.
- The Word and PowerPoint add-ins (`Word\`, `PowerPoint\`), registered for all users under
  `HKLM\SOFTWARE\Microsoft\Office\<app>\Addins`, with `LoadBehavior` 3.
- Optional agent defaults in `HKLM\SOFTWARE\PQ-DRM\Agent`, from properties:

```
msiexec /i pq-drm-0.9.0.msi SERVER=https://drm.example.com CABUNDLE="C:\ProgramData\PQ-DRM\ca-bundle.pem" ^
        DEVICEID=<uuid from enrollment> DEVICEKEY="C:\ProgramData\PQ-DRM\device.key"
```

Group Policy (`deploy/policy`) overrides any of them.

**What it doesn't do:**

- **Enroll the device.** The device key and cert come from the PKI; put the key somewhere only
  SYSTEM and the device's users can read.
- **Make Office trust the add-ins.** They're signed with whatever certificate the build used. On
  the dev machine that's a self-signed certificate, so each user gets Office's trust prompt. For
  production, sign with a real code-signing certificate and push it to Trusted Publishers by
  policy.
- **Install the browser extension.** That's `ExtensionInstallForcelist`, in `deploy/policy`.
- **Run the agent as a Windows service.** There's no service yet (threat model T-15). The Run
  entry starts a per-user process at sign-in.

**Verified (2026-12-08):**

- **Built:** `pq-drm-0.9.0.msi`, 2 MB.
- **Validation:** `wix msi validate` (Windows Installer's ICE rules) passes.
- **Contents:** decompiling it back (`wix msi decompile`) shows the expected file, registry and
  conditional-setting entries.

**Not verified:** installing it. Installing changes the machine (HKLM, Program Files, Office), so
do it on a test machine or VM. Then check:

- the add-ins load in Word and PowerPoint;
- `chrome://extensions` shows the helper talking to the agent;
- the Run entry starts the pipe server at sign-in;
- uninstall removes it all.
