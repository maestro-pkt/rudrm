//! `rudrm-agent`: the Windows agent behind Tier E viewing and Office clips.
//!
//! One binary, several modes, and each mode is its own process (see the
//! primer below for who talks to whom):
//! - `viewer`: the protected window that hosts Tier E content (T-20),
//! - `pipe-server`: the per-user named pipe the Word/PowerPoint add-ins use,
//! - `open-link`: opens the viewer for a `rudrm://` link (Windows runs it),
//! - `device-service`: the SYSTEM service that alone holds the device key,
//! - `native-host`: the browser extension's native-messaging host,
//! - `attest` / `user` / `pipe-call`: one-shot commands (attestation,
//!   registered-user choice, testing the pipe).
//!
//! Trust boundaries, in one place: the SYSTEM service holds the TPM-sealed
//! device key and signs only for the installed exe as `viewer`/`pipe-server`;
//! the pipe server accepts only genuine Microsoft-signed Word/PowerPoint/Outlook;
//! `SetWindowDisplayAffinity` only works on the calling process's own windows,
//! which is why capture exclusion lives in the agent's own viewer window and
//! in the add-ins, never in a service reaching into a user session.
// =============================================================================
// READING THIS CODE IF YOU KNOW C++ / PYTHON / JAVASCRIPT BUT NOT RUST
// =============================================================================
// The comments in this crate assume you have read this once.
//
// Values, references, ownership
//   let x = ..;        a const variable. `let mut x` makes it assignable.
//   &T / &mut T        a reference (never null). Many `&` OR one `&mut` at a
//                      time; the compiler enforces it.
//   moving             passing a value (not `&value`) MOVES it, like an implicit
//                      std::move, and the compiler refuses any later use.
//   x.clone()          an explicit copy.
//   Drop               a destructor. Cleanup is RAII, as in C++. No GC.
//
// Types you will see everywhere
//   String / &str      std::string / std::string_view (both UTF-8).
//   Vec<u8> / &[u8]    std::vector<uint8_t> / std::span (pointer + length).
//   [u8; 32]           uint8_t[32], but it knows its length.
//   u8 i32 u64 usize   fixed-width integers; usize is size_t.
//   ()                 "void", as a real value.
//   Option<T>          std::optional<T>: `Some(v)` or `None`. There is no null.
//   Result<T, E>       `Ok(value)` or `Err(error)`: errors are return values,
//                      there are no exceptions.
//
// Control flow
//   expr?              if it is Err (or None), return it from this function
//                      now; otherwise unwrap the value. It is how errors
//                      propagate, where Python/JS would let an exception fly.
//   .unwrap() .expect  "crash if Err/None" (a panic). Mostly in tests.
//   match v { .. }     a switch that can also take values apart, and must cover
//                      every case. `_` is `default`.
//   if let / let-else  `if let Some(x) = y {..}` runs only if y has a value;
//                      `let Some(x) = y else { return };` is the early exit.
//   last expression    a block's final expression WITHOUT `;` is its value, so
//                      there is often no `return`. `if` and `match` have values.
//
// Functions and objects
//   struct + impl      data, and its methods. `&self` is `this`. `Self` is the
//                      type's own name. `::new` is only a naming convention.
//   trait              an interface (abstract base class). `impl Trait for Type`
//                      implements it; `dyn Trait` means virtual dispatch.
//   enum               a tagged union (std::variant); each case may hold data.
//   |a, b| expr        a lambda. `move |..|` captures by value.
//   .iter().map(..)    like JS array methods, but lazy until `.collect()`.
//   name!(..)          a macro (println!, format!, json!), not a function.
//   #[..]              an attribute. `#[derive(..)]` generates code (copying,
//                      printing, JSON conversion). `#[cfg(windows)]` is #ifdef.
//   <'a>               a lifetime: tells the compiler which input a returned
//                      reference points into. No effect at run time.
//   unsafe { .. }      the compiler can't check this; the author vouches for it.
//                      Every raw Windows API call needs it.
//
// Sharing and concurrency
//   Arc<T>             std::shared_ptr<T> (atomically reference counted).
//   Mutex<T>, RwLock   the lock OWNS the data: you only reach it by locking, and
//                      the guard unlocks when it goes out of scope.
//   async / .await     as in JS, except nothing runs until awaited or spawned.
//   tokio              the event loop (think libuv), on several threads.
//                      tokio::spawn = start a task and don't wait;
//                      spawn_blocking = run blocking code on a worker thread;
//                      tokio::select! = Promise.race.
//
// Windows API (the `windows` crate)
//   PCWSTR / PWSTR     LPCWSTR / LPWSTR.   HSTRING: an owned wide string.
//   w!("x")            L"x".               r"a\b": raw string, as in Python.
//   Calls that return HRESULT/BOOL in C return a Result here.
//
// =============================================================================
// WHAT IS IN EACH FILE
// =============================================================================
//   main.rs            command line; dispatches to one of the modes below
//   -- the modes (each is its own process) --
//   viewer.rs          protected viewer window (WebView2, no screen capture)
//   pipe.rs            named-pipe server the Office add-ins talk to
//   device_service.rs  SYSTEM service that holds the device's private key
//   enroll.rs          making and loading that key on a machine
//   enroll_client.rs   the service asks the server to enroll this machine
//   native_msg.rs      wire format for talking to the browser extension
//   tray.rs            tray icon of the pipe server
//   link.rs            checks a rudrm:// link before the viewer opens it
//   -- talking to the server --
//   attest.rs          "prove this is an enrolled device"
//   device_api.rs      HTTPS calls signed by the device
//   clip.rs            Office clips: list, redeem, decrypt
//   lease_crypto.rs    ML-KEM + HKDF + AES-GCM for leased content keys
//   -- keys, identity, settings --
//   signer.rs          "something that can sign as this device" interface
//   device_key.rs      the ML-DSA key itself (post-quantum signature)
//   tpm.rs             keys inside the TPM chip
//   attestation.rs     proof that those keys are in a genuine TPM, and of how the PC booted
//   machine_cert.rs    the company's certificate for this PC, shown when enrolling
//   service_signer.rs  signs by asking device_service.rs over its pipe
//   user_cert.rs       the person's certificate in the Windows store
//   user_setting.rs    which person was chosen (registry)
//   config.rs          where the settings come from
//   -- protecting ourselves --
//   harden.rs          stops other programs reading this process's memory
//   authenticode.rs    "is this really Microsoft's Word?" (or PowerPoint, or Outlook)
//   capture.rs         excluding a window from screen capture
//
// `mod name;` pulls in name.rs as a module (roughly #include + a namespace).
// `#[cfg(windows)]` on a `mod` compiles that file on Windows only.
mod attest;
#[cfg(windows)]
mod attestation;
#[cfg(windows)]
mod authenticode;
mod capture;
mod clip;
mod config;
mod device_api;
mod device_key;
mod lease_crypto;
mod link;
mod machine_cert;
#[cfg(windows)]
mod device_service;
#[cfg(windows)]
mod enroll_client;
mod enroll;
#[cfg(windows)]
mod harden;
mod native_msg;
mod server_cert;
mod signer;
/// "Send to RUDRM": a document from Word, made a held item.
#[cfg(windows)]
mod submit;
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

// `use` is C++ `using` / Python `from x import y`. `::` separates namespaces.
// clap is the command-line parser (like Python's argparse, but the parser is
// generated from the struct and enum below). serde_json is the JSON library.
use clap::{Parser, Subcommand};
use serde_json::{json, Value};
use std::io;
use std::path::PathBuf;

/// rudrm-agent: the Windows side of RUDRM (plan.md §5/§6). See README.md for
/// exactly what's implemented vs. still just plan.md.
// `#[derive(Parser)]` writes the parsing code for this struct at compile time.
// NOTE: in this file, `///` comments on the clap types are also the text that
// `--help` prints; plain `//` comments are not.
#[derive(Parser)]
#[command(name = "rudrm-agent")]
// Used by main(), which parses the command line into this.
struct Cli {
    #[command(subcommand)]
    command: Command,
}

// One enum case per subcommand (`attest` -> Attest, `pipe-server` ->
// PipeServer). The fields of a case are that subcommand's --options; an
// `Option<..>` field is an optional one, a `bool` is a switch.
#[derive(Subcommand)]
enum Command {
    /// Run the attestation handshake once against the server and print the result.
    /// Without --device-id/--device-key, the settings (and the device
    /// service) say which key, like the other subcommands.
    // Fields without a `///` have no help text. `#[arg(long)]` makes one a `--device-id` style
    // option; without it a field is a positional argument.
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
    /// Open an item in the protected viewer from a `rudrm://open?content=<uuid>`
    /// link (the handler Windows runs; link.rs). Opens as the registered user.
    #[cfg(windows)]
    OpenLink {
        link: String,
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

// The nested subcommands of `rudrm-agent user ...`.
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

// `#[tokio::main]` creates the event loop and runs `async fn main` on it (what
// Node does for you implicitly).
/// The program's entry point: runs the subcommand and exits with code 1 if it fails.
///
/// Called by: Windows, for every way the agent is started: the service manager, the sign-in Run
/// entry, the browser, a `rudrm://` link, or a person in a terminal.
#[tokio::main]
async fn main() {
    // Parse argv, after rewriting the browser's special launch form (bottom of file).
    let cli = Cli::parse_from(chrome_launch_args(std::env::args_os().collect()));
    // One arm per subcommand. `Command::Attest { a, b }` takes that case's fields
    // out into local variables.
    match cli.command {
        Command::Attest { device_id, device_key, server, ca_bundle } => {
            // `or_else`: keep `server` if set, else compute a fallback (JS `??`).
            // `cond.then(|| v)` is `cond ? Some(v) : None`.
            let server = server.or_else(|| {
                (device_key.is_some() && ca_bundle.is_some()).then(|| "https://localhost:8443".to_string())
            });
            // An `async` block is an inline promise. It exists so that both `?`s inside can
            // fail into one Result, which the `match` below handles. Nothing runs until
            // `.await`.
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
        // Run the signing service: normally under the Windows service manager, or with
        // --console in a terminal for debugging.
        Command::DeviceService { console, config } => {
            let result = async {
                if !console {
                    return device_service::run_as_service();
                }
                // service_body() does this for the real service; --console bypasses it, and
                // device_service::serve() itself must stay free of irreversible process-wide
                // state because tests call it directly (harden.rs).
                harden::restrict_module_loading()?;
                let cfg = match config {
                    Some(path) => Some(config::resolve(Some(path))?),
                    // `.ok()` turns a Result into an Option, discarding the error: an enrolled
                    // machine needs no settings here.
                    None => config::resolve(None).ok(),
                };
                let signer = device_service::load_signer(cfg, &device_service::data_dir());
                eprintln!("rudrm-agent: device service on {}", device_service::DEVICE_PIPE);
                device_service::serve(device_service::DEVICE_PIPE, device_service::shared(signer), false).await
            }
            .await;
            if let Err(e) = result {
                eprintln!("rudrm-agent device-service: {e}");
                std::process::exit(1);
            }
        }
        #[cfg(windows)]
        Command::OpenLink { link } => {
            // No console to print to: a refusal or a failed start is shown in a box.
            // The same check as `open-viewer`: no window on a PC that can't sign.
            match link::parse_link(&link).and_then(|id| {
                signer::signer_from_config(&config::resolve(None)?)?;
                spawn_viewer(&id, None)
            }) {
                Ok(_) => {}
                Err(e) => {
                    error_box(&format!("RUDRM could not open this link: {e}"));
                    std::process::exit(1);
                }
            }
        }
        #[cfg(windows)]
        Command::PipeServer { config, allow_any_client, user, tray, hide_console } => {
            if hide_console {
                // SAFETY: no console handles are held across this call.
                // `let _ =` means "ignore the result on purpose" (otherwise the compiler warns).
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
            // `and_then` chains a second step that can also fail. The result is a tuple
            // (signer, settings).
            // Deferred: a PC that isn't approved yet must still get the window, where the
            // page says why and shows the item as Tier D if the creator allows that.
            let settings = resolve_settings(None, None, None, None, config)
                .and_then(|s| Ok((signer::deferred_signer_from_config(&s)?, s)));
            let result = match settings {
                Ok((signer, s)) => {
                    let opts = viewer::ViewerOptions {
                        server: s.server, content_id: content, user, signer, ca_bundle: s.ca_bundle, debug_port, no_protect,
                    };
                    // A handle to the event loop, so the window thread can start async work on it.
                    let rt = tokio::runtime::Handle::current();
                    // Its own thread: the window's message loop and WebView2
                    // need a COM single-threaded apartment.
                    // Outer Result: did the thread crash? Inner: did viewer::run fail?
                    // `unwrap_or_else` folds the first into the second.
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
            // Issuers from this machine's configured CA bundle.
            let issuers = user_cert::trusted_issuer_cns(crate::config::resolve(None).ok().as_ref().map(|c| c.ca_bundle.as_path()));
            let result = match action {
                UserAction::List => user_cert::list(&issuers).map(|usable| {
                    // `as_deref` views an Option<String> as an Option<&str> without copying.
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
                UserAction::Set { email } => user_cert::list(&issuers).and_then(|usable| {
                    // Find the entry ignoring case, copy it out, or fail with a message.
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
///
/// Returns Ok(settings) or Err(human-readable message); this crate uses plain
/// strings as its error type almost everywhere.
///
/// Called by: main(), for every subcommand that talks to the server.
///
/// # Errors
/// `Err` if a value is missing everywhere, or a named settings file can't be read.
fn resolve_settings(
    device_id: Option<String>,
    device_key: Option<PathBuf>,
    server: Option<String>,
    ca_bundle: Option<PathBuf>,
    config_path: Option<PathBuf>,
) -> Result<config::AgentConfig, String> {
    // Runs only if all four were given. `.clone()` because matching would otherwise
    // move the values out, and they are still needed below.
    if let (Some(d), Some(k), Some(s), Some(c)) =
        (device_id.clone(), device_key.clone(), server.clone(), ca_bundle.clone())
    {
        return Ok(config::AgentConfig { device_id: Some(d), device_key: Some(k), server: s, ca_bundle: c, user_supplied: true, machine_cert_issuer: None });
    }
    // Remember whether the user chose the server or CA: signer.rs refuses to use the
    // machine's key for a server the user picked.
    let overridden = server.is_some() || ca_bundle.is_some();
    let cfg = config::resolve(config_path)?;
    Ok(config::AgentConfig {
        user_supplied: cfg.user_supplied || overridden,
        device_id: device_id.or(cfg.device_id),
        device_key: device_key.or(cfg.device_key),
        server: server.unwrap_or(cfg.server),
        ca_bundle: ca_bundle.unwrap_or(cfg.ca_bundle),
        machine_cert_issuer: cfg.machine_cert_issuer,
    })
}

/// The request/response loop with the browser extension: one JSON message in on stdin, one out on
/// stdout, until the browser closes the pipe.
///
/// Called by: main(), for `native-host`.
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

        // Echo the caller's requestId back, so it can match replies to requests.
        // `cloned()` copies out of the borrowed message.
        let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
        let response = handle_message(&msg, settings).await;
        let mut response = response;
        // `Value` is an enum of JSON types; this arm gets a mutable reference to the map
        // only if the reply is a JSON object.
        if let Value::Object(ref mut map) = response {
            map.insert("requestId".to_string(), request_id);
        }
        if native_msg::write_message(io::stdout(), &response).is_err() {
            break;
        }
    }
}

/// Answers one message by its "type". Today the extension sends only `device-status` and
/// `open-viewer` (it answers `ping` itself). `attest` is for testing by hand, and the window
/// types are left from an earlier design.
///
/// Called by: run_native_host().
async fn handle_message(msg: &Value, settings: &config::AgentConfig) -> Value {
    // msg?.type ?? "" in JavaScript.
    let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match msg_type {
        #[cfg(windows)]
        "open-viewer" => open_viewer(msg, settings),
        // Can this PC do Tier E at all right now: is there a signer (enrolled device or
        // configured key file), what does enrollment say, is there a TPM 2.0. The browser
        // viewer asks before opening the protected viewer, so a pending/rejected/TPM-less
        // device falls back to Tier D instead of a dead-end window. Status only - no token.
        "device-status" => json!({
            "type": "device-status-result",
            "ok": true,
            "ready": signer::signer_from_config(settings).is_ok(),
            "status": crate::enroll_client::read_state_text(),
            "tpm": crate::tpm::tpm_present(),
        }),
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
        // Left over from before the protected viewer: these fail on a real browser
        // window, because Windows lets a process protect only its OWN windows (see
        // capture.rs and threat model T-20).
        #[cfg(windows)]
        "protect-window" => handle_protect_window(msg, true),
        #[cfg(windows)]
        "unprotect-window" => handle_protect_window(msg, false),
        other => json!({"type": "error", "error": format!("unknown message type: {other}")}),
    }
}

/// The command line `open-viewer` starts the viewer with.
///
/// Called by: spawn_viewer(), and a test.
#[cfg(windows)]
fn viewer_args(content: &str, user: Option<&str>) -> Vec<String> {
    let mut args = vec!["viewer".to_string(), "--content".into(), content.into(), "--show-errors".into()];
    if let Some(u) = user {
        args.extend(["--user".to_string(), u.to_string()]);
    }
    args
}

/// Shows an error in a message box and waits until it is closed.
///
/// Called by: main(), for `open-link` and for `viewer --show-errors`, which have no console.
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
///
/// Refused when this PC can't sign as a device (not approved, rejected, or no
/// device service), so that the page shows Tier D in the tab. The check is here,
/// not only in the page, because an older extension doesn't pass on the page's
/// `device-status` question.
///
/// Called by: handle_message(), for `open-viewer`.
#[cfg(windows)]
fn open_viewer(msg: &Value, settings: &config::AgentConfig) -> Value {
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
    if let Err(e) = signer::signer_from_config(settings) {
        return json!({"type": "open-viewer-result", "ok": false, "error": e});
    }
    match spawn_viewer(content, user) {
        Ok(pid) => json!({"type": "open-viewer-result", "ok": true, "pid": pid}),
        Err(e) => json!({"type": "open-viewer-result", "ok": false, "error": e}),
    }
}

/// Start the viewer process, detached; shared by `open-viewer` and `rudrm://`.
///
/// Returns the new process's id.
///
/// Called by: open_viewer(), and main() for `open-link`.
///
/// # Errors
/// `Err` if Windows can't start the program.
#[cfg(windows)]
fn spawn_viewer(content: &str, user: Option<&str>) -> Result<u32, String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    /// Process creation flag: no console window.
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    /// Process creation flag: leave the parent's job object (a group of processes that Windows
    /// can end together).
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // Whose certificate: the caller's choice, else RUDRM_AGENT_USER, else the registered user.
    // None: the viewer lets Windows' own picker ask.
    let chosen = user
        .map(str::to_string)
        .or_else(|| std::env::var("RUDRM_AGENT_USER").ok().filter(|u| !u.trim().is_empty()))
        .or_else(user_setting::read)
        .filter(|u| viewer::valid_user(u));
    let user = chosen.as_deref();
    // A local helper, so the launch can be retried with different flags.
    let spawn = |flags: u32| {
        let mut cmd = Command::new(&exe);
        cmd.args(viewer_args(content, user));
        // Never inherit the native-messaging stdio pipes.
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(flags).spawn()
    };
    // Out of the browser's job object if it allows that, so closing the
    // browser doesn't take the viewer with it.
    spawn(DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB)
        .or_else(|_| spawn(DETACHED_PROCESS))
        .map(|c| c.id())
        .map_err(|e| e.to_string())
}

/// Finds the top-level window at the given screen rectangle and sets or clears its "excluded from
/// capture" flag (capture.rs).
///
/// Called by: handle_message(), for `protect-window` and `unprotect-window`.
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
    // Each edge may be 4 pixels off.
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

/// A tiny test client for pipe.rs: sends one line, prints the answer.
///
/// Called by: main(), for `pipe-call`.
///
/// # Errors
/// `Err` if the pipe server isn't running or closes without answering.
#[cfg(windows)]
async fn pipe_call(json: &str) -> Result<(), String> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let name = pipe::pipe_name();
    let client = tokio::net::windows::named_pipe::ClientOptions::new()
        .open(&name)
        .map_err(|e| format!("opening {name}: {e} (is `rudrm-agent pipe-server` running?)"))?;
    // Split the duplex pipe into a read half and a write half.
    let (r, mut w) = tokio::io::split(client);
    // The format string really does contain a line break: that is the "\n" that ends
    // the request.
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
///
/// Called by: main(), before the command line is parsed, and the tests below.
// `OsString` is a string in the OS's own encoding, which need not be valid
// UTF-8; that is why argv uses it.
fn chrome_launch_args(args: Vec<std::ffi::OsString>) -> Vec<std::ffi::OsString> {
    // Windows runs `rudrm-agent.exe "rudrm://..."` for a rudrm:// link.
    if let Some(link) = args.get(1).and_then(|a| a.to_str()).filter(|a| a.starts_with("rudrm://")) {
        return vec![args[0].clone(), "open-link".into(), link.into()];
    }
    let origin = args.get(1).and_then(|a| a.to_str()).filter(|a| a.starts_with("chrome-extension://"));
    match origin {
        Some(origin) => vec![args[0].clone(), "native-host".into(), origin.into()],
        None => args,
    }
}

// Unit tests live beside the code. This block is compiled only by `cargo test`;
// `#[test]` marks each test function.
/// How the browser and Windows start the agent.
#[cfg(test)]
mod launch_tests {
    use super::*;

    /// The whole link arrives as one argument.
    #[test]
    fn rudrm_link_becomes_open_link() {
        let os = |v: &[&str]| v.iter().map(std::ffi::OsString::from).collect::<Vec<_>>();
        let cli = Cli::parse_from(chrome_launch_args(os(&["rudrm-agent.exe", "rudrm://open?content=x"])));
        #[cfg(windows)]
        assert!(matches!(cli.command, Command::OpenLink { ref link } if link == "rudrm://open?content=x"));
        #[cfg(not(windows))]
        let _ = cli;
    }

    /// With and without the window argument that Chrome adds on Windows.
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

/// The command line the agent starts its own viewer with.
#[cfg(all(test, windows))]
mod viewer_args_tests {
    use super::*;

    /// A PC that can't sign as a device (here: user-chosen settings, which the
    /// device service never signs for) gets no window from the extension, so
    /// the page falls back to Tier D in the tab.
    #[tokio::test]
    async fn open_viewer_is_refused_without_a_usable_device() {
        let settings = config::AgentConfig {
            device_id: None,
            device_key: None,
            server: "https://drm.example".into(),
            ca_bundle: "ca.pem".into(),
            user_supplied: true,
            machine_cert_issuer: None,
        };
        let msg = json!({"type": "open-viewer", "contentId": "7c405506-a7d0-4b58-9a2a-f454813bea46"});
        let reply = handle_message(&msg, &settings).await;
        assert_eq!(reply["ok"], false, "{reply}");
        assert!(reply["error"].as_str().unwrap().contains("device service"), "{reply}");
    }

    /// Launched by the extension there is no console: a viewer that can't
    /// start has to say so on screen.
    #[test]
    fn a_viewer_opened_from_the_browser_shows_its_errors() {
        let args = viewer_args("7c405506-a7d0-4b58-9a2a-f454813bea46", Some("alice@rudrm.test"));
        let cli = Cli::try_parse_from(std::iter::once("rudrm-agent".to_string()).chain(args)).unwrap();
        assert!(matches!(cli.command, Command::Viewer { show_errors: true, .. }));
    }
}
