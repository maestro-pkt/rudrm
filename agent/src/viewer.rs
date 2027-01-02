//! The Tier E protected viewer (threat model T-20).
//!
//! `SetWindowDisplayAffinity` only works on the calling process's own
//! windows, so rudrm-agent can't keep a Chrome or Edge window out of screen
//! capture (tried for real in T-19: access denied). Instead the agent opens
//! its *own* top-level window, excludes it from capture before anything is
//! shown, and hosts the same viewer page in it with WebView2. The page gets
//! its Tier E attestation token from this host (WebView2's postMessage
//! bridge), not from the browser extension, so a plain browser tab never
//! gets a Tier E lease.
//!
//! Hardening of the hosted page, all set before the first navigation:
//! - capture exclusion is applied and read back; if it doesn't stick, the
//!   window closes without loading anything;
//! - InPrivate profile (nothing persisted), DevTools, context menus, browser
//!   accelerator keys (print, save, find, DevTools) and the status bar off;
//! - navigation is pinned to `<server>/viewer/`; new windows and downloads
//!   are refused;
//! - `WEBVIEW2_*` environment overrides are dropped, so remote debugging
//!   can't be switched on from outside, except in a debug build with
//!   `HKCU\Software\RUDRM\EnableTestAutomation` = 1 (`--debug-port`,
//!   `--no-protect`, used by tests/manual/viewer-protected.mjs).
//! - the bridge answers only messages whose source is the server origin.
//!
//! Tier E lease keys stay here (`TierESession`): the page asks for a lease
//! request this device signs (`tier-e-lease-key`), hands back what the server
//! answered (`tier-e-unwrap`), and then sends ciphertext to `decrypt`. The
//! ML-KEM key and the segment keys never reach the page, and `wipe` drops
//! them.
//!
//! What it doesn't stop: a camera, kernel-level capture, or someone who can
//! read this process's (or WebView2's) memory - the same limits as Office.

// Layout of this file:
//   TierESession    the keys, and the requests the web page can make about them
//   helpers         input validation and small string functions
//   window_proc     Win32 window callback
//   run()           create window -> exclude from capture -> start WebView2 ->
//                   lock it down -> message bridge -> message loop -> clean up
// WebView2 is a COM API (the Edge browser engine as a control). Its handlers are
// registered with `add_Xxx(handler, &token)`, like addEventListener.
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{mpsc, Arc};

use serde_json::{json, Value};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use windows::core::{Interface, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{E_POINTER, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_APARTMENTTHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::capture;
use crate::device_api::DeviceApi;
use crate::lease_crypto::{decrypt_segment, lease_purpose, new_kem, unwrap_lease};
use crate::signer::DeviceSigner;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ml_kem::{DecapsulationKey, MlKem1024};
use zeroize::Zeroizing;

/// Everything `run` needs, built by `main.rs`: server, content id, optional preselected user,
/// signer, CA bundle, and the test-only switches.
pub struct ViewerOptions {
    /// Server base URL (`https://...`).
    pub server: String,
    /// Content UUID to open (`/viewer/<id>`).
    pub content_id: String,
    /// Preselect the client certificate whose subject is CN=<user>.
    pub user: Option<String>,
    /// Device signer (usually via the device service).
    pub signer: Arc<dyn DeviceSigner>,
    /// CA bundle the server's certificate is verified against.
    pub ca_bundle: PathBuf,
    /// Test automation only (see the module comment).
    pub debug_port: Option<u16>,
    /// Skip capture exclusion. Test-only, gated by `test_automation_enabled`.
    pub no_protect: bool,
}

/// The viewer's Tier E keys. Both zeroize when dropped or replaced.
// `pending`: the ML-KEM private key while the page is asking the server for a
// lease. `deks`: the segment keys from the latest lease.
#[derive(Default)]
struct TierESession {
    /// The license asked about and the key its lease is wrapped to.
    pending: Option<(String, DecapsulationKey<MlKem1024>)>,
    /// segmentId -> key, of the latest lease only.
    deks: HashMap<String, Zeroizing<Vec<u8>>>,
}

/// A required string from the page's message. `'a`: the returned text points into `msg`.
/// (`std::result::Result` is written in full because a COM `Result` type is also in scope here.)
///
/// Called by: TierESession::handle().
///
/// # Errors
/// `Err` naming the field if it is missing or not a string.
fn field<'a>(msg: &'a Value, name: &str) -> std::result::Result<&'a str, String> {
    msg.get(name).and_then(Value::as_str).ok_or_else(|| format!("{name} is required"))
}

/// An id from the page, before it becomes part of anything signed.
///
/// Called by: TierESession::lease_key().
///
/// # Errors
/// `Err` naming the field if the value isn't a UUID.
fn uuid(value: Option<&Value>, name: &str) -> std::result::Result<String, String> {
    value
        .and_then(Value::as_str)
        .filter(|s| valid_content_id(s))
        .map(str::to_string)
        .ok_or_else(|| format!("{name} must be a UUID"))
}

/// The requests the page can make about keys.
impl TierESession {
    /// A new key for a lease: what the device must sign, and the public JWK.
    ///
    /// Called by: the message handler in run(), for `tier-e-lease-key`.
    ///
    /// # Errors
    /// `Err` if an id is missing or isn't a UUID.
    // Step 1 of a Tier E lease. Every id from the page is checked to be a UUID before
    // it goes into the text the device key will sign.
    fn lease_key(&mut self, msg: &Value) -> std::result::Result<(String, Value), String> {
        let license_id = uuid(msg.get("licenseId"), "licenseId")?;
        let segments = msg
            .get("segmentIds")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty())
            .ok_or("segmentIds is required")?
            .iter()
            // `::<Vec<_>, _>` (the "turbofish") names the type to collect into; `_` lets the
            // compiler infer the rest.
            .map(|s| uuid(Some(s), "segmentIds"))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let previous = match msg.get("previousLeaseId") {
            None | Some(Value::Null) => None,
            v => Some(uuid(v, "previousLeaseId")?),
        };
        let (dk, public) = new_kem();
        let purpose = lease_purpose("tier-e-lease", &license_id, &public, &segments, previous.as_deref());
        // A new request replaces an unanswered one, whose key is wiped.
        self.pending = Some((license_id, dk));
        Ok((purpose, json!({ "kty": "AKP", "alg": "ML-KEM-1024", "pub": public })))
    }

    /// The requests answered without the server: `tier-e-unwrap`, `decrypt`, `wipe`.
    ///
    /// Called by: the message handler in run().
    ///
    /// # Errors
    /// `Err` if a field is missing, there is no key for the request, or decryption fails.
    fn handle(&mut self, kind: &str, msg: &Value) -> std::result::Result<Value, String> {
        match kind {
            "tier-e-unwrap" => {
                // `take()` moves the value out and leaves None, so each lease key is used once.
                let (_, dk) = self.pending.take().ok_or("no lease was asked for")?;
                let wrapped = msg
                    .get("segments")
                    .and_then(Value::as_array)
                    .ok_or("segments is required")?
                    .iter()
                    .map(|s| Ok((field(s, "segmentId")?.to_string(), field(s, "wrappedKey")?.to_string())))
                    .collect::<std::result::Result<Vec<_>, String>>()?;
                // Replaces the previous lease's keys, which are wiped as they are dropped.
                self.deks = unwrap_lease(&dk, field(msg, "kemCiphertext")?, field(msg, "leaseId")?, &wrapped)?;
                Ok(json!({}))
            }
            "decrypt" => {
                let dek = self.deks.get(field(msg, "segmentId")?).ok_or("no key for segment")?;
                let blob = B64.decode(field(msg, "blob")?).map_err(|e| format!("blob: {e}"))?;
                Ok(json!({ "plaintext": B64.encode(decrypt_segment(dek, &blob)?) }))
            }
            "wipe" => {
                // Replace the whole session with an empty one; the old keys are destroyed and
                // wiped.
                *self = Self::default();
                Ok(json!({}))
            }
            _ => Err("unknown request".into()),
        }
    }
}

/// A bridge reply: the request's id, `ok`, and the result or the error.
///
/// Called by: the message handler in run().
fn reply(id: Value, result: std::result::Result<Value, String>) -> String {
    let mut out = match result {
        Ok(mut fields) => {
            fields["ok"] = json!(true);
            fields
        }
        Err(e) => json!({ "ok": false, "error": e }),
    };
    out["id"] = id;
    out.to_string()
}

// A per-thread global holding the WebView2 controller, so that window_proc (which
// can't take extra arguments) can resize it. `RefCell` allows mutation through a
// shared reference, checked at run time.
thread_local! {
    static CONTROLLER: RefCell<Option<ICoreWebView2Controller>> = const { RefCell::new(None) };
}

/// A content id is a UUID; anything else is refused before it reaches a URL
/// or a command line.
///
/// Called by: run() and uuid() here; main.rs, link.rs, enroll.rs, and device_service.rs (as
/// `valid_uuid`).
pub fn valid_content_id(id: &str) -> bool {
    id.len() == 36
        && id.chars().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

/// A user email the viewer will preselect a certificate by: 1 to 254
/// characters of `[A-Za-z0-9@._+-]`. Anything else is refused before it
/// reaches a certificate-store lookup or a command line.
///
/// Called by: open_viewer() and spawn_viewer() in main.rs.
pub fn valid_user(user: &str) -> bool {
    !user.is_empty()
        && user.len() <= 254
        && user.chars().all(|c| c.is_ascii_alphanumeric() || "@._+-".contains(c))
}

/// Debug build and the per-user test switch both on.
///
/// Called by: run(), and serve() in device_service.rs.
pub fn test_automation_enabled() -> bool {
    if !cfg!(debug_assertions) {
        return false;
    }
    let key = HSTRING::from(r"Software\RUDRM");
    let name = HSTRING::from("EnableTestAutomation");
    let mut value: u32 = 0;
    let mut len = std::mem::size_of::<u32>() as u32;
    // SAFETY: `value` is a 4-byte local, `len` says so, and the flags let Windows write nothing
    // but a DWORD into it.
    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            &key,
            &name,
            RRF_RT_REG_DWORD,
            None,
            Some(&mut value as *mut u32 as *mut _),
            Some(&mut len),
        )
    };
    rc.is_ok() && value == 1
}

// COM returns strings the caller must free: copy into a Rust String, then
// CoTaskMemFree.
/// Called by: the event handlers in run().
fn take_pwstr(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    // SAFETY: WebView2 returned `p` as a NUL-terminated string, and it isn't null.
    let s = unsafe { p.to_string() }.unwrap_or_default();
    // SAFETY: the caller owns such a string; it is freed once and not used again.
    unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
    s
}

// "https://host:port/path" -> "https://host:port".
/// The origin decides which page may talk to the agent.
///
/// Called by: run(), for the server and for the source of every message.
fn origin_of(url: &str) -> String {
    // scheme://host[:port], no trailing slash
    let after = url.find("://").map(|i| i + 3).unwrap_or(0);
    match url[after..].find('/') {
        Some(j) => url[..after + j].to_string(),
        None => url.trim_end_matches('/').to_string(),
    }
}

// Keep the web view the size of the window; quit the loop when it closes.
/// Handles the messages Windows sends to the viewer's window.
///
/// Called by: Windows, on the thread that runs run().
///
/// # Safety
/// Only Windows may call it, with the arguments of a real window message.
unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match msg {
        WM_SIZE => {
            let mut rect = RECT::default();
            let _ = GetClientRect(hwnd, &mut rect);
            CONTROLLER.with(|c| {
                if let Some(c) = c.borrow().as_ref() {
                    let _ = c.SetBounds(rect);
                }
            });
            LRESULT(0)
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

/// The arguments the viewer's browser processes are started with. No proxy: the signed-in user can
/// set the system proxy without being an administrator, and could otherwise put their own program
/// between the page and the server (threat model T-20). The viewer needs a direct route.
/// Called by: run().
fn browser_arguments(debug_port: Option<u16>) -> String {
    let mut args = "--no-proxy-server".to_string();
    if let Some(port) = debug_port {
        args.push_str(&format!(" --remote-debugging-port={port}"));
    }
    args
}

/// Whether the server's certificate must pass server_cert.rs before this request from the page is
/// answered. Everything does that isn't known to release nothing, so a new request starts gated.
/// Called by: run().
fn needs_server_check(kind: &str) -> bool {
    !matches!(kind, "host-info" | "open-in-browser" | "wipe")
}

/// Opens the window and runs its message loop until it's closed. Must run on
/// a thread that can be a COM single-threaded apartment; `rt` runs the
/// attestation calls.
///
/// Called by: the `viewer` command in main.rs, on a thread of its own.
///
/// # Errors
/// `Err`, worded for the person, if the window can't be opened with every protection in place.
pub fn run(opts: ViewerOptions, rt: tokio::runtime::Handle) -> std::result::Result<(), String> {
    if !valid_content_id(&opts.content_id) {
        return Err("content id must be a UUID".into());
    }
    let automation = test_automation_enabled();
    if (opts.debug_port.is_some() || opts.no_protect) && !automation {
        return Err("--debug-port and --no-protect need a debug build and HKCU\\Software\\RUDRM\\EnableTestAutomation = 1".into());
    }
    // Before anything sensitive is in memory.
    // (see harden.rs)
    crate::harden::restrict_module_loading()?;
    crate::harden::restrict_self()?;
    // No outside overrides of the WebView2 runtime, profile or arguments:
    // not by policy (the registry), which would silently apply, ...
    let exe = std::env::current_exe().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()));
    let exe = exe.ok_or("cannot tell this program's own name")?;
    let policies = crate::harden::webview2_policy_conflicts(&exe);
    if !policies.is_empty() {
        return Err(format!("WebView2 policy {} is set for {exe}; the protected viewer won't open", policies.join(", ")));
    }
    // ... and not by environment variables.
    for (k, _) in std::env::vars() {
        if k.to_ascii_uppercase().starts_with("WEBVIEW2_") {
            std::env::remove_var(k);
        }
    }

    let server = opts.server.trim_end_matches('/').to_string();
    let origin = origin_of(&server);
    let url = format!("{server}/viewer/{}", opts.content_id);
    let allowed_prefix = format!("{server}/viewer/");

    // COM setup for this thread ("single-threaded apartment"): all COM calls and
    // callbacks happen on it.
    // SAFETY: the first COM call on this thread, which nothing else uses.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }.map_err(|e| format!("COM: {e}"))?;

    // ---- the window, excluded from capture before it's ever shown
    // SAFETY: `wc` and the strings outlive the calls, and window_proc has the signature Windows
    // expects.
    let hwnd = unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| e.to_string())?;
        let class = windows::core::w!("RudrmProtectedViewer");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: HINSTANCE(instance.0),
            lpszClassName: class,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            hIcon: crate::tray::rudrm_icon(),
            ..Default::default()
        };
        RegisterClassW(&wc);
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class,
            &HSTRING::from("RUDRM protected viewer"),
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            1100,
            820,
            None,
            None,
            Some(HINSTANCE(instance.0)),
            None,
        )
        .map_err(|e| format!("CreateWindowEx: {e}"))?
    };
    // Set the flag, then read it back. Without protection, nothing is loaded.
    let capture_state = if opts.no_protect {
        "not protected: --no-protect (test automation)".to_string()
    } else {
        capture::protect(hwnd).map_err(|e| format!("capture exclusion failed: {e}"))?;
        match capture::current_affinity(hwnd) {
            Ok(a) if a == WDA_EXCLUDEFROMCAPTURE.0 => "protected".to_string(),
            Ok(a) => return Err(format!("capture exclusion didn't stick (affinity {a})")),
            Err(e) => return Err(format!("reading capture exclusion: {e}")),
        }
    };
    // SAFETY: `hwnd` is the window made above, on this thread.
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOW);
    }

    // ---- WebView2: InPrivate, in a per-user folder (the install folder isn't
    // writable), one per viewer process: two WebView2 instances can't share a
    // folder unless their options match. Removed when the window closes.
    let data_path = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("RUDRM")
        .join("viewer")
        .join(std::process::id().to_string());
    let _ = std::fs::create_dir_all(&data_path);
    let data_dir = HSTRING::from(data_path.as_os_str());

    // WebView2 creation is asynchronous and callback-based. Each block here starts the
    // operation, pumps messages until the callback fires, and takes the result from a
    // channel, which makes it look synchronous.
    let environment: ICoreWebView2Environment = {
        let options = CoreWebView2EnvironmentOptions::default();
        // SAFETY: the object isn't shared yet.
        unsafe { options.set_additional_browser_arguments(browser_arguments(opts.debug_port)) };
        let options: ICoreWebView2EnvironmentOptions = options.into();
        let (tx, rx) = mpsc::channel();
        CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
            // SAFETY: a COM call on the thread that initialized COM; `data_dir` is owned by this
            // lambda.
            Box::new(move |handler| unsafe {
                CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &data_dir, &options, &handler)
                    .map_err(webview2_com::Error::WindowsError)
            }),
            Box::new(move |hr, env| {
                hr?;
                tx.send(env.ok_or_else(|| windows::core::Error::from(E_POINTER))).ok();
                Ok(())
            }),
        )
        .map_err(|e| format!("WebView2 environment: {e:?} (is the WebView2 runtime installed?)"))?;
        rx.recv().map_err(|e| e.to_string())?.map_err(|e| e.to_string())?
    };

    let controller: ICoreWebView2Controller = {
        // `cast` is COM QueryInterface: ask for a newer interface of the same object.
        let env10: ICoreWebView2Environment10 = environment.cast().map_err(|e| e.to_string())?;
        // SAFETY: the calls down to the message loop are COM calls on objects this thread made,
        // which is the only thread that uses them.
        let copts = unsafe { env10.CreateCoreWebView2ControllerOptions() }.map_err(|e| e.to_string())?;
        // SAFETY: as above.
        unsafe { copts.SetIsInPrivateModeEnabled(true) }.map_err(|e| e.to_string())?;
        let (tx, rx) = mpsc::channel();
        CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
            // SAFETY: as above; `hwnd` outlives the web view.
            Box::new(move |handler| unsafe {
                env10
                    .CreateCoreWebView2ControllerWithOptions(hwnd, &copts, &handler)
                    .map_err(webview2_com::Error::WindowsError)
            }),
            Box::new(move |hr, c| {
                hr?;
                tx.send(c.ok_or_else(|| windows::core::Error::from(E_POINTER))).ok();
                Ok(())
            }),
        )
        .map_err(|e| format!("WebView2 controller: {e:?}"))?;
        rx.recv().map_err(|e| e.to_string())?.map_err(|e| e.to_string())?
    };

    // SAFETY: as above; `rect` is a local.
    let webview = unsafe {
        let mut rect = RECT::default();
        let _ = GetClientRect(hwnd, &mut rect);
        controller.SetBounds(rect).map_err(|e| e.to_string())?;
        controller.SetIsVisible(true).map_err(|e| e.to_string())?;
        controller.CoreWebView2().map_err(|e| e.to_string())?
    };
    CONTROLLER.with(|c| *c.borrow_mut() = Some(controller.clone()));

    // Switch browser features off.
    // SAFETY: as above.
    unsafe {
        let s = webview.Settings().map_err(|e| e.to_string())?;
        s.SetAreDevToolsEnabled(automation).map_err(|e| e.to_string())?;
        s.SetAreDefaultContextMenusEnabled(false).map_err(|e| e.to_string())?;
        s.SetIsStatusBarEnabled(false).map_err(|e| e.to_string())?;
        s.SetIsZoomControlEnabled(true).map_err(|e| e.to_string())?;
        let s3: ICoreWebView2Settings3 = s.cast().map_err(|e| e.to_string())?;
        s3.SetAreBrowserAcceleratorKeysEnabled(false).map_err(|e| e.to_string())?;
    }

    // COM writes an event registration id here; we never unregister.
    let mut token = 0i64;
    // SAFETY: as above. WebView2 calls these handlers on this thread, and each owns what it uses.
    // A string it returns is freed by take_pwstr().
    unsafe {
        // Only this item's viewer page.
        // Three event handlers that refuse things: other URLs, new windows, downloads.
        // `Box::new(move |_, args| ..)` is a heap-allocated lambda; `_` is the unused
        // sender argument.
        let prefix = allowed_prefix.clone();
        webview
            .add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut uri = PWSTR::null();
                        args.Uri(&mut uri)?;
                        if !take_pwstr(uri).starts_with(&prefix) {
                            args.SetCancel(true)?;
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )
            .map_err(|e| e.to_string())?;
        webview
            .add_NewWindowRequested(
                &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        args.SetHandled(true)?; // handled = nothing opens
                    }
                    Ok(())
                })),
                &mut token,
            )
            .map_err(|e| e.to_string())?;
        let wv4: ICoreWebView2_4 = webview.cast().map_err(|e| e.to_string())?;
        wv4.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;

        // The user's client certificate, from their Windows store.
        let want = opts.user.as_ref().map(|u| u.to_ascii_lowercase());
        let wv5: ICoreWebView2_5 = webview.cast().map_err(|e| e.to_string())?;
        // When the server asks for a client certificate, pick the wanted user's.
        wv5.add_ClientCertificateRequested(
            &ClientCertificateRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let certs = args.MutuallyTrustedCertificates()?;
                let mut n = 0u32;
                certs.Count(&mut n)?;
                // The wanted person's newest certificate, when they have more than one.
                let mut chosen = None;
                let mut chosen_from = f64::MIN;
                for i in 0..n {
                    let cert = certs.GetValueAtIndex(i)?;
                    let mut subject = PWSTR::null();
                    cert.Subject(&mut subject)?;
                    let subject = take_pwstr(subject).to_ascii_lowercase();
                    // WebView2 gives the subject's common name ("alice@rudrm.test");
                    // accept a full DN too.
                    let matches = match &want {
                        Some(w) => subject == *w || subject.split(',').any(|p| p.trim() == format!("cn={w}")),
                        None => n == 1,
                    };
                    if matches {
                        let mut from = 0f64;
                        cert.ValidFrom(&mut from)?;
                        if from > chosen_from {
                            chosen = Some(cert);
                            chosen_from = from;
                        }
                    }
                }
                // No match: leave it to WebView2's own certificate picker.
                if let Some(cert) = chosen {
                    args.SetSelectedCertificate(&cert)?;
                    args.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
    }

    // ---- the bridge: the page asks, the agent answers (attestation runs on tokio)
    // THE BRIDGE. The page does window.chrome.webview.postMessage({...}); the handler
    // below runs on this (UI) thread. Slow work runs on tokio, which can't touch the
    // web view, so it puts the reply on a channel and posts WM_APP to wake this
    // thread; the message loop at the bottom then delivers it.
    // SAFETY: GetCurrentThreadId has no requirements.
    let ui_thread = unsafe { GetCurrentThreadId() };
    let (reply_tx, reply_rx) = mpsc::channel::<String>();
    // Copies for the lambda, which must own everything it uses.
    let att = (opts.server.clone(), opts.ca_bundle.clone(), opts.signer.clone());
    let api = Arc::new(DeviceApi::new(&opts.server, &opts.ca_bundle, opts.signer.clone(), None)?);
    let session = Rc::new(RefCell::new(TierESession::default()));
    // What the machine trusts to sign the server's certificate (see server_cert.rs).
    let bundle = std::fs::read(&opts.ca_bundle).map_err(|e| format!("reading CA bundle: {e}"))?;
    // Answers one request from the page.
    let answer = {
        let capture_state = capture_state.clone();
        let origin = origin.clone();
        let session = session.clone();
        Rc::new(move |msg: Value, send: Box<dyn Fn(String) + Send>| {
            let id = msg.get("id").cloned().unwrap_or(Value::Null);
            // The requests the page can make. `tier-e-lease-key` needs a server round trip;
            // the last arm handles the ones that are purely local (unwrap, decrypt, wipe).
            match msg.get("type").and_then(Value::as_str) {
                Some("host-info") => send(reply(id, Ok(json!({"host": "rudrm-agent", "capture": capture_state})))),
                Some("attest") => {
                    let (server, ca, signer) = att.clone();
                    rt.spawn(async move {
                        let r = crate::attest::attest(&server, &ca, signer).await.map(|res| {
                            json!({"attestationToken": res.attestation_token,
                                "attestationExpiresAt": res.attestation_expires_at})
                        });
                        send(reply(id, r));
                    });
                }
                Some("open-in-browser") => {
                    // Backstop for a device that turns out not to be Tier-E-capable
                    // inside this window (pending/rejected enrollment, no TPM):
                    // hand the item to the default browser, which renders Tier D
                    // under the user's own certificate. Only this origin's viewer
                    // URL for a validated content id is ever launched.
                    let content = msg.get("contentId").and_then(Value::as_str).unwrap_or("");
                    let r = if valid_content_id(content) {
                        let url = format!("{origin}/viewer/{content}");
                        std::process::Command::new("rundll32.exe")
                            .args(["url.dll,FileProtocolHandler", &url])
                            .spawn()
                            .map(|_| json!({"opened": true}))
                            .map_err(|e| e.to_string())
                    } else {
                        Err("contentId must be a UUID".to_string())
                    };
                    send(reply(id, r));
                }
                Some("tier-e-lease-key") => match session.borrow_mut().lease_key(&msg) {
                    Ok((purpose, kem)) => {
                        let api = api.clone();
                        rt.spawn(async move {
                            let r = api
                                .proof(&purpose)
                                .await
                                .map(|proof| json!({"clientKemPub": kem, "deviceProof": proof}));
                            send(reply(id, r));
                        });
                    }
                    Err(e) => send(reply(id, Err(e))),
                },
                kind => send(reply(id, session.borrow_mut().handle(kind.unwrap_or(""), &msg))),
            }
        })
    };
    // So that the browser keeps the certificate of what it loads, for the check below. Waited for,
    // so that the page's own requests are already recorded.
    let enabling = webview.clone();
    CallDevToolsProtocolMethodCompletedHandler::wait_for_async_operation(
        // SAFETY: a COM call on the thread that made the web view.
        Box::new(move |handler| unsafe {
            enabling
                .CallDevToolsProtocolMethod(&HSTRING::from("Network.enable"), &HSTRING::from("{}"), &handler)
                .map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(|hr, _| hr),
    )
    .map_err(|e| format!("WebView2 network events: {e:?}"))?;
    // Set when the server's certificate failed the check: the window then closes.
    let distrusted = Rc::new(RefCell::new(None::<String>));
    let failure = distrusted.clone();
    // SAFETY: as above. PostThreadMessageW, which `send` uses on other threads, may be called
    // from any thread.
    unsafe {
        webview
            .add_WebMessageReceived(
                &WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
                    let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
                    // PostQuitMessage doesn't stop what is already queued, so a failure is kept
                    // and looked at here, before an answer, and before a reply is delivered.
                    if failure.borrow().is_some() {
                        return Ok(());
                    }
                    let mut src = PWSTR::null();
                    args.Source(&mut src)?;
                    if origin_of(&take_pwstr(src)) != origin {
                        return Ok(()); // not our page
                    }
                    let mut raw = PWSTR::null();
                    args.WebMessageAsJson(&mut raw)?;
                    let msg: Value = serde_json::from_str(&take_pwstr(raw)).unwrap_or(Value::Null);
                    let tx = reply_tx.clone();
                    // "Deliver this reply", callable from any thread.
                    let send = Box::new(move |r: String| {
                        tx.send(r).ok();
                        PostThreadMessageW(ui_thread, WM_APP, WPARAM(0), LPARAM(0)).ok();
                    });
                    if !needs_server_check(msg.get("type").and_then(Value::as_str).unwrap_or("")) {
                        answer(msg, send);
                        return Ok(());
                    }
                    // Asked every time, so that a certificate swapped after the page loaded is seen.
                    let (answer, session, bundle, asked) = (answer.clone(), session.clone(), bundle.clone(), origin.clone());
                    let failure = failure.clone();
                    sender.CallDevToolsProtocolMethod(
                        &HSTRING::from("Network.getCertificate"),
                        &HSTRING::from(json!({ "origin": origin }).to_string()),
                        &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
                            let checked = result
                                .map_err(|e| e.to_string())
                                .and_then(|()| crate::server_cert::check_reply(&bundle, &asked, &json));
                            match checked {
                                Ok(()) if failure.borrow().is_some() => {}
                                Ok(()) => answer(msg, send),
                                // Final, and the window goes: a retry could be answered over a
                                // genuine connection while the page still comes from another.
                                Err(e) => {
                                    let _ = session.borrow_mut().handle("wipe", &Value::Null);
                                    *failure.borrow_mut() = Some(e);
                                    PostQuitMessage(0);
                                }
                            }
                            Ok(())
                        })),
                    )?;
                    Ok(())
                })),
                &mut token,
            )
            .map_err(|e| e.to_string())?;
        webview.Navigate(&HSTRING::from(url.as_str())).map_err(|e| e.to_string())?;
    }

    // ---- message loop
    // The standard Win32 message loop, with one addition: WM_APP posted to the thread
    // (no window) means "replies are waiting".
    let mut msg = MSG::default();
    loop {
        // SAFETY: `msg` is a local.
        let got: BOOL = unsafe { GetMessageW(&mut msg, None, 0, 0) };
        if got.0 <= 0 {
            break;
        }
        if distrusted.borrow().is_some() {
            break; // no reply still waiting is delivered
        }
        if msg.hwnd.is_invalid() && msg.message == WM_APP {
            while let Ok(reply) = reply_rx.try_recv() {
                // SAFETY: a COM call on the web view's own thread.
                unsafe {
                    let _ = webview.PostWebMessageAsJson(&HSTRING::from(reply.as_str()));
                }
            }
            continue;
        }
        // SAFETY: `msg` was filled in by GetMessageW.
        unsafe {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        // A check that failed while this was dispatched ends the loop before anything else does.
        if distrusted.borrow().is_some() {
            break;
        }
    }
    CONTROLLER.with(|c| {
        if let Some(c) = c.borrow_mut().take() {
            // SAFETY: the controller is closed once: take() emptied the global.
            unsafe {
                let _ = c.Close();
            }
        }
    });
    drop(webview);
    drop(environment);
    // The browser processes release the folder shortly after Close.
    for _ in 0..20 {
        if std::fs::remove_dir_all(&data_path).is_ok() || !data_path.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    if let Some(e) = distrusted.borrow_mut().take() {
        return Err(format!("The viewer closed: the server's certificate is not one this computer's RUDRM settings trust. ({e})"));
    }
    Ok(())
}

// Test helpers below stand in for the server and the page.
/// No window and no WebView2: they test the keys and the string checks.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::lease_crypto::tests::{server_encrypt, server_lease};
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;

    #[test]
    fn every_request_about_keys_needs_a_checked_server() {
        for kind in ["attest", "tier-e-lease-key", "tier-e-unwrap", "decrypt", "something-new"] {
            assert!(needs_server_check(kind), "{kind}");
        }
        for kind in ["host-info", "open-in-browser", "wipe"] {
            assert!(!needs_server_check(kind), "{kind}");
        }
    }

    #[test]
    fn the_viewer_never_uses_a_proxy() {
        assert_eq!(browser_arguments(None), "--no-proxy-server");
        assert_eq!(browser_arguments(Some(9222)), "--no-proxy-server --remote-debugging-port=9222");
    }

    /// A license id.
    const LIC: &str = "7c405506-a7d0-4b58-9a2a-f454813bea46";
    /// A segment id.
    const SEG_A: &str = "0862fe97-ccae-4188-9d9b-53e28ac78d53";
    /// Another segment id.
    const SEG_B: &str = "7f2b7c15-385b-4c33-9b46-ed0a08ced06a";

    /// Runs one whole lease: asks the session for its key, plays the server, and hands back the
    /// wrapped key.
    ///
    /// Called by: the tests below.
    fn lease(session: &mut TierESession, lease_id: &str, segment: &str, key: [u8; 32]) {
        let (_, kem) = session.lease_key(&json!({"licenseId": LIC, "segmentIds": [segment]})).unwrap();
        let (ct, wrapped) = server_lease(kem["pub"].as_str().unwrap(), lease_id, &[(segment, key)]);
        let segments: Vec<Value> = wrapped.iter().map(|(s, k)| json!({"segmentId": s, "wrappedKey": k})).collect();
        session
            .handle("tier-e-unwrap", &json!({"leaseId": lease_id, "kemCiphertext": ct, "segments": segments}))
            .unwrap();
    }

    /// Encrypts "text" with `key` and asks the session to decrypt it as `segment`.
    ///
    /// Called by: tier_e_unwrap_replaces_and_zeroizes().
    fn decrypt(session: &mut TierESession, segment: &str, key: [u8; 32]) -> std::result::Result<Value, String> {
        let blob = B64.encode(server_encrypt(&key, b"text"));
        session.handle("decrypt", &json!({"segmentId": segment, "blob": blob}))
    }

    /// The purpose covers the public key, both segments and the previous lease.
    #[test]
    fn tier_e_lease_key_signs_for_its_own_key() {
        let mut session = TierESession::default();
        let msg = json!({"licenseId": LIC, "segmentIds": [SEG_A, SEG_B], "previousLeaseId": SEG_B});
        let (purpose, kem) = session.lease_key(&msg).unwrap();
        assert_eq!((kem["kty"].as_str(), kem["alg"].as_str()), (Some("AKP"), Some("ML-KEM-1024")));
        let ids = [SEG_A.to_string(), SEG_B.to_string()];
        let public = kem["pub"].as_str().unwrap();
        assert_eq!(purpose, crate::lease_crypto::lease_purpose("tier-e-lease", LIC, public, &ids, Some(SEG_B)));
    }

    /// Line breaks and commas in an id could change what gets signed.
    #[test]
    fn tier_e_refuses_ids_that_are_not_uuids() {
        let mut session = TierESession::default();
        for msg in [
            json!({"licenseId": "L\nclip-pending", "segmentIds": [SEG_A]}),
            json!({"licenseId": LIC, "segmentIds": []}),
            json!({"licenseId": LIC, "segmentIds": [format!("{SEG_A},{SEG_B}")]}),
            json!({"licenseId": LIC, "segmentIds": [SEG_A], "previousLeaseId": "x\ny"}),
        ] {
            assert!(session.lease_key(&msg).is_err(), "{msg}");
        }
    }

    /// After a new lease the keys of the old one are gone.
    #[test]
    fn tier_e_unwrap_replaces_and_zeroizes() {
        let mut session = TierESession::default();
        lease(&mut session, "lease-1", SEG_A, [1; 32]);
        let plain = decrypt(&mut session, SEG_A, [1; 32]).unwrap();
        assert_eq!(B64.decode(plain["plaintext"].as_str().unwrap()).unwrap(), b"text");
        lease(&mut session, "lease-2", SEG_B, [2; 32]);
        assert_eq!(session.deks.keys().collect::<Vec<_>>(), [SEG_B]);
        assert_eq!(decrypt(&mut session, SEG_A, [1; 32]).unwrap_err(), "no key for segment");
    }

    /// Neither the segment keys nor an unanswered lease key survives.
    #[test]
    fn tier_e_wipe_clears_session() {
        let mut session = TierESession::default();
        lease(&mut session, "lease-1", SEG_A, [1; 32]);
        session.lease_key(&json!({"licenseId": LIC, "segmentIds": [SEG_A]})).unwrap();
        session.handle("wipe", &json!({})).unwrap();
        assert!(session.deks.is_empty() && session.pending.is_none());
        assert!(session.handle("tier-e-unwrap", &json!({"leaseId": "l", "kemCiphertext": "", "segments": []})).is_err());
    }

    /// Paths, spaces and extra options are refused.
    #[test]
    fn content_ids_and_users_are_checked_before_use() {
        assert!(valid_content_id("7c405506-a7d0-4b58-9a2a-f454813bea46"));
        assert!(!valid_content_id("7c405506-a7d0-4b58-9a2a-f454813bea4"));
        assert!(!valid_content_id("../../admin-a7d0-4b58-9a2a-f454813bea46"));
        assert!(!valid_content_id("7c405506 a7d0-4b58-9a2a-f454813bea46"));
        assert!(valid_user("alice@rudrm.test"));
        assert!(!valid_user("alice@rudrm.test --debug-port 9"));
        assert!(!valid_user(""));
    }

    /// A host that only starts like the server's is a different origin.
    #[test]
    fn origin_is_scheme_host_port() {
        assert_eq!(origin_of("https://localhost:8443/viewer/x?y"), "https://localhost:8443");
        assert_eq!(origin_of("https://localhost:8443"), "https://localhost:8443");
        assert_eq!(origin_of("https://localhost:8443.evil.test/viewer"), "https://localhost:8443.evil.test");
    }
}
