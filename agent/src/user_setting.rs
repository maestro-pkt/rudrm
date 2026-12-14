//! The *registered user*: whose RUDRM certificate rudrm-agent acts with, per
//! Windows account. `HKCU\Software\RUDRM\Agent`, REG_SZ `User` (an email).
//! Written by the tray menu and `rudrm-agent user set`; read by the pipe
//! server every couple of seconds, which switches to the new person without
//! restarting (pipe.rs). HKCU, not HKLM: it's a per-person choice, and the
//! agent runs in the user's session.

// One registry string under HKEY_CURRENT_USER. Same two-call size-then-read
// pattern as config.rs.
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
use windows::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
};

const KEY: &str = r"Software\RUDRM\Agent";
const VALUE: &str = "User";

/// The registered user, or None when unset or empty.
pub fn read() -> Option<String> {
    let (k, n) = (HSTRING::from(KEY), HSTRING::from(VALUE));
    let mut len: u32 = 0;
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()), RRF_RT_REG_SZ, None, None, Some(&mut len))
            .ok()
            .ok()?;
        let mut buf = vec![0u16; (len as usize).div_ceil(2)];
        RegGetValueW(
            HKEY_CURRENT_USER,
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

/// Sets (Some) or clears (None) the registered user.
pub fn write(email: Option<&str>) -> Result<(), String> {
    let (k, n) = (HSTRING::from(KEY), HSTRING::from(VALUE));
    unsafe {
        match email {
            Some(e) => {
                // Rust string -> NUL-terminated UTF-16, as RegSetKeyValueW expects. The byte
                // count passed below includes the NUL.
                let data: Vec<u16> = e.encode_utf16().chain(std::iter::once(0)).collect();
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    PCWSTR(k.as_ptr()),
                    PCWSTR(n.as_ptr()),
                    REG_SZ.0,
                    Some(data.as_ptr().cast()),
                    (data.len() * 2) as u32,
                )
                .ok()
                .map_err(|e| format!("writing HKCU\\{KEY}\\{VALUE}: {e}"))
            }
            // Deleting a value that isn't there counts as success.
            None => {
                let r = RegDeleteKeyValueW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()));
                if r.is_ok() || r == ERROR_FILE_NOT_FOUND {
                    Ok(())
                } else {
                    Err(format!("clearing HKCU\\{KEY}\\{VALUE}: {}", r.to_hresult().message()))
                }
            }
        }
    }
}
