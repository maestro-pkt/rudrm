# RUDRM endpoint MSI — build notes

The operator-facing installer documentation (features, properties, what setup does) is on
the site: **[Windows install (MSI)](../../site/install/windows-msi.md)** and
**[Building the MSI](../../site/install/msi-build.md)**. This README keeps only the build
prerequisites and maintainer notes that live with the WiX sources.

## Prerequisites

- WiX 7: `dotnet tool install --global wix`, plus the UI extension:
  `wix extension add -g WixToolset.UI.wixext/7.0.1`.
- WiX 7 refuses to build until you accept its Open Source Maintenance Fee EULA
  (`wix eula accept wix7`, once per machine); the build script does not do that for you.

## Build

```powershell
deploy/msi/build-msi.ps1 -Version <x.y.z> `
  [-ChromeExtensionId <id>] [-EdgeExtensionId <id>] [-IncludeDevExtensionId] [-NoBuild]
```

- Builds Release `rudrm-agent` and the Word/PowerPoint/Outlook add-ins, then
  `out\rudrm-<version>.msi` (`-NoBuild` skips rebuilding them).
- Store extension IDs are fixed at build time with `-ChromeExtensionId`/
  `-EdgeExtensionId` (the dev/unpacked ID is `jhkemedbachcidmohmgpdjemkocgofnk`; store
  builds get their listing IDs — `deploy/release.ps1` defaults the Edge store ID).
- Validate a built MSI without installing: `deploy/msi/check-msi.ps1 [-Msi path]`
  (features, conditions, protocol, setup page, ICE-style table checks).

## Maintainer notes

- `DEVICEID`/`DEVICEKEY` (a PEM path) exist for test machines without the device
  service's own key: helpers then read that file themselves, so anyone who can run them can
  copy the key. Leave them unset on real machines.
- The MSI does not enroll the device (the service enrolls itself), contain the browser
  extension (with a store ID built in, it writes the `ExtensionInstallForcelist` policy and the
  browser fetches it), or Authenticode-sign `rudrm-agent.exe` or the MSI. Signed add-ins for production need a real code-signing
  certificate pushed to Trusted Publishers by policy.
- Wizard art: `art/dialog.bmp` (welcome/finish), `art/banner.bmp` (all other pages), in the
  brand colors from `docs/brand/logo/theme.md`. To change them, edit the SVG beside each,
  run `art/render-art.ps1` (needs Edge) and commit the BMPs. The **Installed apps** icon is
  `agent/assets/rudrm.ico`.
- Installing changes the machine (HKLM, Program Files, Office): test installs belong on a
  test VM, never the dev machine. The P11-20…29 install checks are tracked in
  `site/verify/test-plan.md`.
