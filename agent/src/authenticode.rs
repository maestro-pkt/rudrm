//! Which programs may use the Office pipe: Word, PowerPoint and Outlook as Microsoft
//! signed them, not merely something with their file name. Used by pipe.rs.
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
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Shell::{FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
use windows::Win32::Security::WinTrust::{
    WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2,
    WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO, WTD_CHOICE_FILE, WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT, WTD_REVOKE_WHOLECHAIN,
    WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
};

// `&[&str]` = a constant array of strings.
/// The program file names that may connect, in lower case.
const OFFICE_CLIENTS: &[&str] = &["winword.exe", "powerpnt.exe", "outlook.exe"];
/// The exact name that must be on the certificate the program was signed with.
const OFFICE_SIGNER: &str = "Microsoft Corporation";

/// The name on the certificate that signed `path`, once Windows has checked
/// the embedded Authenticode signature up to a trusted root, with no certificate
/// below the root revoked. Revocation data comes from Windows' cache or the
/// network; when neither has it, the check fails.
///
/// Called by: handle() in pipe.rs, for each new connection.
///
/// # Errors
/// `Err` if the file isn't signed, the signature doesn't match, or its root isn't trusted.
pub fn signer_subject(path: &Path) -> Result<String, String> {
    let file_path = HSTRING::from(path.as_os_str());
    // The C structs, filled in as usual with cbStruct = sizeof. Unlisted fields are
    // zeroed.
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(file_path.as_ptr()),
        ..Default::default()
    };
    // No windows (UI_NONE), look up revocation for the chain below the root, and check
    // a file on disk (CHOICE_FILE).
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_WHOLECHAIN,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT,
        ..Default::default()
    };
    let mut action: GUID = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let window = HWND(std::ptr::null_mut());
    // A lambda to avoid writing the call twice.
    // SAFETY: both structs are ours, they and the path string outlive every call, and their size
    // fields are set.
    let trust = |action: &mut GUID, data: &mut WINTRUST_DATA| unsafe {
        WinVerifyTrust(window, action, data as *mut WINTRUST_DATA as *mut _)
    };
    let status = trust(&mut action, &mut data);
    // 0 = trusted. The signer's name must be read before CLOSE frees the state it is in.
    let name = if status == 0 { signer_name(data.hWVTStateData) } else { None };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    trust(&mut action, &mut data);
    name.ok_or_else(|| format!("{} has no trusted signature (0x{status:08x})", path.display()))
}

// Walk the pointers Windows hands back; `(*p).field` is p->field. Every pointer
// is checked for null first.
/// The signer's display name, from the state a successful check left behind.
///
/// Called by: signer_subject().
fn signer_name(state: HANDLE) -> Option<String> {
    // SAFETY: `state` is from a check that succeeded and hasn't been closed yet, so the pointers
    // read from it stay valid; each is null-checked before use.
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
        // First the length (including the closing NUL), then the text.
        let len = CertGetNameStringW(cert, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, None, None);
        let mut name = vec![0u16; len as usize];
        CertGetNameStringW(cert, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, None, Some(&mut name));
        // A length of 1 is only the NUL: no name.
        (len > 1).then(|| String::from_utf16_lossy(&name[..len as usize - 1]))
    }
}

/// Whether `path` is under Program Files, where only an administrator can write. A copy
/// of signed Word elsewhere could load a DLL planted next to it (threat model T-30).
/// The folders come from Windows, not from environment variables the user can set.
///
/// Called by: office_client_ok().
fn in_program_files(path: &Path) -> bool {
    let path = path.to_string_lossy().to_lowercase();
    [FOLDERID_ProgramFiles, FOLDERID_ProgramFilesX86].iter().any(|id| {
        // SAFETY: the returned string is read once and then freed with the allocator that made it.
        let folder = unsafe {
            let Ok(p) = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None) else { return false };
            let folder = p.to_string();
            CoTaskMemFree(Some(p.0 as *const _));
            folder
        };
        folder.is_ok_and(|f| path.starts_with(&format!("{}\\", f.to_lowercase())))
    })
}

/// Checks that `path` is a genuine Microsoft Word, PowerPoint or Outlook executable.
///
/// The file name must be one of the three *and* the Authenticode signer must be Microsoft. Either
/// half alone is easy to get past: any file can be renamed, and Microsoft signs many other
/// programs. `signer` is the result of `signer_subject(path)`, passed in so tests can fake it.
///
/// Called by: handle() in pipe.rs, for each new connection.
///
/// # Errors
/// `Err` with the reason if the name is not an Office one, the signature check failed, or the
/// signer is not Microsoft. `Ok(())` means allowed.
pub fn office_client_ok(path: &Path, signer: Result<String, String>) -> Result<(), String> {
    let name = path.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !OFFICE_CLIENTS.contains(&name.as_str()) {
        return Err(format!("{name} is not Word, PowerPoint or Outlook"));
    }
    if !in_program_files(path) {
        return Err(format!("{name} is not installed under Program Files"));
    }
    // `s if s == X` = "any s, provided that...".
    match signer? {
        s if s == OFFICE_SIGNER => Ok(()),
        s => Err(format!("{name} is signed by {s}, not {OFFICE_SIGNER}")),
    }
}

/// `cargo test`; the ignored test needs Office installed.
#[cfg(test)]
mod tests {
    use super::*;

    /// Name and signer are both needed, and the signer's name must match exactly.
    #[test]
    fn office_client_rules() {
        let ms = || Ok("Microsoft Corporation".to_string());
        let word = Path::new(r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE");
        assert!(office_client_ok(word, ms()).is_ok());
        assert!(office_client_ok(Path::new(r"C:\Program Files (x86)\Office\powerpnt.exe"), ms()).is_ok());
        assert!(office_client_ok(Path::new(r"c:\program files\Office\OUTLOOK.EXE"), ms()).is_ok());
        // A genuine copy outside Program Files, where the user could plant a DLL beside it.
        assert!(office_client_ok(Path::new(r"C:\x\WINWORD.EXE"), ms()).is_err());
        assert!(office_client_ok(Path::new(r"C:\Program Files Evil\WINWORD.EXE"), ms()).is_err());
        // Microsoft-signed, but not an Office app.
        assert!(office_client_ok(Path::new(r"C:\Windows\powershell.exe"), ms()).is_err());
        // The name alone isn't enough.
        assert!(office_client_ok(word, Err("not signed".into())).is_err());
        assert!(office_client_ok(word, Ok("Microsoft Corporation Ltd".into())).is_err());
    }

    /// A file without a signature is an error, not an empty name.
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
