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

/// The registry key, under HKEY_CURRENT_USER.
const KEY: &str = r"Software\RUDRM\Agent";
/// The value in it.
const VALUE: &str = "User";

/// The registered user, or None when unset or empty.
///
/// Called by: follow_identity() in pipe.rs, every two seconds; the `user` command and
/// spawn_viewer() in main.rs.
pub fn read() -> Option<String> {
    let (k, n) = (HSTRING::from(KEY), HSTRING::from(VALUE));
    let mut len: u32 = 0;
    // SAFETY: `k` and `n` are NUL-terminated wide strings that outlive both calls, and `len`
    // always holds the size of the buffer passed with it.
    unsafe {
        RegGetValueW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()), RRF_RT_REG_SZ, None, None, Some(&mut len))
            .ok()
            .ok()?;
        // The size is in bytes, the buffer in 2-byte units; round up.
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
///
/// Called by: the tray menu's choice (serve() in pipe.rs), and `user set` and `user clear` in
/// main.rs.
///
/// # Errors
/// `Err` if the registry can't be changed.
pub fn write(email: Option<&str>) -> Result<(), String> {
    let (k, n) = (HSTRING::from(KEY), HSTRING::from(VALUE));
    // SAFETY: all strings are NUL-terminated and outlive the calls, and the byte count is that of
    // `data`.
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

/// They change the real HKCU value and put it back.
#[cfg(test)]
mod tests {
    use super::*;

    // Registry round-trip against the real HKCU value, restored afterwards.
    // Serialized by a static lock because tests run in parallel and share
    // the one value; each test saves and restores the previous setting.
    /// Held by with_saved(), so only one test uses the value at a time.
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Runs `f` and then puts the previous setting back.
    ///
    /// Called by: every test below.
    fn with_saved<R>(f: impl FnOnce() -> R) -> R {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved = read();
        let out = f();
        match &saved {
            Some(s) => {
                let _ = write(Some(s));
            }
            None => {
                let _ = write(None);
            }
        }
        out
    }

    /// A second write replaces the first.
    #[test]
    fn write_then_read_round_trips() {
        with_saved(|| {
            write(Some("alice@rudrm.test")).unwrap();
            assert_eq!(read().as_deref(), Some("alice@rudrm.test"));
            write(Some("bob@rudrm.test")).unwrap();
            assert_eq!(read().as_deref(), Some("bob@rudrm.test"));
        });
    }

    /// Clearing twice is fine.
    #[test]
    fn clear_removes_and_is_idempotent() {
        with_saved(|| {
            write(Some("carol@rudrm.test")).unwrap();
            write(None).unwrap();
            assert_eq!(read(), None);
            write(None).unwrap(); // deleting an absent value is success
            assert_eq!(read(), None);
        });
    }

    /// An empty value counts as "not set", and spaces around an email are dropped.
    #[test]
    fn empty_and_whitespace_read_as_unset() {
        with_saved(|| {
            write(Some("")).unwrap();
            assert_eq!(read(), None);
            write(Some("  padded@rudrm.test  ")).unwrap();
            // Stored verbatim, trimmed on read.
            assert_eq!(read().as_deref(), Some("padded@rudrm.test"));
        });
    }
}
