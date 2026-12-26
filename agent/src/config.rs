//! Chrome launches a native messaging host as `<path> <extension-origin>`
//! - the manifest can't pass custom CLI arguments (verified against the
//! documented native messaging host protocol; there is no args field).
//! So `native-host` mode can't rely on `--device-id`/`--device-key`/etc.
//! being supplied the way `attest` mode's manual CLI testing uses them -
//! it reads the same settings from a JSON config file instead, which is
//! what the installed native-messaging-host manifest actually points at.
//!
//! Used by every mode, through resolve() below.

// The settings: which server to talk to, which CA to trust, and (on developer
// machines only) a device key file.
use serde::Deserialize;
use std::path::{Path, PathBuf};

// `Deserialize` generates the JSON -> struct code; rename_all maps JSON
// "deviceId" to the field `device_id`.
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
/// The settings every mode needs: which server to trust, which CA to trust,
/// and (developer machines only) a device key file.
///
/// Loaded by `load` from a JSON file, or by `resolve` from enterprise
/// policy/registry settings with the file as fallback (milestone 9).
pub struct AgentConfig {
    /// Both unset on a managed machine: the device service holds the key.
    pub device_id: Option<String>,
    /// Developer-machine device key file. `None` on a managed machine.
    pub device_key: Option<PathBuf>,
    /// Server base URL (`https://...`).
    pub server: String,
    /// CA bundle the server's certificate is verified against.
    pub ca_bundle: PathBuf,
    /// The server or CA bundle came from the user (a file they named, or the
    /// command line) rather than the machine's settings.
    // `skip`: never read from JSON, so a settings file can't claim it for itself.
    #[serde(skip)]
    pub user_supplied: bool,
    /// Common name of the company CA whose machine certificate (in
    /// LocalMachine\My) the service shows when enrolling. Unset: machines wait for approval.
    pub machine_cert_issuer: Option<String>,
}

// Read and parse one settings file. `map_err` rewrites the library's error into
// a message string, and `?` returns early with it. `{path:?}` in a format string
// prints the debug form (quoted), like Python's {path!r}.
/// Reads and parses one settings file.
///
/// Called by: resolve(), for a file the user named.
///
/// # Errors
/// `Err` if the file cannot be read or does not parse as an `AgentConfig`.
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
/// Registry values (REG_SZ): `DeviceId`, `DeviceKey`, `Server`, `CaBundle`, `MachineCertIssuer`.
///
/// Called by: resolve_settings() and the `device-service` and `user` commands in main.rs;
/// service_body() in device_service.rs.
///
/// # Errors
/// `Err` if a named file can't be read, or `Server` or `CaBundle` is set nowhere.
pub fn resolve(explicit: Option<PathBuf>) -> Result<AgentConfig, String> {
    // A --config argument or the environment variable wins outright.
    // `..c` copies the remaining fields, like `{...c, userSupplied: true}` in JS.
    if let Some(p) = explicit.or_else(|| std::env::var("RUDRM_AGENT_CONFIG").ok().map(PathBuf::from)) {
        return load(&p).map(|c| AgentConfig { user_supplied: true, ..c });
    }
    // The fallback file: missing or malformed both become None, then all-empty.
    let file: Option<PartialConfig> = std::fs::read_to_string(default_config_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok());
    let file = file.unwrap_or_default();
    // For one setting: policy registry key, else installer registry key, else file.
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
        machine_cert_issuer: pick("MachineCertIssuer", file.machine_cert_issuer),
    })
}

// The same settings with every field optional, for merging sources.
// `Default` gives an all-None value.
/// Called by: resolve(), to read the fallback file, which may set only some of the values.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PartialConfig {
    /// The device id, with a key file only.
    device_id: Option<String>,
    /// Path of the key file.
    device_key: Option<String>,
    /// Server base URL.
    server: Option<String>,
    /// Path of the CA bundle.
    ca_bundle: Option<String>,
    /// Common name of the company CA.
    machine_cert_issuer: Option<String>,
}

// An inline module (a namespace). There are two, and the #[cfg] picks one at
// compile time: real registry access on Windows, a stub elsewhere.
/// Reads this machine's settings from the registry. HKLM (HKEY_LOCAL_MACHINE) can only be written
/// by an administrator, which is why these values are trusted more than a file the user names.
#[cfg(windows)]
mod registry {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

    /// HKLM policy key (administrator-set; wins over the settings key below).
    pub const POLICY_KEY: &str = r"Software\Policies\RUDRM\Agent";
    /// HKLM settings key (the MSI writes `Server`, `CaBundle`, `MachineCertIssuer`).
    pub const SETTINGS_KEY: &str = r"Software\RUDRM\Agent";

    /// A REG_SZ under HKLM, or None if the key or value is absent or empty.
    ///
    /// Called by: resolve(), and the test below.
    pub fn read(key: &str, name: &str) -> Option<String> {
        let (k, n) = (HSTRING::from(key), HSTRING::from(name));
        // The usual Win32 two-step: call once with no buffer to get the size in bytes,
        // allocate, call again. `.ok().ok()?` = status code -> Result -> Option, then
        // "return None if it failed".
        let mut len: u32 = 0;
        // SAFETY: `k` and `n` are NUL-terminated wide strings that outlive both calls, and `len`
        // always holds the size of the buffer passed with it.
        unsafe {
            RegGetValueW(HKEY_LOCAL_MACHINE, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()), RRF_RT_REG_SZ, None, None, Some(&mut len))
                .ok()
                .ok()?;
            // `vec![value; count]`. The size is in bytes, the buffer in UTF-16 units.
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
            // Windows counts the closing NUL in the length.
            let s = s.trim_end_matches('\0').trim().to_string();
            // Some(s) if non-empty, else None. This last expression is the return value.
            (!s.is_empty()).then_some(s)
        }
    }
}

/// The same functions for a system without a registry, so the crate still compiles there.
#[cfg(not(windows))]
mod registry {
    /// Non-Windows stub: no registry, so the keys are empty.
    pub const POLICY_KEY: &str = "";
    /// Non-Windows stub: no registry, so the keys are empty.
    pub const SETTINGS_KEY: &str = "";
    /// Non-Windows stub: registry values do not exist, so always `None`.
    ///
    /// Called by: resolve().
    pub fn read(_key: &str, _name: &str) -> Option<String> {
        None
    }
}

/// `RUDRM_AGENT_CONFIG` env var if set, else `rudrm-agent-config.json` next to
/// the running executable (where the native-messaging-host manifest's
/// install step places it - see extension/README.md).
///
/// Called by: resolve().
pub fn default_config_path() -> PathBuf {
    if let Ok(p) = std::env::var("RUDRM_AGENT_CONFIG") {
        return PathBuf::from(p);
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("rudrm-agent-config.json")))
        .unwrap_or_else(|| PathBuf::from("rudrm-agent-config.json"))
}

/// They read the real registry and write nothing.
#[cfg(all(test, windows))]
// Tests for the registry reader.
mod tests {
    use super::registry;

    /// A value every Windows has is read; a missing one is None.
    #[test]
    fn reads_a_real_hklm_string() {
        // Present on every Windows install; proves the RegGetValueW path
        // without writing to HKLM.
        let name = registry::read(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "ProductName");
        assert!(name.as_deref().is_some_and(|n| n.starts_with("Windows")), "{name:?}");
        assert_eq!(registry::read(r"Software\RUDRM\NoSuchKey", "Nothing"), None);
    }
}
