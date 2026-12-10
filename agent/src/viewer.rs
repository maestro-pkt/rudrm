//! The Tier E protected viewer (threat model T-20).
//!
//! `SetWindowDisplayAffinity` only works on the calling process's own
//! windows, so drm-agent can't keep a Chrome or Edge window out of screen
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
//!   `HKCU\Software\PQ-DRM\EnableTestAutomation` = 1 (`--debug-port`,
//!   `--no-protect`, used by tests/manual/viewer-protected.mjs).
//! - the bridge answers only messages whose source is the server origin.
//!
//! What it doesn't stop: a camera, kernel-level capture, or someone who can
//! read this process's (or WebView2's) memory - the same limits as Office.

use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::mpsc;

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

pub struct ViewerOptions {
    pub server: String,
    pub content_id: String,
    /// Preselect the client certificate whose subject is CN=<user>.
    pub user: Option<String>,
    pub device_id: String,
    pub device_key: PathBuf,
    pub ca_bundle: PathBuf,
    /// Test automation only (see the module comment).
    pub debug_port: Option<u16>,
    pub no_protect: bool,
}

thread_local! {
    static CONTROLLER: RefCell<Option<ICoreWebView2Controller>> = const { RefCell::new(None) };
}

/// A content id is a UUID; anything else is refused before it reaches a URL
/// or a command line.
pub fn valid_content_id(id: &str) -> bool {
    id.len() == 36
        && id.chars().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

pub fn valid_user(user: &str) -> bool {
    !user.is_empty()
        && user.len() <= 254
        && user.chars().all(|c| c.is_ascii_alphanumeric() || "@._+-".contains(c))
}

/// Debug build and the per-user test switch both on.
pub fn test_automation_enabled() -> bool {
    if !cfg!(debug_assertions) {
        return false;
    }
    let key = HSTRING::from(r"Software\PQ-DRM");
    let name = HSTRING::from("EnableTestAutomation");
    let mut value: u32 = 0;
    let mut len = std::mem::size_of::<u32>() as u32;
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

fn take_pwstr(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = unsafe { p.to_string() }.unwrap_or_default();
    unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
    s
}

fn origin_of(url: &str) -> String {
    // scheme://host[:port], no trailing slash
    let after = url.find("://").map(|i| i + 3).unwrap_or(0);
    match url[after..].find('/') {
        Some(j) => url[..after + j].to_string(),
        None => url.trim_end_matches('/').to_string(),
    }
}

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

/// Opens the window and runs its message loop until it's closed. Must run on
/// a thread that can be a COM single-threaded apartment; `rt` runs the
/// attestation calls.
pub fn run(opts: ViewerOptions, rt: tokio::runtime::Handle) -> std::result::Result<(), String> {
    if !valid_content_id(&opts.content_id) {
        return Err("content id must be a UUID".into());
    }
    let automation = test_automation_enabled();
    if (opts.debug_port.is_some() || opts.no_protect) && !automation {
        return Err("--debug-port and --no-protect need a debug build and HKCU\\Software\\PQ-DRM\\EnableTestAutomation = 1".into());
    }
    // No outside overrides of the WebView2 runtime, profile or arguments.
    for (k, _) in std::env::vars() {
        if k.to_ascii_uppercase().starts_with("WEBVIEW2_") {
            std::env::remove_var(k);
        }
    }
    if let Some(port) = opts.debug_port {
        std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", format!("--remote-debugging-port={port}"));
    }

    let server = opts.server.trim_end_matches('/').to_string();
    let origin = origin_of(&server);
    let url = format!("{server}/viewer/{}", opts.content_id);
    let allowed_prefix = format!("{server}/viewer/");

    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }.map_err(|e| format!("COM: {e}"))?;

    // ---- the window, excluded from capture before it's ever shown
    let hwnd = unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| e.to_string())?;
        let class = windows::core::w!("PqDrmProtectedViewer");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: HINSTANCE(instance.0),
            lpszClassName: class,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            ..Default::default()
        };
        RegisterClassW(&wc);
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class,
            &HSTRING::from("PQ-DRM protected viewer"),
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
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOW);
    }

    // ---- WebView2: InPrivate, in a per-user folder (the install folder isn't
    // writable), one per viewer process: two WebView2 instances can't share a
    // folder unless their options match. Removed when the window closes.
    let data_path = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("PQ-DRM")
        .join("viewer")
        .join(std::process::id().to_string());
    let _ = std::fs::create_dir_all(&data_path);
    let data_dir = HSTRING::from(data_path.as_os_str());

    let environment: ICoreWebView2Environment = {
        let (tx, rx) = mpsc::channel();
        CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
            Box::new(move |handler| unsafe {
                CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &data_dir, None, &handler)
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
        let env10: ICoreWebView2Environment10 = environment.cast().map_err(|e| e.to_string())?;
        let copts = unsafe { env10.CreateCoreWebView2ControllerOptions() }.map_err(|e| e.to_string())?;
        unsafe { copts.SetIsInPrivateModeEnabled(true) }.map_err(|e| e.to_string())?;
        let (tx, rx) = mpsc::channel();
        CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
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

    let webview = unsafe {
        let mut rect = RECT::default();
        let _ = GetClientRect(hwnd, &mut rect);
        controller.SetBounds(rect).map_err(|e| e.to_string())?;
        controller.SetIsVisible(true).map_err(|e| e.to_string())?;
        controller.CoreWebView2().map_err(|e| e.to_string())?
    };
    CONTROLLER.with(|c| *c.borrow_mut() = Some(controller.clone()));

    unsafe {
        let s = webview.Settings().map_err(|e| e.to_string())?;
        s.SetAreDevToolsEnabled(automation).map_err(|e| e.to_string())?;
        s.SetAreDefaultContextMenusEnabled(false).map_err(|e| e.to_string())?;
        s.SetIsStatusBarEnabled(false).map_err(|e| e.to_string())?;
        s.SetIsZoomControlEnabled(true).map_err(|e| e.to_string())?;
        let s3: ICoreWebView2Settings3 = s.cast().map_err(|e| e.to_string())?;
        s3.SetAreBrowserAcceleratorKeysEnabled(false).map_err(|e| e.to_string())?;
    }

    let mut token = 0i64;
    unsafe {
        // Only this item's viewer page.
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
        wv5.add_ClientCertificateRequested(
            &ClientCertificateRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let certs = args.MutuallyTrustedCertificates()?;
                let mut n = 0u32;
                certs.Count(&mut n)?;
                let mut chosen = None;
                for i in 0..n {
                    let cert = certs.GetValueAtIndex(i)?;
                    let mut subject = PWSTR::null();
                    cert.Subject(&mut subject)?;
                    let subject = take_pwstr(subject).to_ascii_lowercase();
                    // WebView2 gives the subject's common name ("alice@pq-drm.test");
                    // accept a full DN too.
                    let matches = match &want {
                        Some(w) => subject == *w || subject.split(',').any(|p| p.trim() == format!("cn={w}")),
                        None => n == 1,
                    };
                    if matches {
                        chosen = Some(cert);
                        break;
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
    let ui_thread = unsafe { GetCurrentThreadId() };
    let (reply_tx, reply_rx) = mpsc::channel::<String>();
    let att = (opts.server.clone(), opts.ca_bundle.clone(), opts.device_id.clone(), opts.device_key.clone());
    unsafe {
        let capture_state = capture_state.clone();
        webview
            .add_WebMessageReceived(
                &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut src = PWSTR::null();
                    args.Source(&mut src)?;
                    if origin_of(&take_pwstr(src)) != origin {
                        return Ok(()); // not our page
                    }
                    let mut raw = PWSTR::null();
                    args.WebMessageAsJson(&mut raw)?;
                    let msg: Value = serde_json::from_str(&take_pwstr(raw)).unwrap_or(Value::Null);
                    let id = msg.get("id").cloned().unwrap_or(Value::Null);
                    match msg.get("type").and_then(Value::as_str) {
                        Some("host-info") => {
                            let r = json!({"id": id, "ok": true, "host": "drm-agent", "capture": capture_state});
                            reply_tx.send(r.to_string()).ok();
                            PostThreadMessageW(ui_thread, WM_APP, WPARAM(0), LPARAM(0)).ok();
                        }
                        Some("attest") => {
                            let tx = reply_tx.clone();
                            let (server, ca, dev, key) = att.clone();
                            rt.spawn(async move {
                                let r = match crate::attest::attest(&server, &ca, &dev, &key).await {
                                    Ok(res) => json!({"id": id, "ok": true,
                                        "attestationToken": res.attestation_token,
                                        "attestationExpiresAt": res.attestation_expires_at}),
                                    Err(e) => json!({"id": id, "ok": false, "error": e}),
                                };
                                tx.send(r.to_string()).ok();
                                PostThreadMessageW(ui_thread, WM_APP, WPARAM(0), LPARAM(0)).ok();
                            });
                        }
                        _ => {
                            let r = json!({"id": id, "ok": false, "error": "unknown request"});
                            reply_tx.send(r.to_string()).ok();
                            PostThreadMessageW(ui_thread, WM_APP, WPARAM(0), LPARAM(0)).ok();
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )
            .map_err(|e| e.to_string())?;
        webview.Navigate(&HSTRING::from(url.as_str())).map_err(|e| e.to_string())?;
    }

    // ---- message loop
    let mut msg = MSG::default();
    loop {
        let got: BOOL = unsafe { GetMessageW(&mut msg, None, 0, 0) };
        if got.0 <= 0 {
            break;
        }
        if msg.hwnd.is_invalid() && msg.message == WM_APP {
            while let Ok(reply) = reply_rx.try_recv() {
                unsafe {
                    let _ = webview.PostWebMessageAsJson(&HSTRING::from(reply.as_str()));
                }
            }
            continue;
        }
        unsafe {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    CONTROLLER.with(|c| {
        if let Some(c) = c.borrow_mut().take() {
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
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_ids_and_users_are_checked_before_use() {
        assert!(valid_content_id("7c405506-a7d0-4b58-9a2a-f454813bea46"));
        assert!(!valid_content_id("7c405506-a7d0-4b58-9a2a-f454813bea4"));
        assert!(!valid_content_id("../../admin-a7d0-4b58-9a2a-f454813bea46"));
        assert!(!valid_content_id("7c405506 a7d0-4b58-9a2a-f454813bea46"));
        assert!(valid_user("alice@pq-drm.test"));
        assert!(!valid_user("alice@pq-drm.test --debug-port 9"));
        assert!(!valid_user(""));
    }

    #[test]
    fn origin_is_scheme_host_port() {
        assert_eq!(origin_of("https://localhost:8443/viewer/x?y"), "https://localhost:8443");
        assert_eq!(origin_of("https://localhost:8443"), "https://localhost:8443");
        assert_eq!(origin_of("https://localhost:8443.evil.test/viewer"), "https://localhost:8443.evil.test");
    }
}
