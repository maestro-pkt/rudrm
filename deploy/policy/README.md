# Enterprise policy templates

Milestone 9 (plan.md §6, "ships as a GPO/Intune template"). Two halves:

| File | What it sets | How to deploy |
|---|---|---|
| `pq-drm.admx`, `en-US/pq-drm.adml` | drm-agent's settings (`Server`, `CaBundle`, `DeviceId`, `DeviceKey`) under `HKLM\Software\Policies\PQ-DRM\Agent` | Group Policy: copy both into the central store (`PolicyDefinitions` and `PolicyDefinitions\en-US`), then *Computer Configuration → Administrative Templates → PQ-DRM → Endpoint agent*. Intune: import the ADMX (Devices → Configuration → Import ADMX), then a profile from it |
| `browser-policies.json` + `browser-policy.ps1` | Chrome and Edge lockdown for Tier E machines (below) | `browser-policy.ps1 -ServerOrigin … -UpdateUrl …` writes `out\pq-drm-browser-policy.reg` for Group Policy Preferences or import. With `-Apply` (elevated) it writes the registry directly; use that as an Intune platform script |

The agent reads its settings in this order: `--config`/`DRM_AGENT_CONFIG`, then this policy key,
then `HKLM\Software\PQ-DRM\Agent` (the MSI's defaults), then `drm-agent-config.json` next to the
exe (`agent/src/config.rs`). `DeviceId` and `DeviceKey` are per device; set them with item-level
targeting or the MSI, not for a whole group.

## Browser lockdown

| Policy (Edge name if different) | Value | Why |
|---|---|---|
| ExtensionInstallForcelist | the helper's ID; your update URL | Install the Tier E helper and keep it installed |
| ExtensionSettings | block `*`, force-install the helper | Other extensions could read the viewer page. Add an allowlist for ones you need |
| DeveloperToolsAvailability | 2 | No DevTools |
| PrintingEnabled | 0 | No printing |
| ScreenCaptureAllowed | 0 | No page-initiated screen capture |
| URLBlocklist | `view-source:*` | No view-source |
| IncognitoModeAvailability (InPrivateModeAvailability) | 1 | No private windows, where the helper may not run |
| AutoSelectCertificateForUrls | the server origin, filtered to the PQ-DRM issuer | The user's client cert is picked without a prompt |

**Limits.** plan.md asks for DevTools and printing to be off "for the viewer origin"; neither
browser can scope these policies to one site, so they apply to all of them. Decide whether that
fits the machines you target. None of these stops a screenshot: on Tier E that's the agent's job
(capture exclusion), and on Tier D nothing can (see `docs/threat-model.md`).

The extension ID is fixed by the public `key` in `extension/manifest.json`
(`jhkemedbachcidmohmgpdjemkocgofnk`). The matching private key, used to pack the `.crx` you host
at the update URL, is in `extension/.signing/` (not committed). Keep it with your other signing
keys: losing it means a new ID, and a new ID means redeploying this policy and the
native-messaging manifest.

**Verified:** the ADMX and ADML cross-reference (every string, presentation and `refId` resolves),
and the generated `.reg` was checked by hand. **Not yet verified:** loading the ADMX in the Group
Policy editor, importing it into Intune, and applying the browser policy to a real browser.
These are persistent machine changes, so each one needs an explicit go-ahead.
