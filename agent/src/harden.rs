//! Making the agent's own processes harder to tamper with from the same user.
//!
//! This raises the bar; it isn't a sandbox. A program of the same user that
//! acts before these run (starting the agent suspended, or in the moment a
//! thread exists before its own permissions are set), an administrator, or a
//! window hook can still get in. WebView2's own processes, which draw the
//! viewer page and so hold its plaintext, are not restricted: they are
//! another product's sandbox, and they start and stop as it likes.

// Windows lets programs of the same user open each other. This replaces the
// permissions (DACL) on our own process and threads to take most of that away.
// The hex numbers are access-right bit masks.
use std::ffi::c_void;
use std::sync::atomic::{AtomicPtr, Ordering};
use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, LocalFree, ERROR_INVALID_PARAMETER, ERROR_SUCCESS, HANDLE, HLOCAL};
use windows::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows::Win32::Security::{
    SetKernelObjectSecurity, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, GetCurrentThread, OpenThread, THREAD_ACCESS_RIGHTS,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ,
};

/// This process and its threads. Call it before anything sensitive is in memory.
// The process first, then its threads.
/// Restricts this process and its threads before anything sensitive is in
/// memory: replaces their DACLs so same-user programs cannot read the
/// process, inject into it, or restore those rights (see module docs).
///
/// # Errors
/// `Err` if either DACL cannot be replaced.
pub fn restrict_self() -> Result<(), String> {
    restrict_process(unsafe { GetCurrentProcess() })?;
    restrict_threads()
}

/// Replaces a process's permissions so that other programs run by the same
/// user can't read its memory, inject into it or give themselves back the
/// right to: SYSTEM keeps everything, the user can only identify, wait for and
/// end it, and `OWNER RIGHTS` takes away the owner's implicit WRITE_DAC.
pub fn restrict_process(process: HANDLE) -> Result<(), String> {
    // 0x101001: QUERY_LIMITED_INFORMATION | SYNCHRONIZE | TERMINATE.
    let sd = descriptor("0x101001")?;
    let set = apply(process, sd);
    unsafe {
        let _ = LocalFree(Some(HLOCAL(sd.0)));
    }
    set.map_err(|e| format!("restricting the process: {}", e.message()))
}

/// The same for every thread of this process, now and from here on: a thread
/// has its own permissions, and whoever may set its context can run code in
/// the process without opening the process at all.
pub fn restrict_threads() -> Result<(), String> {
    if !THREAD_SD.load(Ordering::SeqCst).is_null() {
        return Ok(());
    }
    // 0x100800: SYNCHRONIZE | THREAD_QUERY_LIMITED_INFORMATION. Kept for good:
    // every new thread reads it. Set before the list is taken, so none is missed.
    // AtomicPtr = std::atomic<void*>. SeqCst is the strictest memory order.
    THREAD_SD.store(descriptor("0x100800")?.0, Ordering::SeqCst);
    let sd = PSECURITY_DESCRIPTOR(THREAD_SD.load(Ordering::SeqCst));
    let failed = |e: windows::core::Error| format!("restricting the threads: {}", e.message());
    unsafe {
        // The Toolhelp API lists every thread on the system; keep the ones that are ours.
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0).map_err(failed)?;
        let mut entry = THREADENTRY32 { dwSize: std::mem::size_of::<THREADENTRY32>() as u32, ..Default::default() };
        let mut more = Thread32First(snapshot, &mut entry);
        let mut result = Ok(());
        while more.is_ok() && result.is_ok() {
            if entry.th32OwnerProcessID == GetCurrentProcessId() {
                const WRITE_DAC: THREAD_ACCESS_RIGHTS = THREAD_ACCESS_RIGHTS(0x0004_0000);
                match OpenThread(WRITE_DAC, false, entry.th32ThreadID) {
                    Ok(thread) => {
                        result = apply(thread, sd);
                        let _ = CloseHandle(thread);
                    }
                    // It ended meanwhile.
                    // Two errors are expected and ignored; anything else stops the loop.
                    Err(e) if e.code() == ERROR_INVALID_PARAMETER.to_hresult() => {}
                    // Already restricted by the callback below.
                    Err(e) if e.code() == windows::Win32::Foundation::ERROR_ACCESS_DENIED.to_hresult() => {}
                    Err(e) => result = Err(e),
                }
            }
            more = Thread32Next(snapshot, &mut entry);
        }
        let _ = CloseHandle(snapshot);
        result.map_err(failed)
    }
}

// A global, initially null.
static THREAD_SD: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

/// Windows calls this on every new thread before the thread's own code (a PE
/// TLS callback), including threads this program didn't create itself.
unsafe extern "system" fn on_thread_start(_module: *mut c_void, reason: u32, _reserved: *mut c_void) {
    const DLL_THREAD_ATTACH: u32 = 2;
    let sd = THREAD_SD.load(Ordering::SeqCst);
    if reason == DLL_THREAD_ATTACH && !sd.is_null() {
        let _ = apply(unsafe { GetCurrentThread() }, PSECURITY_DESCRIPTOR(sd));
    }
}

// The Rust spelling of a PE TLS callback: put a function pointer in the
// .CRT$XLB section (like MSVC `#pragma section`), and tell the compiler not to
// discard it as unused.
#[used]
#[link_section = ".CRT$XLB"]
static THREAD_CALLBACK: unsafe extern "system" fn(*mut c_void, u32, *mut c_void) = on_thread_start;

/// SYSTEM everything, the current user `user_mask`, no implicit owner rights.
// Build a security descriptor from SDDL text (see pipe.rs `security`).
// RC = read permissions only, which is all the OWNER RIGHTS entry allows.
fn descriptor(user_mask: &str) -> Result<PSECURITY_DESCRIPTOR, String> {
    let user = crate::pipe::security::current_user_sid().map_err(|e| format!("reading the current user: {e}"))?;
    let sddl = HSTRING::from(format!("D:P(A;;0x1fffff;;;SY)(A;;RC;;;OW)(A;;{user_mask};;;{user})"));
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(sddl.as_ptr()), SDDL_REVISION_1, &mut sd, None) }
        .map_err(|e| format!("building permissions: {}", e.message()))?;
    Ok(sd)
}

fn apply(object: HANDLE, sd: PSECURITY_DESCRIPTOR) -> windows::core::Result<()> {
    unsafe { SetKernelObjectSecurity(object, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, sd) }
}

/// Of (policy, value name) pairs, the policies that apply to `exe`.
// Pure list filtering (kept separate so it can be tested): filter by exe name or
// "*", keep the policy names, sort, remove duplicates.
/// The subset of `(policy, exe-name)` pairs that applies to `exe`, sorted and
/// deduplicated. Kept pure (no registry reads) so it can be unit tested.
///
/// A pair applies when its exe name is `"*"` or matches `exe` ignoring case.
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
    // Enumerate each policy subkey and its value names.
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

// A one-field wrapper around a registry handle, so that `Drop` closes it
// automatically (RAII). `.0` accesses that field.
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
        // An endless counting loop, left by `break` when Windows says there are no more.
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

    // These two tests really try to open the restricted process and threads.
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
        let terminate = open(PROCESS_ACCESS_RIGHTS(0x0001));
        child.kill().unwrap(); // the handle from spawn still can
        child.wait().unwrap();

        restricted.unwrap();
        let denied = |r: windows::core::Result<()>| r.unwrap_err().code() == ERROR_ACCESS_DENIED.to_hresult();
        assert!(denied(results.0), "VM_READ");
        assert!(denied(results.1), "WRITE_DAC");
        assert!(results.2.is_ok(), "the device service and the add-ins can still identify it");
        assert!(terminate.is_ok(), "its user can still end it");
    }

    /// A thread has its own permissions: with them, a process's memory needn't
    /// be opened at all to run code in it.
    #[test]
    fn restricted_threads_refuse_set_context() {
        use std::sync::mpsc;
        use windows::Win32::System::Threading::{
            GetCurrentThreadId, OpenThread, THREAD_ACCESS_RIGHTS, THREAD_QUERY_LIMITED_INFORMATION, THREAD_SET_CONTEXT,
        };
        let open = |tid: u32, rights: THREAD_ACCESS_RIGHTS| unsafe {
            OpenThread(rights, false, tid).map(|h| CloseHandle(h).unwrap())
        };
        // A thread that lives until the sender is dropped.
        let spawn = || {
            let (tid_tx, tid_rx) = mpsc::channel();
            let (stop_tx, stop_rx) = mpsc::channel::<()>();
            let thread = std::thread::spawn(move || {
                tid_tx.send(unsafe { GetCurrentThreadId() }).unwrap();
                let _ = stop_rx.recv();
            });
            (tid_rx.recv().unwrap(), stop_tx, thread)
        };
        let before = spawn();
        assert!(open(before.0, THREAD_SET_CONTEXT).is_ok());

        restrict_threads().unwrap();
        let after = spawn();

        for (name, tid) in [("started before", before.0), ("started after", after.0)] {
            let denied = open(tid, THREAD_SET_CONTEXT).unwrap_err().code() == ERROR_ACCESS_DENIED.to_hresult();
            assert!(denied, "{name}: SET_CONTEXT");
            // The owner can't give itself the right back (WRITE_DAC).
            assert!(open(tid, THREAD_ACCESS_RIGHTS(0x0004_0000)).is_err(), "{name}: WRITE_DAC");
            assert!(open(tid, THREAD_QUERY_LIMITED_INFORMATION).is_ok(), "{name}: query");
        }
        for (_, stop, thread) in [before, after] {
            drop(stop);
            thread.join().unwrap();
        }
    }
}
