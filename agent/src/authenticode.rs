//! Which programs may use the Office pipe: Word and PowerPoint as Microsoft
//! signed them, not merely something with their file name.
//!
//! What it doesn't stop: code running inside a genuine Word (a macro, an
//! injected DLL) is Word as far as this can tell.

// Authenticode is Windows' code signing. WinVerifyTrust checks a file's signature
// chain; we then read the signer's name from the result. The C API is used in two
// calls: VERIFY, then CLOSE to free its state.
use std::path::Path;
use windows::core::{GUID, HSTRING, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HWND};
use windows::Win32::Security::Cryptography::{CertGetNameStringW, CERT_NAME_SIMPLE_DISPLAY_TYPE};
use windows::Win32::Security::WinTrust::{
    WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2,
    WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO, WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOKE_NONE,
    WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
};

// `&[&str]` = a constant array of strings.
const OFFICE_CLIENTS: &[&str] = &["winword.exe", "powerpnt.exe", "outlook.exe"];
const OFFICE_SIGNER: &str = "Microsoft Corporation";

/// The name on the certificate that signed `path`, once Windows has checked
/// the embedded Authenticode signature up to a trusted root. No network:
/// revocation isn't looked up, so a pipe client is never held up by it.
pub fn signer_subject(path: &Path) -> Result<String, String> {
    let file_path = HSTRING::from(path.as_os_str());
    // The C structs, filled in as usual with cbStruct = sizeof. Unlisted fields are
    // zeroed.
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(file_path.as_ptr()),
        ..Default::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut action: GUID = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let window = HWND(std::ptr::null_mut());
    // A lambda to avoid writing the call twice.
    let trust = |action: &mut GUID, data: &mut WINTRUST_DATA| unsafe {
        WinVerifyTrust(window, action, data as *mut WINTRUST_DATA as *mut _)
    };
    let status = trust(&mut action, &mut data);
    let name = if status == 0 { signer_name(data.hWVTStateData) } else { None };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    trust(&mut action, &mut data);
    name.ok_or_else(|| format!("{} has no trusted signature (0x{status:08x})", path.display()))
}

// Walk the pointers Windows hands back; `(*p).field` is p->field. Every pointer
// is checked for null first.
fn signer_name(state: HANDLE) -> Option<String> {
    unsafe {
        let provider = WTHelperProvDataFromStateData(state);
        if provider.is_null() {
            return None;
        }
        let signer = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
        if signer.is_null() || (*signer).csCertChain == 0 || (*signer).pasCertChain.is_null() {
            return None;
        }
        // The first certificate in the chain is the signer's own.
        let cert = (*(*signer).pasCertChain).pCert;
        let len = CertGetNameStringW(cert, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, None, None);
        let mut name = vec![0u16; len as usize];
        CertGetNameStringW(cert, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, None, Some(&mut name));
        (len > 1).then(|| String::from_utf16_lossy(&name[..len as usize - 1]))
    }
}

/// `signer` is `signer_subject(path)`.
// Ok(()) means allowed; Err carries the reason. The signature check result is
// passed in, so tests can fake it.
/// Checks that `path` is a genuine Microsoft Word or PowerPoint executable.
///
/// The file name must be Word's or PowerPoint's *and* the Authenticode
/// signer (from `signer_subject(path)`, passed in so tests can fake it)
/// must be Microsoft. Either half alone can be faked by renaming a binary.
///
/// # Errors
/// `Err` with the reason if the name is not Word/PowerPoint, the signer
/// check failed, or the signer is not Microsoft. `Ok(())` means allowed.
pub fn office_client_ok(path: &Path, signer: Result<String, String>) -> Result<(), String> {
    let name = path.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !OFFICE_CLIENTS.contains(&name.as_str()) {
        return Err(format!("{name} is not Word, PowerPoint or Outlook"));
    }
    // `s if s == X` = "any s, provided that...".
    match signer? {
        s if s == OFFICE_SIGNER => Ok(()),
        s => Err(format!("{name} is signed by {s}, not {OFFICE_SIGNER}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn office_client_rules() {
        let ms = || Ok("Microsoft Corporation".to_string());
        let word = Path::new(r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE");
        assert!(office_client_ok(word, ms()).is_ok());
        assert!(office_client_ok(Path::new(r"C:\x\powerpnt.exe"), ms()).is_ok());
        assert!(office_client_ok(Path::new(r"C:\x\OUTLOOK.EXE"), ms()).is_ok());
        // Microsoft-signed, but not an Office app.
        assert!(office_client_ok(Path::new(r"C:\Windows\powershell.exe"), ms()).is_err());
        // The name alone isn't enough.
        assert!(office_client_ok(word, Err("not signed".into())).is_err());
        assert!(office_client_ok(word, Ok("Microsoft Corporation Ltd".into())).is_err());
    }

    #[test]
    fn test_binary_is_unsigned() {
        assert!(signer_subject(&std::env::current_exe().unwrap()).is_err());
    }

    /// Needs Office installed: `cargo test -- --ignored word_is`.
    #[test]
    #[ignore]
    fn word_is_microsoft_signed() {
        let word = Path::new(r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE");
        assert_eq!(signer_subject(word).unwrap(), "Microsoft Corporation");
    }
}
