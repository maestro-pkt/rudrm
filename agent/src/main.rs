mod attest;
#[cfg(windows)]
mod authenticode;
mod capture;
mod clip;
mod config;
mod device_api;
mod device_key;
mod lease_crypto;
#[cfg(windows)]
mod device_service;
#[cfg(windows)]
mod enroll;
#[cfg(windows)]
mod harden;
mod native_msg;
mod signer;
#[cfg(windows)]
mod service_signer;
#[cfg(windows)]
mod pipe;
#[cfg(windows)]
mod tpm;
#[cfg(windows)]
mod tray;
#[cfg(windows)]
mod user_cert;
#[cfg(windows)]
mod user_setting;
#[cfg(windows)]
mod viewer;

use clap::{Parser, Subcommand};
use serde_json::{json, Value};
use std::io;
use std::path::PathBuf;

/// rudrm-agent - the Tier E "user helper" half only (plan.md §5/§6). There
/// is no Windows-service wrapper here; see README.md for exactly what's
/// implemented vs. still just plan.md.
#[derive(Parser)]
#[command(name = "rudrm-agent")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run the attestation handshake once against the server and print the result.
    /// Without --device-id/--device-key, the settings (and the device
    /// service) say which key, like the other subcommands.
    Attest {
        #[arg(long)]
        device_id: Option<String>,
        #[arg(long)]
        device_key: Option<PathBuf>,
        #[arg(long)]
        server: Option<String>,
        #[arg(long)]
        ca_bundle: Option<PathBuf>,
    },
    /// Run as the native messaging host the browser extension launches.
    /// Reads/writes Chrome's stdio framing on stdin/stdout. Chrome and Edge
    /// invoke the exe as `rudrm-agent.exe chrome-extension://<id>/
    /// [--parent-window=<hwnd>]` - no subcommand, no custom flags -
    /// which `chrome_launch_args` turns into this subcommand. Settings come
    /// from policy/registry/config file (config.rs); the --device-id/etc.
    /// flags exist only for manual testing from a shell.
    NativeHost {
        #[arg(long)]
        device_id: Option<String>,
        #[arg(long)]
        device_key: Option<PathBuf>,
        #[arg(long)]
        server: Option<String>,
        #[arg(long)]
        ca_bundle: Option<PathBuf>,
        #[arg(long)]
        config: Option<PathBuf>,
        /// Swallows the extension-origin argument Chrome appends; unused.
        #[arg(value_name = "EXTENSION_ORIGIN")]
        _origin: Option<String>,
    },
    /// Make this machine's device key in its TPM (elevated), or record the
    /// id the server gave it. See docs/user-management.md.
    #[cfg(windows)]
    Enroll {
        /// Folder to write enroll.json (the public keys) into.
        #[arg(long, required_unless_present = "set_device_id", conflicts_with = "set_device_id")]
        out: Option<PathBuf>,
        #[arg(long)]
        set_device_id: Option<String>,
    },
    /// The device signing service (`\\.\pipe\rudrm-device`): holds the
    /// device key for the viewer and the pipe server.
    #[cfg(windows)]
    DeviceService {
        /// Run in the foreground instead of under the service manager. The
        /// helpers only accept it when it's run elevated.
        #[arg(long)]
        console: bool,
        /// Settings file, with --console only.
        #[arg(long)]
        config: Option<PathBuf>,
    },
    /// Serve the Office add-in's named pipe (`\\.\pipe\rudrm-agent.<USERNAME>`)
    /// until killed. Settings come from the config file, like native-host.
    #[cfg(windows)]
    PipeServer {
        #[arg(long)]
        config: Option<PathBuf>,
        /// Accept pipe clients other than WINWORD.EXE / POWERPNT.EXE.
        /// For manual testing with `pipe-call` only.
        #[arg(long)]
        allow_any_client: bool,
        /// Whose RUDRM certificate (email) to use from the Windows
        /// certificate store, pinned for this run. Default: the
        /// `RUDRM_AGENT_USER` environment variable, else the registered user
        /// (`rudrm-agent user set`, or the tray menu), else the only one.
        #[arg(long)]
        user: Option<String>,
        /// Show a notification-area icon: whose certificate the agent uses,
        /// a menu to switch (the registered user), and Quit.
        #[arg(long)]
        tray: bool,
        /// Detach from the console (the MSI's sign-in Run entry uses this,
        /// so no console window stays open). Errors then go nowhere visible.
        #[arg(long)]
        hide_console: bool,
    },
    /// Open the Tier E protected viewer for one item: rudrm-agent's own window,
    /// excluded from screen capture, hosting the viewer page in WebView2
    /// (threat model T-20). The extension starts this through `open-viewer`.
    #[cfg(windows)]
    Viewer {
        /// The content item's id (a UUID).
        #[arg(long)]
        content: String,
        /// Pick the client certificate for this email from the user's store.
        #[arg(long)]
        user: Option<String>,
        #[arg(long)]
        config: Option<PathBuf>,
        /// Show a startup failure in a message box: for a launch with no
        /// console, which is how the extension's `open-viewer` starts it.
        #[arg(long)]
        show_errors: bool,
        /// Test automation only (debug build + EnableTestAutomation).
        #[arg(long)]
        debug_port: Option<u16>,
        /// Test automation only: skip capture exclusion, as a control.
        #[arg(long)]
        no_protect: bool,
    },
    /// The registered user: whose RUDRM certificate (from the Windows
    /// store) the pipe server acts with. A running pipe-server follows a
    /// change within a couple of seconds, without restarting.
    #[cfg(windows)]
    User {
        #[command(subcommand)]
        action: UserAction,
    },
    /// Send one JSON request line to a running pipe-server and print the
    /// response line - what the add-in does, for testing without Word.
    #[cfg(windows)]
    PipeCall {
        /// e.g. '{"op":"pending","targetApp":"word"}'
        json: String,
    },
}

#[cfg(windows)]
#[derive(clap::Subcommand)]
enum UserAction {
    /// The usable RUDRM certificates in your Windows store; `*` marks the one
    /// the agent would use now.
    List,
    /// The registered user, if any.
    Show,
    /// Register this person (an email from `list`).
    Set { email: String },
    /// Forget the registered user (the agent then uses the only certificate,
    /// or asks).
    Clear,
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse_from(chrome_launch_args(std::env::args_os().collect()));
    match cli.command {
        Command::Attest { device_id, device_key, server, ca_bundle } => {
            let server = server.or_else(|| {
                (device_key.is_some() && ca_bundle.is_some()).then(|| "https://localhost:8443".to_string())
            });
            let attested = async {
                let s = resolve_settings(device_id, device_key, server, ca_bundle, None)?;
                attest::attest(&s.server, &s.ca_bundle, signer::signer_from_config(&s)?).await
            };
            match attested.await {
                Ok(res) => {
                    println!("{}", serde_json::to_string_pretty(&res).unwrap());
                }
                Err(e) => {
                    eprintln!("attestation failed: {e}");
                    std::process::exit(1);
                }
            }
        }
        #[cfg(windows)]
        Command::Enroll { out, set_device_id } => {
            let dir = device_service::data_dir();
            let result = match (out, set_device_id) {
                (_, Some(id)) => enroll::set_device_id(&dir, &id)
                    .map(|()| println!("recorded. Restart the service: Restart-Service {}", device_service::SERVICE_NAME)),
                (Some(out), None) => enroll::enroll(&dir, &out).map(|()| println!("wrote {}", out.join("enroll.json").display())),
                (None, None) => Err("--out or --set-device-id is required".into()),
            };
            if let Err(e) = result {
                eprintln!("rudrm-agent enroll: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        Command::DeviceService { console, config } => {
            let result = async {
                if !console {
                    return device_service::run_as_service();
                }
                let cfg = match config {
                    Some(path) => Some(config::resolve(Some(path))?),
                    None => config::resolve(None).ok(),
                };
                let signer = device_service::load_signer(cfg, &device_service::data_dir());
                eprintln!("rudrm-agent: device service on {}", device_service::DEVICE_PIPE);
                device_service::serve(device_service::DEVICE_PIPE, signer, false).await
            }
            .await;
            if let Err(e) = result {
                eprintln!("rudrm-agent device-service: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        Command::PipeServer { config, allow_any_client, user, tray, hide_console } => {
            if hide_console {
                // SAFETY: no console handles are held across this call.
                let _ = unsafe { windows::Win32::System::Console::FreeConsole() };
            }
            let result = async {
                let s = resolve_settings(None, None, None, None, config)?;
                // Not required yet: started at sign-in, maybe before the
                // service is up or the machine is enrolled.
                let signer = signer::deferred_signer_from_config(&s)?;
                let pinned = user.or_else(|| std::env::var("RUDRM_AGENT_USER").ok().filter(|u| !u.trim().is_empty()));
                let settings = pipe::Settings { server: s.server, ca_bundle: s.ca_bundle, signer, pinned };
                pipe::serve(settings, allow_any_client, tray).await
            }
            .await;
            if let Err(e) = result {
                eprintln!("rudrm-agent: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        Command::Viewer { content, user, config, show_errors, debug_port, no_protect } => {
            let settings = resolve_settings(None, None, None, None, config)
                .and_then(|s| Ok((signer::signer_from_config(&s)?, s)));
            let result = match settings {
                Ok((signer, s)) => {
                    let opts = viewer::ViewerOptions {
                        server: s.server, content_id: content, user, signer, ca_bundle: s.ca_bundle, debug_port, no_protect,
                    };
                    let rt = tokio::runtime::Handle::current();
                    // Its own thread: the window's message loop and WebView2
                    // need a COM single-threaded apartment.
                    tokio::task::spawn_blocking(move || viewer::run(opts, rt))
                        .await
                        .unwrap_or_else(|e| Err(e.to_string()))
                }
                Err(e) => Err(e),
            };
            if let Err(e) = result {
                eprintln!("rudrm-agent viewer: {e}");
                if show_errors {
                    error_box(&format!("The protected viewer couldn't open.\n\n{e}"));
                }
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        Command::User { action } => {
            let result = match action {
                UserAction::List => user_cert::list().map(|usable| {
                    let chosen = user_cert::resolve_choice(None, user_setting::read().as_deref(), &usable).ok();
                    for e in &usable {
                        println!("{} {e}", if chosen.as_deref() == Some(e.as_str()) { "*" } else { " " });
                    }
                    if usable.is_empty() {
                        println!("no RUDRM user certificate in CurrentUser\\My");
                    }
                }),
                UserAction::Show => {
                    println!("{}", user_setting::read().unwrap_or_else(|| "(none registered)".into()));
                    Ok(())
                }
                UserAction::Set { email } => user_cert::list().and_then(|usable| {
                    let found = usable.iter().find(|u| u.eq_ignore_ascii_case(&email)).cloned().ok_or_else(|| {
                        format!("no usable RUDRM certificate for {email} in your Windows store (found: {})", usable.join(", "))
                    })?;
                    user_setting::write(Some(&found))?;
                    println!("registered {found}");
                    Ok(())
                }),
                UserAction::Clear => user_setting::write(None).map(|()| println!("cleared")),
            };
            if let Err(e) = result {
                eprintln!("rudrm-agent: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        Command::PipeCall { json } => {
            if let Err(e) = pipe_call(&json).await {
                eprintln!("rudrm-agent: {e}");
                std::process::exit(1);
            }
        }
        Command::NativeHost { device_id, device_key, server, ca_bundle, config, .. } => {
            match resolve_settings(device_id, device_key, server, ca_bundle, config) {
                Ok(settings) => run_native_host(&settings).await,
                Err(e) => {
                    eprintln!("rudrm-agent: {e}");
                    std::process::exit(1);
                }
            }
        }
    }
}

/// Command-line values first, then the settings (config.rs). The config isn't
/// read at all when everything was given.
fn resolve_settings(
    device_id: Option<String>,
    device_key: Option<PathBuf>,
    server: Option<String>,
    ca_bundle: Option<PathBuf>,
    config_path: Option<PathBuf>,
) -> Result<config::AgentConfig, String> {
    if let (Some(d), Some(k), Some(s), Some(c)) =
        (device_id.clone(), device_key.clone(), server.clone(), ca_bundle.clone())
    {
        return Ok(config::AgentConfig { device_id: Some(d), device_key: Some(k), server: s, ca_bundle: c, user_supplied: true });
    }
    let overridden = server.is_some() || ca_bundle.is_some();
    let cfg = config::resolve(config_path)?;
    Ok(config::AgentConfig {
        user_supplied: cfg.user_supplied || overridden,
        device_id: device_id.or(cfg.device_id),
        device_key: device_key.or(cfg.device_key),
        server: server.unwrap_or(cfg.server),
        ca_bundle: ca_bundle.unwrap_or(cfg.ca_bundle),
    })
}

async fn run_native_host(settings: &config::AgentConfig) {
    loop {
        let msg = match native_msg::read_message(io::stdin()) {
            Ok(Some(m)) => m,
            Ok(None) => break, // Chrome closed the pipe
            Err(e) => {
                let _ = native_msg::write_message(
                    io::stdout(),
                    &json!({"type": "error", "error": e.to_string()}),
                );
                break;
            }
        };

        let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
        let response = handle_message(&msg, settings).await;
        let mut response = response;
        if let Value::Object(ref mut map) = response {
            map.insert("requestId".to_string(), request_id);
        }
        if native_msg::write_message(io::stdout(), &response).is_err() {
            break;
        }
    }
}

async fn handle_message(msg: &Value, settings: &config::AgentConfig) -> Value {
    let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match msg_type {
        #[cfg(windows)]
        "open-viewer" => open_viewer(msg),
        // The signer is built here, so `open-viewer` works without one.
        "attest" => match async {
            attest::attest(&settings.server, &settings.ca_bundle, signer::signer_from_config(settings)?).await
        }
        .await
        {
            Ok(res) => json!({
                "type": "attest-result",
                "ok": true,
                "deviceId": res.device_id,
                "verifiedAt": res.verified_at,
                "attestationToken": res.attestation_token,
                "attestationExpiresAt": res.attestation_expires_at,
            }),
            Err(e) => json!({"type": "attest-result", "ok": false, "error": e}),
        },
        #[cfg(windows)]
        "protect-window" => handle_protect_window(msg, true),
        #[cfg(windows)]
        "unprotect-window" => handle_protect_window(msg, false),
        other => json!({"type": "error", "error": format!("unknown message type: {other}")}),
    }
}

/// The command line `open-viewer` starts the viewer with.
#[cfg(windows)]
fn viewer_args(content: &str, user: Option<&str>) -> Vec<String> {
    let mut args = vec!["viewer".to_string(), "--content".into(), content.into(), "--show-errors".into()];
    if let Some(u) = user {
        args.extend(["--user".to_string(), u.to_string()]);
    }
    args
}

#[cfg(windows)]
fn error_box(message: &str) {
    use windows::core::{w, HSTRING};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK, MB_SETFOREGROUND};
    // SAFETY: both strings outlive the call, which needs no owner window.
    unsafe {
        MessageBoxW(None, &HSTRING::from(message), w!("RUDRM"), MB_OK | MB_ICONERROR | MB_SETFOREGROUND);
    }
}

/// Start `rudrm-agent viewer` for an item, detached from the browser that
/// launched this native host (T-20). Only a UUID and an email-shaped user
/// name reach the command line.
#[cfg(windows)]
fn open_viewer(msg: &Value) -> Value {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    let content = msg.get("contentId").and_then(Value::as_str).unwrap_or("");
    if !viewer::valid_content_id(content) {
        return json!({"type": "open-viewer-result", "ok": false, "error": "contentId must be a UUID"});
    }
    let user = msg.get("user").and_then(Value::as_str);
    if let Some(u) = user {
        if !viewer::valid_user(u) {
            return json!({"type": "open-viewer-result", "ok": false, "error": "bad user"});
        }
    }
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => return json!({"type": "open-viewer-result", "ok": false, "error": e.to_string()}),
    };
    let spawn = |flags: u32| {
        let mut cmd = Command::new(&exe);
        cmd.args(viewer_args(content, user));
        // Never inherit the native-messaging stdio pipes.
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(flags).spawn()
    };
    // Out of the browser's job object if it allows that, so closing the
    // browser doesn't take the viewer with it.
    match spawn(DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB).or_else(|_| spawn(DETACHED_PROCESS)) {
        Ok(child) => json!({"type": "open-viewer-result", "ok": true, "pid": child.id()}),
        Err(e) => json!({"type": "open-viewer-result", "ok": false, "error": e.to_string()}),
    }
}

#[cfg(windows)]
fn handle_protect_window(msg: &Value, protect: bool) -> Value {
    let Some(bounds) = msg.get("bounds") else {
        return json!({"type": "protect-window-result", "ok": false, "error": "missing bounds"});
    };
    let get = |k: &str| bounds.get(k).and_then(|v| v.as_i64()).map(|v| v as i32);
    let (Some(x), Some(y), Some(width), Some(height)) =
        (get("x"), get("y"), get("width"), get("height"))
    else {
        return json!({"type": "protect-window-result", "ok": false, "error": "bounds must have x,y,width,height"});
    };

    let b = capture::Bounds { x, y, width, height };
    match capture::find_window_by_bounds(&b, 4) {
        Some(hwnd) => {
            let result = if protect { capture::protect(hwnd) } else { capture::unprotect(hwnd) };
            match result {
                Ok(()) => json!({"type": "protect-window-result", "ok": true}),
                Err(e) => json!({"type": "protect-window-result", "ok": false, "error": e.to_string()}),
            }
        }
        None => json!({"type": "protect-window-result", "ok": false, "error": "no window matched those bounds"}),
    }
}

#[cfg(windows)]
async fn pipe_call(json: &str) -> Result<(), String> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let name = pipe::pipe_name();
    let client = tokio::net::windows::named_pipe::ClientOptions::new()
        .open(&name)
        .map_err(|e| format!("opening {name}: {e} (is `rudrm-agent pipe-server` running?)"))?;
    let (r, mut w) = tokio::io::split(client);
    w.write_all(format!("{}
", json.trim()).as_bytes()).await.map_err(|e| e.to_string())?;
    let line = BufReader::new(r)
        .lines()
        .next_line()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("pipe closed without a response")?;
    let pretty = serde_json::from_str::<Value>(&line)
        .map(|v| serde_json::to_string_pretty(&v).unwrap())
        .unwrap_or(line);
    println!("{pretty}");
    Ok(())
}

/// Chrome/Edge launch a native messaging host as `<exe> chrome-extension://<id>/`
/// (Windows adds `--parent-window=<hwnd>`), with no way to name a subcommand.
/// Found in milestone 9: the old code expected `native-host <origin>` and
/// would have refused every real browser launch. Rewrite that form into
/// `native-host <origin>`; anything else passes through unchanged.
fn chrome_launch_args(args: Vec<std::ffi::OsString>) -> Vec<std::ffi::OsString> {
    let origin = args.get(1).and_then(|a| a.to_str()).filter(|a| a.starts_with("chrome-extension://"));
    match origin {
        Some(origin) => vec![args[0].clone(), "native-host".into(), origin.into()],
        None => args,
    }
}

#[cfg(test)]
mod launch_tests {
    use super::*;

    #[test]
    fn chrome_style_launch_becomes_native_host() {
        let os = |v: &[&str]| v.iter().map(std::ffi::OsString::from).collect::<Vec<_>>();
        let cli = Cli::parse_from(chrome_launch_args(os(&["rudrm-agent.exe", "chrome-extension://abc/", "--parent-window=123"])));
        assert!(matches!(cli.command, Command::NativeHost { .. }));
        let cli = Cli::parse_from(chrome_launch_args(os(&["rudrm-agent.exe", "chrome-extension://abc/"])));
        assert!(matches!(cli.command, Command::NativeHost { .. }));
        // ordinary CLI use is untouched
        let cli = Cli::parse_from(chrome_launch_args(os(&["rudrm-agent.exe", "pipe-server"])));
        assert!(matches!(cli.command, Command::PipeServer { .. }));
    }
}

#[cfg(all(test, windows))]
mod viewer_args_tests {
    use super::*;

    /// Launched by the extension there is no console: a viewer that can't
    /// start has to say so on screen.
    #[test]
    fn a_viewer_opened_from_the_browser_shows_its_errors() {
        let args = viewer_args("7c405506-a7d0-4b58-9a2a-f454813bea46", Some("alice@rudrm.test"));
        let cli = Cli::try_parse_from(std::iter::once("rudrm-agent".to_string()).chain(args)).unwrap();
        assert!(matches!(cli.command, Command::Viewer { show_errors: true, .. }));
    }
}
