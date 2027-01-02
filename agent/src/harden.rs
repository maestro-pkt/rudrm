//! Making the agent's own processes harder to tamper with from the same user.
//!
//! This raises the bar; it isn't a sandbox. A program of the same user that
//! acts before these run (starting the agent suspended, or in the moment a
//! thread exists before its own permissions are set), an administrator, or a
//! window hook that already had a DLL loaded before `restrict_module_loading()`
//! ran can still get in. WebView2's own processes, which draw the viewer page
//! and so hold its plaintext, are not restricted: they are another product's
//! sandbox, and they start and stop as it likes.
//!
//! `restrict_self()`'s DACLs stop another same-user program from opening this
//! one (`OpenProcess`) to read it or write code into it, but Windows has an
//! older way in that never opens the target process at all: a DLL named as a
//! global window hook (`SetWindowsHookEx`) or a legacy "extension point"
//! (AppInit DLL, IME, shell or input hook) gets loaded into every eligible
//! process, including this one, by the OS itself. `restrict_module_loading()`
//! closes that path and, separately, refuses to load anything not signed by
//! Microsoft from here on - which also means a same-user `OpenProcess` +
//! `WriteProcessMemory` + `LoadLibrary` injection fails if the payload isn't
//! Microsoft-signed, even before `restrict_self()`'s DACL would have blocked
//! the `OpenProcess` itself. Both policies are one-way for the life of the
//! process once set - that's also why they are never called from a test
//! (which shares a process with every other test in its binary) - threat
//! model T-30.

// Used by viewer.rs and pipe.rs, the two processes that handle decrypted content.
//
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
use windows::Win32::System::SystemServices::{
    PROCESS_MITIGATION_BINARY_SIGNATURE_POLICY, PROCESS_MITIGATION_EXTENSION_POINT_DISABLE_POLICY,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, GetCurrentThread, OpenThread, ProcessExtensionPointDisablePolicy,
    ProcessSignaturePolicy, SetProcessMitigationPolicy, THREAD_ACCESS_RIGHTS,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ,
};

/// Restricts this process and its threads before anything sensitive is in memory: replaces their
/// DACLs so same-user programs cannot read the process, inject into it, or restore those rights
/// (see module docs).
///
/// Called by: serve() in pipe.rs and run() in viewer.rs, as their first steps.
///
/// # Errors
/// `Err` if either DACL cannot be replaced.
pub fn restrict_self() -> Result<(), String> {
    // SAFETY: GetCurrentProcess returns a constant that always means "this process"; it needs no
    // closing.
    restrict_process(unsafe { GetCurrentProcess() })?;
    restrict_threads()
}

/// Stops this process from loading anything not signed by Microsoft, and from being handed a DLL
/// through a global hook or other legacy "extension point" - from this call on, not retroactively
/// (see module docs). Call it before anything else, so as little of the program's own startup as
/// possible runs without it; it cannot be undone for the life of the process.
///
/// This is the same "Code integrity guard" + "Disable extension points" pair Microsoft Edge sets
/// on its own browser process, so embedding WebView2 (viewer.rs) is a proven combination, not a
/// guess; WebView2's own browser/renderer processes are separate processes and keep their own
/// policy regardless of this one.
///
/// Called by: run() in viewer.rs and serve() in pipe.rs, as their first step (alongside
/// restrict_self()); main.rs and service_body() in device_service.rs for the device service,
/// whose own serve() is called directly by tests and must stay free of irreversible process-wide
/// state.
///
/// # Errors
/// `Err` if Windows refuses either policy. Both are meant to succeed on every supported Windows
/// version this agent targets; a refusal is itself worth treating as a reason not to continue.
pub fn restrict_module_loading() -> Result<(), String> {
    // Union field writes are always safe in Rust (only reads need `unsafe`): any bit pattern is a
    // valid u32. Bit 0 of each is the one flag named here; the rest are reserved and left zero.
    let mut signature = PROCESS_MITIGATION_BINARY_SIGNATURE_POLICY::default();
    signature.Anonymous.Flags = 1; // MicrosoftSignedOnly
    let mut extension_points = PROCESS_MITIGATION_EXTENSION_POINT_DISABLE_POLICY::default();
    extension_points.Anonymous.Flags = 1; // DisableExtensionPoints
    // SAFETY: each buffer is ours, alive for the call, and matches the size Windows expects for
    // the policy kind named beside it.
    unsafe {
        SetProcessMitigationPolicy(
            ProcessExtensionPointDisablePolicy,
            std::ptr::from_ref(&extension_points).cast::<c_void>(),
            std::mem::size_of_val(&extension_points),
        )
        .map_err(|e| format!("disabling extension points: {}", e.message()))?;
        SetProcessMitigationPolicy(
            ProcessSignaturePolicy,
            std::ptr::from_ref(&signature).cast::<c_void>(),
            std::mem::size_of_val(&signature),
        )
        .map_err(|e| format!("requiring Microsoft-signed modules: {}", e.message()))
    }
}

/// Replaces a process's permissions so that other programs run by the same
/// user can't read its memory, inject into it or give themselves back the
/// right to: SYSTEM keeps everything, the user can only identify, wait for and
/// end it, and `OWNER RIGHTS` takes away the owner's implicit WRITE_DAC.
///
/// Called by: restrict_self(), and a test on a child process.
///
/// # Errors
/// `Err` if the permissions can't be built or set.
pub fn restrict_process(process: HANDLE) -> Result<(), String> {
    // 0x101001: QUERY_LIMITED_INFORMATION | SYNCHRONIZE | TERMINATE.
    let sd = descriptor("0x101001")?;
    let set = apply(process, sd);
    // SAFETY: `sd` was allocated by Windows for descriptor(), is freed once, and isn't used
    // afterwards.
    unsafe {
        let _ = LocalFree(Some(HLOCAL(sd.0)));
    }
    set.map_err(|e| format!("restricting the process: {}", e.message()))
}

/// The same for every thread of this process, now and from here on: a thread
/// has its own permissions, and whoever may set its context can run code in
/// the process without opening the process at all.
///
/// Called by: restrict_self(), and a test.
///
/// # Errors
/// `Err` if the threads can't be listed or one can't be restricted.
pub fn restrict_threads() -> Result<(), String> {
    // Already done: the callback below looks after every thread since.
    if !THREAD_SD.load(Ordering::SeqCst).is_null() {
        return Ok(());
    }
    // 0x100800: SYNCHRONIZE | THREAD_QUERY_LIMITED_INFORMATION. Kept for good:
    // every new thread reads it. Set before the list is taken, so none is missed.
    // AtomicPtr = std::atomic<void*>. SeqCst is the strictest memory order.
    THREAD_SD.store(descriptor("0x100800")?.0, Ordering::SeqCst);
    let sd = PSECURITY_DESCRIPTOR(THREAD_SD.load(Ordering::SeqCst));
    let failed = |e: windows::core::Error| format!("restricting the threads: {}", e.message());
    // SAFETY: `entry` is a local with its size set, as the API requires; both handles are closed
    // once. `sd` is never freed, so it is valid for as long as the process runs.
    unsafe {
        // The Toolhelp API lists every thread on the system; keep the ones that are ours.
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0).map_err(failed)?;
        let mut entry = THREADENTRY32 { dwSize: std::mem::size_of::<THREADENTRY32>() as u32, ..Default::default() };
        let mut more = Thread32First(snapshot, &mut entry);
        let mut result = Ok(());
        while more.is_ok() && result.is_ok() {
            if entry.th32OwnerProcessID == GetCurrentProcessId() {
                // The right to change permissions, which is all that is needed here.
                /// WRITE_DAC, spelled out for threads.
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

/// The permissions every thread gets, or null until restrict_threads() has run. A global, because
/// the thread callback can't be given arguments.
static THREAD_SD: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

/// Windows calls this on every new thread before the thread's own code (a PE
/// TLS callback), including threads this program didn't create itself.
///
/// Called by: Windows' program loader, through THREAD_CALLBACK.
///
/// # Safety
/// Only the loader may call it. It runs while the loader's lock is held, so it must stay this
/// small.
unsafe extern "system" fn on_thread_start(_module: *mut c_void, reason: u32, _reserved: *mut c_void) {
    // The reason code for "a new thread is starting".
    /// DLL_THREAD_ATTACH from the Windows headers.
    const DLL_THREAD_ATTACH: u32 = 2;
    let sd = THREAD_SD.load(Ordering::SeqCst);
    if reason == DLL_THREAD_ATTACH && !sd.is_null() {
        // SAFETY: GetCurrentThread returns a constant that always means "this thread".
        let _ = apply(unsafe { GetCurrentThread() }, PSECURITY_DESCRIPTOR(sd));
    }
}

// The Rust spelling of a PE TLS callback: put a function pointer in the
// .CRT$XLB section (like MSVC `#pragma section`), and tell the compiler not to
// discard it as unused.
/// The entry that makes Windows call on_thread_start().
#[used]
#[link_section = ".CRT$XLB"]
static THREAD_CALLBACK: unsafe extern "system" fn(*mut c_void, u32, *mut c_void) = on_thread_start;

/// Builds the permissions: SYSTEM everything, the current user `user_mask`, no implicit owner
/// rights. The caller frees the result with LocalFree (or keeps it for good).
///
/// Called by: restrict_process() and restrict_threads().
///
/// # Errors
/// `Err` if the current user can't be read or the text isn't valid SDDL.
// Build a security descriptor from SDDL text (see pipe.rs `security`). OW = whoever owns the
// object; RC = read permissions only, which is all that entry allows.
fn descriptor(user_mask: &str) -> Result<PSECURITY_DESCRIPTOR, String> {
    let user = crate::pipe::security::current_user_sid().map_err(|e| format!("reading the current user: {e}"))?;
    let sddl = HSTRING::from(format!("D:P(A;;0x1fffff;;;SY)(A;;RC;;;OW)(A;;{user_mask};;;{user})"));
    let mut sd = PSECURITY_DESCRIPTOR::default();
    // SAFETY: `sddl` is a NUL-terminated wide string that outlives the call, and `sd` is a local
    // it fills in.
    unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(sddl.as_ptr()), SDDL_REVISION_1, &mut sd, None) }
        .map_err(|e| format!("building permissions: {}", e.message()))?;
    Ok(sd)
}

/// Puts the permissions `sd` on a process or thread.
///
/// Called by: restrict_process(), restrict_threads() and on_thread_start().
fn apply(object: HANDLE, sd: PSECURITY_DESCRIPTOR) -> windows::core::Result<()> {
    // SAFETY: every caller passes an open handle and a descriptor made by descriptor().
    unsafe { SetKernelObjectSecurity(object, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, sd) }
}

/// The subset of `(policy, exe-name)` pairs that applies to `exe`, sorted and deduplicated. Kept
/// pure (no registry reads) so it can be unit tested.
///
/// A pair applies when its exe name is `"*"` or matches `exe` ignoring case.
///
/// Called by: webview2_policy_conflicts().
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
///
/// Called by: run() in viewer.rs, which refuses to open when there are any.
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

/// An open registry key, closed by `Drop`. A one-field wrapper around the handle; `.0` accesses
/// it.
struct Key(HKEY);

/// Reading names from the registry.
impl Key {
    /// The key at `path` under `parent`, or None if it doesn't exist or can't be read.
    ///
    /// Called by: webview2_policy_conflicts().
    fn open(parent: HKEY, path: &str) -> Option<Key> {
        let mut key = HKEY::default();
        // SAFETY: the path string lives until the call returns, and `key` is a local it writes
        // to.
        let rc = unsafe { RegOpenKeyExW(parent, &HSTRING::from(path), None, KEY_READ, &mut key) };
        (rc == ERROR_SUCCESS).then_some(Key(key))
    }

    /// Its value names, or its subkey names.
    ///
    /// Called by: webview2_policy_conflicts().
    fn names(&self, values: bool) -> Vec<String> {
        let mut out = Vec::new();
        // The longest a value name can be.
        let mut buf = vec![0u16; 16384];
        // An endless counting loop, left by `break` when Windows says there are no more.
        for index in 0.. {
            let mut len = buf.len() as u32;
            let name = Some(PWSTR(buf.as_mut_ptr()));
            // SAFETY: `buf` and `len` are locals, and `len` is reset to the buffer's size before
            // each call.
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

/// Closes the key.
impl Drop for Key {
    /// Called by: Rust, when a `Key` goes out of scope.
    fn drop(&mut self) {
        // SAFETY: the handle was opened by Key::open() and is closed only here.
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

/// They need Windows but no elevation.
#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, HANDLE};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_ACCESS_RIGHTS, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ};

    /// Policy pairs from string literals.
    ///
    /// Called by: the two policy tests.
    fn entries(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    /// Upper and lower case don't matter, and each policy is listed once.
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

    /// Only the whole file name counts.
    #[test]
    fn policy_conflicts_ignore_other_apps() {
        let others = entries(&[("AdditionalBrowserArguments", "outlook.exe"), ("UserDataFolder", "rudrm-agent.exe.bak")]);
        assert!(webview2_policy_conflicts_in(&others, "rudrm-agent.exe").is_empty());
    }

    // These two tests really try to open the restricted process and threads.
    /// Restricts a child process (`ping`) and then tries to open it as another program would.
    #[test]
    fn restricted_process_refuses_vm_read() {
        use std::os::windows::io::AsRawHandle;
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        // SAFETY: a handle that was opened is closed at once and not used again.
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
        // SAFETY: as above, for a thread.
        let open = |tid: u32, rights: THREAD_ACCESS_RIGHTS| unsafe {
            OpenThread(rights, false, tid).map(|h| CloseHandle(h).unwrap())
        };
        // A thread that lives until the sender is dropped.
        let spawn = || {
            let (tid_tx, tid_rx) = mpsc::channel();
            let (stop_tx, stop_rx) = mpsc::channel::<()>();
            let thread = std::thread::spawn(move || {
                // SAFETY: GetCurrentThreadId has no requirements.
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
