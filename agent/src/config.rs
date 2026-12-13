//! Chrome launches a native messaging host as `<path> <extension-origin>`
//! - the manifest can't pass custom CLI arguments (verified against the
//! documented native messaging host protocol; there is no args field).
//! So `native-host` mode can't rely on `--device-id`/`--device-key`/etc.
//! being supplied the way `attest` mode's manual CLI testing uses them -
//! it reads the same settings from a JSON config file instead, which is
//! what the installed native-messaging-host manifest actually points at.
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    /// Both unset on a managed machine: the device service holds the key.
    pub device_id: Option<String>,
    pub device_key: Option<PathBuf>,
    pub server: String,
    pub ca_bundle: PathBuf,
    /// The server or CA bundle came from the user (a file they named, or the
    /// command line) rather than the machine's settings.
    #[serde(skip)]
    pub user_supplied: bool,
}

pub fn load(path: &Path) -> Result<AgentConfig, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("reading {path:?}: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("parsing {path:?}: {e}"))
}

/// Where an installed agent's settings come from, first match per setting
/// (milestone 9: enterprise policy templates and the MSI):
///
/// 1. `--config <file>` or the `RUDRM_AGENT_CONFIG` env var: that file only.
/// 2. `HKLM\Software\Policies\RUDRM\Agent` (set by Group Policy / Intune via
///    `deploy/policy/rudrm.admx`).
/// 3. `HKLM\Software\RUDRM\Agent` (defaults the MSI writes).
/// 4. `rudrm-agent-config.json` next to the executable.
///
/// Registry values (REG_SZ): `DeviceId`, `DeviceKey`, `Server`, `CaBundle`.
pub fn resolve(explicit: Option<PathBuf>) -> Result<AgentConfig, String> {
    if let Some(p) = explicit.or_else(|| std::env::var("RUDRM_AGENT_CONFIG").ok().map(PathBuf::from)) {
        return load(&p).map(|c| AgentConfig { user_supplied: true, ..c });
    }
    let file: Option<PartialConfig> = std::fs::read_to_string(default_config_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok());
    let file = file.unwrap_or_default();
    let pick = |name: &str, from_file: Option<String>| -> Option<String> {
        registry::read(registry::POLICY_KEY, name)
            .or_else(|| registry::read(registry::SETTINGS_KEY, name))
            .or(from_file)
    };
    let missing = |what: &str| format!("rudrm-agent setting {what} is not set (policy, install defaults, or {:?})", default_config_path());
    Ok(AgentConfig {
        device_id: pick("DeviceId", file.device_id),
        device_key: pick("DeviceKey", file.device_key).map(PathBuf::from),
        server: pick("Server", file.server).ok_or_else(|| missing("Server"))?,
        ca_bundle: pick("CaBundle", file.ca_bundle).map(PathBuf::from).ok_or_else(|| missing("CaBundle"))?,
        user_supplied: false,
    })
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PartialConfig {
    device_id: Option<String>,
    device_key: Option<String>,
    server: Option<String>,
    ca_bundle: Option<String>,
}

#[cfg(windows)]
mod registry {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

    pub const POLICY_KEY: &str = r"Software\Policies\RUDRM\Agent";
    pub const SETTINGS_KEY: &str = r"Software\RUDRM\Agent";

    /// A REG_SZ under HKLM, or None if the key or value is absent or empty.
    pub fn read(key: &str, name: &str) -> Option<String> {
        let (k, n) = (HSTRING::from(key), HSTRING::from(name));
        let mut len: u32 = 0;
        unsafe {
            RegGetValueW(HKEY_LOCAL_MACHINE, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()), RRF_RT_REG_SZ, None, None, Some(&mut len))
                .ok()
                .ok()?;
            let mut buf = vec![0u16; (len as usize).div_ceil(2)];
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                PCWSTR(k.as_ptr()),
                PCWSTR(n.as_ptr()),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut len),
            )
            .ok()
            .ok()?;
            let s = String::from_utf16_lossy(&buf[..(len as usize / 2)]);
            let s = s.trim_end_matches('\0').trim().to_string();
            (!s.is_empty()).then_some(s)
        }
    }
}

#[cfg(not(windows))]
mod registry {
    pub const POLICY_KEY: &str = "";
    pub const SETTINGS_KEY: &str = "";
    pub fn read(_key: &str, _name: &str) -> Option<String> {
        None
    }
}

/// `RUDRM_AGENT_CONFIG` env var if set, else `rudrm-agent-config.json` next to
/// the running executable (where the native-messaging-host manifest's
/// install step places it - see extension/README.md).
pub fn default_config_path() -> PathBuf {
    if let Ok(p) = std::env::var("RUDRM_AGENT_CONFIG") {
        return PathBuf::from(p);
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("rudrm-agent-config.json")))
        .unwrap_or_else(|| PathBuf::from("rudrm-agent-config.json"))
}

#[cfg(all(test, windows))]
mod tests {
    use super::registry;

    #[test]
    fn reads_a_real_hklm_string() {
        // Present on every Windows install; proves the RegGetValueW path
        // without writing to HKLM.
        let name = registry::read(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "ProductName");
        assert!(name.as_deref().is_some_and(|n| n.starts_with("Windows")), "{name:?}");
        assert_eq!(registry::read(r"Software\RUDRM\NoSuchKey", "Nothing"), None);
    }
}
