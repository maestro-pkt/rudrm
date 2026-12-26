//! What the installer's "This PC" page says: which TPM is there, and did the server
//! enroll this machine.
//!
//! The MSI's UI sequence calls `RudrmSummary` once the install has finished and the
//! device service has started. It waits for the service's first answer in
//! `ProgramData\RUDRM\enrollment.json` (agent/src/enroll_client.rs `State`) and fills
//! in the properties `SummaryDlg` shows. It only reads: enrolling is the service's job.
//!
//! Terms: a "custom action" is a function of ours that Windows Installer calls during an
//! install; an installer "property" is a named string the installer's pages can show.
//!
//! A native DLL because managed custom actions need .NET 3.5, which a clean
//! Windows 11 lacks, and a program (unlike a DLL) can't set installer properties.
#![cfg(windows)]

use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows::core::HSTRING;
use windows::Win32::System::ApplicationInstallationAndServicing::{MsiGetPropertyW, MsiSetPropertyW, MSIHANDLE};
use windows::Win32::System::TpmBaseServices::{Tbsi_GetDeviceInfo, TPM_DEVICE_INFO, TPM_VERSION_12, TPM_VERSION_20};

/// Making the TPM keys takes up to half a minute on slow TPMs, then the server is asked.
///
/// The longest the installer's progress page waits for the service's first answer.
const WAIT: Duration = Duration::from_secs(90);

/// The part of the service's `enrollment.json` this page needs.
///
/// Called by: read_answer(), which parses the file into this. The service writes more fields;
/// serde ignores the ones not named here.
#[derive(Deserialize)]
struct State {
    /// `checking`, `enrolled`, `pending`, `rejected` or `error`.
    status: String,
    /// While pending: the code to read out to an administrator.
    code: Option<String>,
    /// Why the PC isn't enrolled, when the server or the service gave a reason.
    reason: Option<String>,
}

/// The three texts of the installer's last page, each shown through its own installer property.
///
/// Made by page(); RudrmSummary() copies it into the properties.
#[derive(Debug, PartialEq)]
struct Page {
    /// Property `RudrmTpm`: which TPM was found.
    tpm: &'static str,
    /// Property `RudrmStatus`: the headline, such as "Enrolled".
    status: &'static str,
    /// Property `RudrmDetail`: what it means and what to do next.
    detail: String,
}

/// What this PC has. Only the server can say whether a TPM 2.0 is genuine.
#[derive(Clone, Copy, PartialEq)]
enum Tpm {
    /// A TPM 2.0, the only kind the service can use.
    V20,
    /// A TPM 1.2: too old.
    V12,
    /// No TPM, one that is turned off, or Windows couldn't say.
    None,
}

/// `enrolls`: the chosen features include the device service. `state`: its answer, if one came in time.
///
/// Chooses the texts for the last page. It only maps values to text, so the tests can run it
/// without an installer or a TPM.
///
/// Called by: RudrmSummary().
fn page(tpm: Tpm, enrolls: bool, state: Option<&State>) -> Page {
    let tpm_line = match tpm {
        Tpm::V20 => "TPM 2.0 found (the server checks that it is genuine)",
        Tpm::V12 => "Too old (version 1.2); automatic approval needs a TPM 2.0",
        Tpm::None => "Not found, or turned off in the PC's firmware settings",
    };
    // Both the reason and the code come from outside this program, so both go through clean().
    let reason = |s: &State| clean(s.reason.as_deref().unwrap_or("the server gave no reason"));
    // The arms are tried from top to bottom. The first ignores `state`: a PC that never enrolls
    // must not show an answer left over from an earlier install.
    let (status, detail) = match state {
        _ if !enrolls => ("Not needed", "You installed browser viewing only (Tier D). Only Office clips and the protected viewer (Tier E) need this PC to be enrolled.".into()),
        Some(s) if s.status == "enrolled" => ("Enrolled", "The server accepted this PC. There is nothing else to do.".into()),
        Some(s) if s.status == "pending" => ("Waiting for an administrator's approval", format!(
            "Approval code: {}\r\nGive this code to your RUDRM administrator, who approves the PC under Admin > Devices. It starts working within 5 minutes of that.\r\n\r\nWhy it wasn't approved automatically:\r\n{}",
            clean(s.code.as_deref().unwrap_or("?")), reason(s))),
        Some(s) if s.status == "rejected" => ("Rejected by an administrator", "The server refuses this PC. Ask your RUDRM administrator to allow it under Admin > Devices.".into()),
        Some(s) => ("Not enrolled yet", format!(
            "This PC tries again every 5 minutes by itself.\r\n\r\nWhat went wrong:\r\n{}", reason(s))),
        None => ("No answer yet", "The device service is still working on it and keeps trying. To see the result later, sign in again and look at \"Device:\" in the RUDRM icon's menu near the clock.".into()),
    };
    Page { tpm: tpm_line, status, detail }
}

/// Text from the server, made safe for an installer page: brackets and braces are
/// markup there, and the page has room for about this much.
///
/// Called by: page(), for the approval code and the reason.
fn clean(text: &str) -> String {
    let safe = |c: char| match c {
        '[' | '{' => '(',
        ']' | '}' => ')',
        c if c.is_control() => ' ',
        c => c,
    };
    // Counted in characters, not bytes, so a multi-byte character is never cut in half.
    let mut out: String = text.chars().map(safe).take(300).collect();
    if text.chars().count() > 300 {
        out.push_str("...");
    }
    out
}

/// The service's answer; `None` while it has none ("checking", or no file yet).
///
/// Called by: wait_for_answer().
fn read_answer(file: &Path) -> Option<State> {
    serde_json::from_str::<State>(&std::fs::read_to_string(file).ok()?).ok().filter(|s| s.status != "checking")
}

/// Reads the file twice a second until it holds an answer or `limit` has passed. `None` means
/// time ran out.
///
/// Called by: RudrmSummary().
fn wait_for_answer(file: &Path, limit: Duration) -> Option<State> {
    let start = Instant::now();
    loop {
        let answer = read_answer(file);
        if answer.is_some() || start.elapsed() >= limit {
            return answer;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

/// Asks Windows which TPM this PC has. TBS (TPM Base Services) is the Windows component that owns
/// the TPM.
///
/// Called by: RudrmSummary().
fn find_tpm() -> Tpm {
    let mut info = TPM_DEVICE_INFO::default();
    // SAFETY: the pointer is to a local struct, and the size passed with it is that struct's
    // size.
    let rc = unsafe { Tbsi_GetDeviceInfo(std::mem::size_of::<TPM_DEVICE_INFO>() as u32, std::ptr::addr_of_mut!(info).cast()) };
    match (rc, info.tpmVersion) {
        (0, TPM_VERSION_20) => Tpm::V20,
        (0, TPM_VERSION_12) => Tpm::V12,
        _ => Tpm::None,
    }
}

/// Whether an installer property has any value.
///
/// Called by: RudrmSummary(), to learn whether the device service was installed.
fn is_set(install: MSIHANDLE, name: &str) -> bool {
    let mut len = 0u32;
    let mut none = [0u16; 1];
    // Asked with no room, it answers with the length.
    // SAFETY: `install` is the handle Windows Installer gave us; the name, the buffer and `len`
    // all outlive the call.
    unsafe { MsiGetPropertyW(install, &HSTRING::from(name), Some(windows::core::PWSTR(none.as_mut_ptr())), Some(&mut len)) };
    len > 0
}

/// The custom action. Always succeeds: the install is already done, and a page that
/// can't be filled in must not make it look failed.
///
/// `#[no_mangle]` keeps the function's name as written, so the installer can find it in the DLL,
/// and `extern "system"` is the calling convention Windows expects.
///
/// Called by: Windows Installer, as the custom action `RudrmSummary` in deploy/msi/Dialogs.wxs.
///
/// # Safety
/// Called by Windows Installer with a valid install handle.
#[no_mangle]
pub unsafe extern "system" fn RudrmSummary(install: MSIHANDLE) -> u32 {
    // A Rust panic must not travel into Windows Installer's own code. Stopping it here leaves the
    // page with whatever was set before it.
    let _ = std::panic::catch_unwind(|| {
        let tpm = find_tpm();
        let enrolls = is_set(install, "RudrmEnrolls");
        // Only wait when the service was installed: without it no answer would ever come.
        let state = enrolls.then(|| {
            let data = std::env::var_os("ProgramData").map_or_else(|| PathBuf::from(r"C:\ProgramData"), PathBuf::from);
            wait_for_answer(&data.join("RUDRM").join("enrollment.json"), WAIT)
        });
        let page = page(tpm, enrolls, state.flatten().as_ref());
        for (name, value) in [("RudrmTpm", page.tpm), ("RudrmStatus", page.status), ("RudrmDetail", &page.detail)] {
            // SAFETY: `install` is valid (this function's own contract), and both strings live
            // until the call returns.
            unsafe { MsiSetPropertyW(install, &HSTRING::from(name), &HSTRING::from(value)) };
        }
    });
    // 0 is ERROR_SUCCESS.
    0
}

/// Run by `cargo test --workspace` on Windows. They need no installer and no TPM.
#[cfg(test)]
mod tests {
    use super::*;

    /// Builds the service's answer from its parts.
    ///
    /// Called by: the tests below.
    fn state(status: &str, code: Option<&str>, reason: Option<&str>) -> State {
        State { status: status.into(), code: code.map(Into::into), reason: reason.map(Into::into) }
    }

    /// Every status gives its own headline, and the code and the reason reach the text.
    #[test]
    fn each_answer_has_its_own_page() {
        assert_eq!(page(Tpm::V20, true, Some(&state("enrolled", None, None))).status, "Enrolled");
        let p = page(Tpm::V20, true, Some(&state("pending", Some("AAAA-BBBB-CCCC"), Some("no machine certificate (none found)"))));
        assert_eq!(p.status, "Waiting for an administrator's approval");
        assert!(p.detail.contains("AAAA-BBBB-CCCC") && p.detail.ends_with("no machine certificate (none found)"));
        assert_eq!(page(Tpm::V20, true, Some(&state("rejected", None, None))).status, "Rejected by an administrator");
        let p = page(Tpm::V20, true, Some(&state("error", None, Some("nonce request failed"))));
        assert!(p.status == "Not enrolled yet" && p.detail.ends_with("nonce request failed"));
        assert_eq!(page(Tpm::V20, true, None).status, "No answer yet");
    }

    /// The TPM line and the enrollment status don't depend on each other.
    #[test]
    fn a_pc_without_a_tpm_is_told_so_and_waits_like_any_other() {
        let waiting = state("pending", Some("C"), Some("this PC has no TPM 2.0, or it is turned off"));
        let p = page(Tpm::None, true, Some(&waiting));
        assert!(p.tpm.starts_with("Not found") && p.status == "Waiting for an administrator's approval");
        assert!(page(Tpm::V12, true, Some(&waiting)).tpm.contains("1.2"));
    }

    /// An answer left over from an earlier install is ignored when no service is installed.
    #[test]
    fn browser_only_never_claims_enrollment() {
        let old = state("enrolled", None, None);
        assert_eq!(page(Tpm::V20, false, Some(&old)).status, "Not needed");
    }

    /// Brackets and braces are replaced, and long text is cut to 300 characters plus "...".
    #[test]
    fn server_text_cannot_be_installer_markup() {
        assert_eq!(clean("a [SERVER] {\\Big}\nb"), "a (SERVER) (\\Big) b");
        assert_eq!(clean(&"x".repeat(400)).len(), 303);
    }

    /// A second thread plays the service, writing the real answer after 300 ms.
    #[test]
    fn it_waits_past_checking_for_an_answer() {
        let file = std::env::temp_dir().join(format!("rudrm-setup-page-{}.json", std::process::id()));
        std::fs::write(&file, r#"{"status":"checking","code":null,"reason":null,"verifiedAt":5,"attested":false}"#).unwrap();
        assert!(wait_for_answer(&file, Duration::ZERO).is_none());
        let later = file.clone();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            std::fs::write(later, r#"{"status":"pending","code":"C","reason":"r","verifiedAt":null,"attested":false}"#).unwrap();
        });
        assert_eq!(wait_for_answer(&file, Duration::from_secs(10)).unwrap().status, "pending");
        writer.join().unwrap();
        std::fs::remove_file(&file).unwrap();
    }
}
