//! What the installer's "This PC" page says: is there a TPM 2.0, and did the server
//! enroll this machine.
//!
//! The MSI's UI sequence calls `RudrmSummary` once the install has finished and the
//! device service has started. It waits for the service's first answer in
//! `ProgramData\RUDRM\enrollment.json` (agent/src/enroll_client.rs `State`) and fills
//! in the properties `SummaryDlg` shows. It only reads: enrolling is the service's job.
//!
//! A native DLL because managed custom actions need .NET 3.5, which a clean
//! Windows 11 lacks, and a program (unlike a DLL) can't set installer properties.
#![cfg(windows)]

use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows::core::HSTRING;
use windows::Win32::System::ApplicationInstallationAndServicing::{MsiGetPropertyW, MsiSetPropertyW, MSIHANDLE};
use windows::Win32::System::TpmBaseServices::{Tbsi_GetDeviceInfo, TPM_DEVICE_INFO, TPM_VERSION_20};

/// Making the TPM keys takes up to half a minute on slow TPMs, then the server is asked.
const WAIT: Duration = Duration::from_secs(90);

/// The part of the service's `enrollment.json` this page needs.
#[derive(Deserialize)]
struct State {
    status: String,
    code: Option<String>,
    reason: Option<String>,
}

#[derive(Debug, PartialEq)]
struct Page {
    tpm: &'static str,
    status: &'static str,
    detail: String,
}

/// `enrolls`: the chosen features include the device service. `state`: its answer, if one came in time.
fn page(tpm: bool, enrolls: bool, state: Option<&State>) -> Page {
    let tpm_line = if tpm { "Found (version 2.0)" } else { "Not found, or turned off in the PC's firmware settings" };
    let reason = |s: &State| clean(s.reason.as_deref().unwrap_or("the server gave no reason"));
    let (status, detail) = match state {
        _ if !enrolls => ("Not needed", "You installed browser viewing only (Tier D). Only Office clips and the protected viewer (Tier E) need this PC to be enrolled.".into()),
        _ if !tpm => ("Not possible without a TPM 2.0", "This PC can only show protected content in the browser (Tier D). Office clips and the protected viewer (Tier E) won't work.\r\n\r\nIf the PC has a TPM, turn it on in the firmware (BIOS/UEFI) settings and restart. This PC then enrolls by itself.".into()),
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
fn clean(text: &str) -> String {
    let safe = |c: char| match c {
        '[' | '{' => '(',
        ']' | '}' => ')',
        c if c.is_control() => ' ',
        c => c,
    };
    let mut out: String = text.chars().map(safe).take(300).collect();
    if text.chars().count() > 300 {
        out.push_str("...");
    }
    out
}

/// The service's answer; `None` while it has none ("checking", or no file yet).
fn read_answer(file: &Path) -> Option<State> {
    serde_json::from_str::<State>(&std::fs::read_to_string(file).ok()?).ok().filter(|s| s.status != "checking")
}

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

fn tpm_present() -> bool {
    let mut info = TPM_DEVICE_INFO::default();
    let rc = unsafe { Tbsi_GetDeviceInfo(std::mem::size_of::<TPM_DEVICE_INFO>() as u32, std::ptr::addr_of_mut!(info).cast()) };
    rc == 0 && info.tpmVersion == TPM_VERSION_20
}

/// Whether an installer property has any value.
fn is_set(install: MSIHANDLE, name: &str) -> bool {
    let mut len = 0u32;
    let mut none = [0u16; 1];
    // Asked with no room, it answers with the length.
    unsafe { MsiGetPropertyW(install, &HSTRING::from(name), Some(windows::core::PWSTR(none.as_mut_ptr())), Some(&mut len)) };
    len > 0
}

/// The custom action. Always succeeds: the install is already done, and a page that
/// can't be filled in must not make it look failed.
///
/// # Safety
/// Called by Windows Installer with a valid install handle.
#[no_mangle]
pub unsafe extern "system" fn RudrmSummary(install: MSIHANDLE) -> u32 {
    let _ = std::panic::catch_unwind(|| {
        let tpm = tpm_present();
        let enrolls = is_set(install, "RudrmEnrolls");
        let state = (tpm && enrolls).then(|| {
            let data = std::env::var_os("ProgramData").map_or_else(|| PathBuf::from(r"C:\ProgramData"), PathBuf::from);
            wait_for_answer(&data.join("RUDRM").join("enrollment.json"), WAIT)
        });
        let page = page(tpm, enrolls, state.flatten().as_ref());
        for (name, value) in [("RudrmTpm", page.tpm), ("RudrmStatus", page.status), ("RudrmDetail", &page.detail)] {
            unsafe { MsiSetPropertyW(install, &HSTRING::from(name), &HSTRING::from(value)) };
        }
    });
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(status: &str, code: Option<&str>, reason: Option<&str>) -> State {
        State { status: status.into(), code: code.map(Into::into), reason: reason.map(Into::into) }
    }

    #[test]
    fn each_answer_has_its_own_page() {
        assert_eq!(page(true, true, Some(&state("enrolled", None, None))).status, "Enrolled");
        let p = page(true, true, Some(&state("pending", Some("AAAA-BBBB-CCCC"), Some("no machine certificate (none found)"))));
        assert_eq!(p.status, "Waiting for an administrator's approval");
        assert!(p.detail.contains("AAAA-BBBB-CCCC") && p.detail.ends_with("no machine certificate (none found)"));
        assert_eq!(page(true, true, Some(&state("rejected", None, None))).status, "Rejected by an administrator");
        let p = page(true, true, Some(&state("error", None, Some("nonce request failed"))));
        assert!(p.status == "Not enrolled yet" && p.detail.ends_with("nonce request failed"));
        assert_eq!(page(true, true, None).status, "No answer yet");
    }

    #[test]
    fn no_tpm_or_browser_only_never_claims_enrollment() {
        let old = state("enrolled", None, None);
        assert_eq!(page(false, true, Some(&old)).status, "Not possible without a TPM 2.0");
        assert!(page(false, true, None).tpm.starts_with("Not found"));
        assert_eq!(page(true, false, Some(&old)).status, "Not needed");
    }

    #[test]
    fn server_text_cannot_be_installer_markup() {
        assert_eq!(clean("a [SERVER] {\\Big}\nb"), "a (SERVER) (\\Big) b");
        assert_eq!(clean(&"x".repeat(400)).len(), 303);
    }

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
