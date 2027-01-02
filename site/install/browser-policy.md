# Enterprise policy templates

Templates for pushing RUDRM's settings and a browser lockdown to managed PCs with Group Policy or Intune. There are two halves:

| File                                           | What it sets                                                                                                                                                    | How to deploy                                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `rudrm.admx`, `en-US/rudrm.adml`               | rudrm-agent's settings (`Server`, `CaBundle`, `MachineCertIssuer`, and (test machines only) `DeviceId`, `DeviceKey`) under `HKLM\Software\Policies\RUDRM\Agent` | Group Policy: copy both into the central store (`PolicyDefinitions` and `PolicyDefinitions\en-US`), then _Computer Configuration → Administrative Templates → RUDRM → Endpoint agent_. Intune: import the ADMX (Devices → Configuration → Import ADMX), then a profile from it |
| `browser-policies.json` + `browser-policy.ps1` | Chrome and Edge lockdown for Tier E machines (below)                                                                                                            | `browser-policy.ps1 -ServerOrigin … -UpdateUrl …` writes `out\rudrm-browser-policy.reg` for Group Policy Preferences or import. With `-Apply` (elevated) it writes the registry directly; use that as an Intune platform script                                                |

The agent reads its settings in this order: `--config`/`RUDRM_AGENT_CONFIG`, then this policy key,
then `HKLM\Software\RUDRM\Agent` (the MSI's defaults), then `rudrm-agent-config.json` next to the
exe (`agent/src/config.rs`). `DeviceId` and `DeviceKey` point the agent at a PEM device key
file for **test machines only** (the `--allow-any-client` dev setup); on fleet machines the
device service makes and holds its own keys and enrolls itself, so leave both unset there.
Where they are used they are per device: set them with item-level targeting or the MSI, not
for a whole group.

## Browser lockdown

| Policy (Edge name if different)                       | Value                                                        | Why                                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ExtensionInstallForcelist                             | the helper's ID; your update URL                             | Install the Tier E helper and keep it installed                                                                                                                |
| 3rdparty extension policy `server`                    | the server origin                                            | Tells the one-build extension which server's pages it may serve (`extension/managed_schema.json`)                                                              |
| AutoLaunchProtocolsFromOrigins                        | `{"allowed_origins":["<server origin>"],"protocol":"rudrm"}` | Opens the protected viewer from a `rudrm://` link without a prompt. One JSON value holding a list: merge with entries you have (not yet verified in a browser) |
| ExtensionSettings                                     | block `*`, force-install the helper                          | Other extensions could read the viewer page. Add an allowlist for ones you need                                                                                |
| DeveloperToolsAvailability                            | 2                                                            | No DevTools                                                                                                                                                    |
| PrintingEnabled                                       | 0                                                            | No printing                                                                                                                                                    |
| ScreenCaptureAllowed                                  | 0                                                            | No page-initiated screen capture                                                                                                                               |
| URLBlocklist                                          | `view-source:*`                                              | No view-source                                                                                                                                                 |
| IncognitoModeAvailability (InPrivateModeAvailability) | 1                                                            | No private windows, where the helper may not run                                                                                                               |
| AutoSelectCertificateForUrls                          | the server origin, filtered to the RUDRM issuer              | The user's client cert is picked without a prompt                                                                                                              |

The issuer is `RUDRM Users CA (users-g1-p384)` unless you pass `-IssuerCn`. A test PKI's is
`TEST ONLY <organization> Users CA (users-g1-p384)`.

**Limits.** plan.md asks for DevTools and printing to be off "for the viewer origin"; neither
browser can scope these policies to one site, so they apply to all of them. Decide whether that
fits the machines you target. None of these stops a screenshot: on Tier E that's the agent's job
(capture exclusion), and on Tier D nothing can (see [threat model](/security/threat-model)).

For unpacked/dev builds the extension ID is fixed (`jhkemedbachcidmohmgpdjemkocgofnk`) by the
public `key` in `extension/manifest.json`; the matching private key is in `extension/.signing/`
(not committed). Keep it with your other signing keys, since losing it means a new ID, a
redeployed policy and a new native-messaging manifest. Store builds are packed without that
`key` (`build-package.ps1` strips it), so the stores assign their own IDs per listing; use
the listing's ID in this policy for store installs.

**Verified:** the ADMX and ADML cross-reference (every string, presentation and `refId` resolves),
and the generated `.reg` was checked by hand. **Not yet verified:** loading the ADMX in the Group
Policy editor, importing it into Intune, and applying the browser policy to a real browser.
These are persistent machine changes, so each one needs an explicit go-ahead.

The MSI can write the three RUDRM-specific browser policies itself (`WRITEBROWSERPOLICY=1`,
[Windows install guide](/install/windows-msi)). On fleets where Group Policy or Intune manages the same lists, install with
`WRITEBROWSERPOLICY=0` and set them here: a managing policy removes values it did not write.

## Office AutoRecover

Optional. PowerPoint's AutoRecover can write a protected clip that is on screen to the person's profile, and
the add-in can't stop it. Turning AutoRecover off prevents that, but people then lose unsaved work in **all**
their presentations after a crash. Word doesn't need it: the add-in turns Word's AutoRecover off while a clip
shows.

- One person: import `deploy/policy/office-autorecover.reg` as that person, then restart PowerPoint.
- Many: Microsoft's Office templates, **Save AutoRecover info** under the PowerPoint options, with the box
  unchecked. For Word the same policy with 0 minutes.

The values are `SaveAutoRecoveryInfo` (PowerPoint, 0 is off) and `AutosaveInterval` (Word, minutes, 0 is off)
under `HKCU\Software\Microsoft\Office\16.0\<app>\Options`. Checked in PowerPoint 16.0: off at start writes
no snapshot; changing it while PowerPoint runs does nothing.
