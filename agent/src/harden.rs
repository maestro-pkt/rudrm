//! Making the agent's own processes harder to tamper with from the same user.

use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HANDLE, HLOCAL};
use windows::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows::Win32::Security::{
    SetKernelObjectSecurity, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ,
};

/// Replaces a process's permissions so that other programs run by the same
/// user can't read its memory, inject into it or give themselves back the
/// right to: SYSTEM keeps everything, the user can only identify, wait for and
/// end it, and `OWNER RIGHTS` takes away the owner's implicit WRITE_DAC.
/// It doesn't help against an administrator, or a program that opened the
/// process before this ran.
pub fn restrict_process(process: HANDLE) -> Result<(), String> {
    let user = crate::pipe::security::current_user_sid().map_err(|e| format!("reading the current user: {e}"))?;
    // 0x101001: QUERY_LIMITED_INFORMATION | SYNCHRONIZE | TERMINATE.
    let sddl = HSTRING::from(format!("D:P(A;;0x1fffff;;;SY)(A;;RC;;;OW)(A;;0x101001;;;{user})"));
    let failed = |e: windows::core::Error| format!("restricting the process: {}", e.message());
    unsafe {
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(sddl.as_ptr()), SDDL_REVISION_1, &mut sd, None).map_err(failed)?;
        let set = SetKernelObjectSecurity(process, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, sd);
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        set.map_err(failed)
    }
}

/// Of (policy, value name) pairs, the policies that apply to `exe`.
pub fn webview2_policy_conflicts_in(entries: &[(String, String)], exe: &str) -> Vec<String> {
    let mut found: Vec<String> = entries
        .iter()
        .filter(|(_, name)| name == "*" || name.eq_ignore_ascii_case(exe))
        .map(|(policy, _)| policy.clone())
        .collect();
    found.sort();
    found.dedup();
    found
}

/// WebView2 loader policies (machine or user) that would change the runtime,
/// profile or arguments of `exe`'s web view.
pub fn webview2_policy_conflicts(exe: &str) -> Vec<String> {
    let mut entries = Vec::new();
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let Some(root) = Key::open(hive, r"Software\Policies\Microsoft\Edge\WebView2") else { continue };
        for policy in root.names(false) {
            if let Some(key) = Key::open(root.0, &policy) {
                entries.extend(key.names(true).into_iter().map(|name| (policy.clone(), name)));
            }
        }
    }
    webview2_policy_conflicts_in(&entries, exe)
}

struct Key(HKEY);

impl Key {
    fn open(parent: HKEY, path: &str) -> Option<Key> {
        let mut key = HKEY::default();
        let rc = unsafe { RegOpenKeyExW(parent, &HSTRING::from(path), None, KEY_READ, &mut key) };
        (rc == ERROR_SUCCESS).then_some(Key(key))
    }

    /// Its value names, or its subkey names.
    fn names(&self, values: bool) -> Vec<String> {
        let mut out = Vec::new();
        // The longest a value name can be.
        let mut buf = vec![0u16; 16384];
        for index in 0.. {
            let mut len = buf.len() as u32;
            let name = Some(PWSTR(buf.as_mut_ptr()));
            let rc = unsafe {
                if values {
                    RegEnumValueW(self.0, index, name, &mut len, None, None, None, None)
                } else {
                    RegEnumKeyExW(self.0, index, name, &mut len, None, None, None, None)
                }
            };
            if rc != ERROR_SUCCESS {
                break;
            }
            out.push(String::from_utf16_lossy(&buf[..len as usize]));
        }
        out
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, HANDLE};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_ACCESS_RIGHTS, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ};

    fn entries(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn policy_conflicts_match_exe_and_star() {
        let found = webview2_policy_conflicts_in(
            &entries(&[
                ("AdditionalBrowserArguments", "RUDRM-Agent.exe"),
                ("BrowserExecutableFolder", "*"),
                ("AdditionalBrowserArguments", "*"),
            ]),
            "rudrm-agent.exe",
        );
        assert_eq!(found, ["AdditionalBrowserArguments", "BrowserExecutableFolder"]);
    }

    #[test]
    fn policy_conflicts_ignore_other_apps() {
        let others = entries(&[("AdditionalBrowserArguments", "outlook.exe"), ("UserDataFolder", "rudrm-agent.exe.bak")]);
        assert!(webview2_policy_conflicts_in(&others, "rudrm-agent.exe").is_empty());
    }

    #[test]
    fn restricted_process_refuses_vm_read() {
        use std::os::windows::io::AsRawHandle;
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let open = |rights: PROCESS_ACCESS_RIGHTS| unsafe {
            OpenProcess(rights, false, child.id()).map(|h| CloseHandle(h).unwrap())
        };
        assert!(open(PROCESS_VM_READ).is_ok());

        let restricted = restrict_process(HANDLE(child.as_raw_handle()));
        let results = (open(PROCESS_VM_READ), open(PROCESS_ACCESS_RIGHTS(0x0004_0000)), open(PROCESS_QUERY_LIMITED_INFORMATION));
        child.kill().unwrap(); // the handle from spawn still can
        child.wait().unwrap();

        restricted.unwrap();
        let denied = |r: windows::core::Result<()>| r.unwrap_err().code() == ERROR_ACCESS_DENIED.to_hresult();
        assert!(denied(results.0), "VM_READ");
        assert!(denied(results.1), "WRITE_DAC");
        assert!(results.2.is_ok(), "the device service and the add-ins can still identify it");
    }
}
