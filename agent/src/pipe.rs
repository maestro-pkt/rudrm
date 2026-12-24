//! Named-pipe API for the Office add-in (plan.md §1/§7: "VSTO add-in ...
//! talks to rudrm-agent over a named pipe. All crypto and leases stay in the
//! agent.").
//!
//! Pipe: `\\.\pipe\rudrm-agent.<USERNAME>` - one per logged-on user, run by
//! that user's own `pipe-server` process (the device key is elsewhere, in the
//! device service). Protocol: newline-delimited JSON, one request per line, one
//! response per line, any number of requests per connection:
//! response per line, any number of requests per connection:
//!
//!   -> {"id":1,"op":"hello"}
//!   <- {"id":1,"ok":true,"result":{"agent":"rudrm-agent 0.1.0","deviceId":"...","user":"alice@rudrm.test"}}
//!   -> {"id":2,"op":"pending","targetApp":"word"}
//!   -> {"id":3,"op":"redeem","grantId":"..."}          result: ClipPackage
//!   -> {"id":4,"op":"open","package":{...ClipPackage}} result: OpenedClip
//!   -> {"id":5,"op":"close","licenseId":"..."}
//!   <- {"id":n,"ok":false,"error":"..."}               on any failure
//!
//! Access control, in order:
//! 1. The pipe's DACL grants access only to the current user's SID and
//!    SYSTEM - no Everyone/anonymous read, unlike a default pipe DACL.
//! 2. Remote (SMB) clients are rejected outright.
//! 3. The connecting process's image must be WINWORD.EXE or POWERPNT.EXE,
//!    unless started with --allow-any-client (manual testing only).
//!
//! Honest limit: 3 is a speed bump, not a boundary. Code running as the
//! same user can inject into Word, or (since the pipe name is predictable)
//! try to squat it before the agent starts - `first_pipe_instance` makes
//! the agent fail loudly in that case rather than run alongside an
//! impostor. The add-ins also check that the pipe is served by the installed
//! rudrm-agent.

// A named pipe is a local socket. Shape of this file:
//   serve()           accept connections forever, one task per connection
//   follow_identity() a background task: which person are we acting for?
//   handle()          check who connected, then read lines and reply
//   dispatch()        one request -> one result
//   mod security      the Win32 plumbing (permissions, who is calling)
use crate::clip::{self, ClipPackage, ClipState};
use crate::device_api::DeviceApi;
use crate::signer::DeviceSigner;
use crate::tray::{Tray, TrayStatus};
use crate::{user_cert, user_setting};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

/// This user's pipe name: `\\.\pipe\rudrm-agent.<USERNAME>`, one per
/// logged-on user. `\\.\` is local-machine only, so there is no network
/// surface and remote clients are impossible by construction.
/// Falls back to `unknown` if `USERNAME` is unset.
pub fn pipe_name() -> String {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "unknown".into());
    format!(r"\\.\pipe\rudrm-agent.{user}")
}

/// What the pipe server needs to build a client for any person.
// Fixed for the life of the server.
/// What the pipe server needs to build a client for any person: server, CA
/// bundle, and signer, fixed for the life of the server. The person
/// (`pinned`) is the only part that can change, via the registered user.
pub struct Settings {
    /// Server base URL clips are leased from.
    pub server: String,
    /// CA bundle the server's certificate is verified against.
    pub ca_bundle: PathBuf,
    /// Device signer (via the device service, deferred if needed).
    pub signer: Arc<dyn DeviceSigner>,
    /// `--user` / `RUDRM_AGENT_USER`: fixed for this run.
    pub pinned: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::signer::{DeviceSignature, DeviceSigner, FileSigner};

    struct StubSigner;
    impl DeviceSigner for StubSigner {
        fn device_id(&self) -> &str {
            "dev-stub"
        }
        fn sign(&self, _nonce: &str, _purpose: &str) -> Result<DeviceSignature, String> {
            Ok(DeviceSignature { signature: vec![1, 2, 3], tpm_signature: None, quote: None })
        }
    }

    fn ctx_with(identity: Identity) -> Ctx {
        Ctx {
            settings: Settings {
                server: "https://localhost:8443".into(),
                ca_bundle: PathBuf::from("ca.pem"),
                signer: Arc::new(StubSigner),
                pinned: None,
            },
            identity: RwLock::new(identity),
            allow_any_client: true,
            wake: tokio::sync::Notify::new(),
        }
    }

    #[test]
    fn pipe_name_uses_username_env() {
        // Pinned behavior: \\.\pipe\rudrm-agent.<USERNAME> (add-ins address it
        // by this name; agent/src/../office-addin mirrors it).
        let name = pipe_name();
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "unknown".into());
        assert_eq!(name, format!(r"\\.\pipe\rudrm-agent.{user}"));
        assert!(name.starts_with(r"\\.\pipe\rudrm-agent."));
    }

    #[tokio::test]
    async fn hello_reports_device_and_identity_even_without_a_person() {
        let ctx = ctx_with(Identity::default());
        let v = dispatch(&ctx, &json!({"op": "hello"})).await.unwrap();
        assert_eq!(v["deviceId"], "dev-stub");
        assert!(v["agent"].as_str().unwrap().starts_with("rudrm-agent "));
        assert_eq!(v["user"], Value::Null);
        assert_eq!(v["userError"], Value::Null);
    }

    #[tokio::test]
    async fn hello_surfaces_identity_error() {
        let mut id = Identity::default();
        id.error = Some("no certificate for anyone".into());
        let ctx = ctx_with(id);
        let v = dispatch(&ctx, &json!({"op": "hello"})).await.unwrap();
        assert_eq!(v["userError"], "no certificate for anyone");
    }

    #[tokio::test]
    async fn non_hello_ops_without_a_person_report_that_persons_error() {
        let mut id = Identity::default();
        id.error = Some("pick a certificate in the tray".into());
        let ctx = ctx_with(id);
        let err = dispatch(&ctx, &json!({"op": "pending", "targetApp": "word"})).await.unwrap_err();
        assert_eq!(err, "pick a certificate in the tray");
        // No stored error: the generic "still choosing" message.
        let ctx2 = ctx_with(Identity::default());
        let err2 = dispatch(&ctx2, &json!({"op": "pending", "targetApp": "word"})).await.unwrap_err();
        assert!(err2.contains("still choosing"), "{err2}");
    }

    #[tokio::test]
    async fn unknown_op_is_refused_once_a_person_exists() {
        // With no person, every non-hello op stops at the identity gate; the
        // unknown-op branch needs an api. Build one against a CA bundle
        // (never called for unknown ops, so no server is contacted).
        let signer: Arc<dyn DeviceSigner> =
            Arc::new(FileSigner::load("dev-1", &crate::signer::tests::device_01_key()).unwrap());
        let ca = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests-fixtures/ca-bundle.pem");
        let api = Arc::new(DeviceApi::new("https://localhost:8443", &ca, signer, None).unwrap());
        let mut id = Identity::default();
        id.api = Some(api);
        id.email = Some("alice@rudrm.test".into());
        let ctx = ctx_with(id);
        let err = dispatch(&ctx, &json!({"op": "bogus"})).await.unwrap_err();
        assert_eq!(err, "unknown op 'bogus'");
        let err2 = dispatch(&ctx, &json!({"op": "redeem"})).await.unwrap_err();
        assert_eq!(err2, "grantId is required");
        let err3 = dispatch(&ctx, &json!({"op": "open"})).await.unwrap_err();
        assert_eq!(err3, "package is required");
        let err4 = dispatch(&ctx, &json!({"op": "close"})).await.unwrap_err();
        assert_eq!(err4, "licenseId is required");
        let err5 = dispatch(&ctx, &json!({})).await.unwrap_err();
        assert_eq!(err5, "unknown op ''");
    }
}

/// The person the agent currently acts for. Swapped whole when the
/// registered user changes; a new person starts with an empty lease chain.
// The part that changes: the HTTPS client for the current person (or why there
// is none).
#[derive(Default)]
struct Identity {
    api: Option<Arc<DeviceApi>>,
    state: Arc<ClipState>,
    email: Option<String>,
    error: Option<String>,
}

// Shared by all tasks (via Arc). `RwLock`: many readers or one writer.
// `Notify` is a "wake up now" signal, like a condition variable.
struct Ctx {
    settings: Settings,
    identity: RwLock<Identity>,
    allow_any_client: bool,
    wake: tokio::sync::Notify,
}

/// How often the server re-reads the registered user and the certificate
/// store (a tray choice also wakes it at once).
const IDENTITY_POLL: Duration = Duration::from_secs(2);

/// Serves the Office named pipe until it fails.
///
/// Hardens this process first (lease keys pass through it), creates the pipe
/// with an owner-only DACL, and re-reads the registered user every 2 s
/// (a tray choice wakes it at once) so it can switch person in-process
/// without restarting.
///
/// Trust boundary: unless `allow_any_client` (dev/testing only), each
/// connection's process image must be genuine Microsoft-signed Word,
/// PowerPoint or Outlook (`authenticode.rs`); the DACL already limits the pipe to
/// the current user. `hello` reports `deviceError`/`userError` instead of
/// failing, because the pipe server starts at sign-in, possibly before the
/// device service or enrollment exists.
///
/// # Errors
/// `Err` if hardening or pipe creation fails, or the pipe serve loop ends
/// with an error.
pub async fn serve(settings: Settings, allow_any_client: bool, tray: bool) -> Result<(), String> {
    // The person's lease keys pass through this process.
    // (see harden.rs)
    crate::harden::restrict_self()?;
    let name = pipe_name();
    let sa = security::PipeSd::owner_only().map_err(|e| format!("building pipe security descriptor: {e}"))?;
    let ctx = Arc::new(Ctx {
        settings,
        identity: RwLock::new(Identity::default()),
        allow_any_client,
        wake: tokio::sync::Notify::new(),
    });

    // Two sets of options: the FIRST instance insists on being first (so someone
    // else already owning the name is an error); later ones don't.
    let mut opts = ServerOptions::new();
    opts.reject_remote_clients(true);
    let mut first = opts.clone();
    first.first_pipe_instance(true);
    let mut server = sa
        .create(&mut first, &name)
        .map_err(|e| format!("creating {name} (already running, or squatted?): {e}"))?;
    eprintln!("rudrm-agent: listening on {name}{}", if allow_any_client { " (any client process allowed)" } else { "" });

    let status = Arc::new(Mutex::new(TrayStatus::default()));
    // If --tray was given, start the icon; `tray` becomes Option<Tray>. The last
    // argument is a lambda called when the person picks a certificate. `move` makes
    // it own its copies, since it outlives this function call.
    let tray = tray.then(|| {
        let wake_ctx = ctx.clone();
        crate::tray::start(status.clone(), ctx.settings.server.clone(), ctx.settings.pinned.is_some(), move |email| {
            match user_setting::write(Some(&email)) {
                Ok(()) => eprintln!("rudrm-agent: registered user set to {email} (tray)"),
                Err(e) => eprintln!("rudrm-agent: {e}"),
            }
            wake_ctx.wake.notify_one();
        })
    });
    // Start the background task; `ctx.clone()` copies the shared_ptr, not the data.
    tokio::spawn(follow_identity(ctx.clone(), status, tray));

    // The accept loop. A pipe "instance" serves one client, so as soon as one
    // connects, create the next instance to listen on, then serve the connected one
    // in its own task.
    loop {
        server.connect().await.map_err(|e| format!("accepting pipe client: {e}"))?;
        let connected = server;
        server = sa.create(&mut opts, &name).map_err(|e| format!("creating next pipe instance: {e}"))?;
        let ctx = ctx.clone();
        tokio::spawn(async move {
            if let Err(e) = handle(connected, ctx).await {
                eprintln!("rudrm-agent: pipe client: {e}");
            }
        });
    }
}

/// Of one person's clients, newest certificate first, the first the server signs
/// in; the newest if it signs none in (it may be unreachable). A new certificate
/// is of no use until the server knows it, and the old one still is.
async fn accepted(mut apis: Vec<(DeviceApi, String)>) -> (DeviceApi, String) {
    let mut chosen = 0;
    if apis.len() > 1 {
        for (i, (api, _)) in apis.iter().enumerate() {
            if api.signed_in().await {
                chosen = i;
                break;
            }
        }
    }
    apis.swap_remove(chosen)
}

/// Keeps `ctx.identity` on the person chosen by `user_cert::resolve_choice`
/// (pinned, else registered, else the only certificate). Switching builds a
/// new HTTPS client with the new certificate; the pipe stays up throughout.
async fn follow_identity(ctx: Arc<Ctx>, status: Arc<Mutex<TrayStatus>>, tray: Option<Tray>) {
    // Whose certificates count: this deployment's CA, from the bundle this
    // server was configured with (read once, not on every 2-second poll).
    let issuers = user_cert::trusted_issuer_cns(Some(&ctx.settings.ca_bundle));
    let mut seen = None;
    loop {
        let pinned = ctx.settings.pinned.clone();
        let issuers_look = issuers.clone();
        // The certificate store calls block, so they run on a worker thread. The result
        // is (all usable emails, the chosen one or why not).
        let looked = tokio::task::spawn_blocking(move || {
            let usable = user_cert::list(&issuers_look);
            let choice = usable.clone().and_then(|u| user_cert::resolve_choice(pinned.as_deref(), user_setting::read().as_deref(), &u));
            let newest = choice.as_ref().ok().and_then(|email| user_cert::newest(email, &issuers_look));
            (usable.unwrap_or_default(), choice, newest)
        })
        .await;
        if let Ok((usable, choice, newest)) = looked {
            let current = ctx.identity.read().unwrap().email.clone();
            match choice {
                // A match arm with an extra `if` condition: a DIFFERENT person was chosen,
                // or they have a newer certificate than the last time we looked.
                Ok(email) if current.as_deref() != Some(email.as_str()) || seen != newest => {
                    seen = newest;
                    let s = &ctx.settings;
                    let (server, ca, signer) = (s.server.clone(), s.ca_bundle.clone(), s.signer.clone());
                    let wanted = email.clone();
                    let issuers = issuers.clone();
                    let built = tokio::task::spawn_blocking(move || {
                        user_cert::find_all(Some(&wanted), &issuers)?
                            .into_iter()
                            .map(|person| {
                                let fp = person.fingerprint[..16].to_string();
                                DeviceApi::new(&server, &ca, signer.clone(), Some(person)).map(|api| (api, fp))
                            })
                            .collect::<Result<Vec<_>, String>>()
                    })
                    .await
                    .unwrap_or_else(|e| Err(e.to_string()));
                    let built = match built {
                        Ok(apis) => Ok(accepted(apis).await),
                        Err(e) => Err(e),
                    };
                    // `*id = ...` replaces the whole locked value; the old HTTP client and lease
                    // chain are destroyed once no request is still using them.
                    let mut id = ctx.identity.write().unwrap();
                    match built {
                        Ok((api, fp)) => {
                            eprintln!("rudrm-agent: acting for {email} (certificate {fp})");
                            *id = Identity { api: Some(Arc::new(api)), state: Arc::default(), email: Some(email), error: None };
                        }
                        Err(e) => {
                            eprintln!("rudrm-agent: can't act for {email}: {e}");
                            *id = Identity { error: Some(format!("can't act for {email}: {e}")), ..Identity::default() };
                        }
                    }
                }
                // Same person as before: nothing to do.
                Ok(_) => {}
                Err(e) => {
                    let mut id = ctx.identity.write().unwrap();
                    if id.email.is_some() || id.error.as_deref() != Some(e.as_str()) {
                        eprintln!("rudrm-agent: {e}");
                        *id = Identity { error: Some(e), ..Identity::default() };
                    }
                }
            }
            // A bare block, so that both locks are released at its closing brace.
            {
                let id = ctx.identity.read().unwrap();
                let mut st = status.lock().unwrap();
                *st = TrayStatus { usable, current: id.email.clone(), error: id.error.clone() };
            }
            if let Some(t) = &tray {
                t.refresh();
            }
        }
        // Sleep until the next poll OR until the tray wakes us, whichever is first.
        tokio::select! {
            _ = tokio::time::sleep(IDENTITY_POLL) => {}
            _ = ctx.wake.notified() => {}
        }
    }
}

// `pipe: NamedPipeServer` is taken by value: this task now owns the connection,
// and it is closed when the function returns.
async fn handle(pipe: NamedPipeServer, ctx: Arc<Ctx>) -> Result<(), String> {
    let path = security::client_image_path(&pipe);
    let image = match &path {
        Ok(p) => p.to_string_lossy().into_owned(),
        Err(e) => format!("<unknown: {e}>"),
    };
    let exe = image.rsplit('\\').next().unwrap_or(&image).to_ascii_lowercase();
    // Arms are tried in order: with --allow-any-client everything passes; otherwise
    // the program must be Microsoft's Word, PowerPoint or Outlook (authenticode.rs).
    let checked = match path {
        _ if ctx.allow_any_client => Ok(()),
        // Hashes the whole program, so off the async threads.
        Ok(p) => tokio::task::spawn_blocking(move || crate::authenticode::office_client_ok(&p, crate::authenticode::signer_subject(&p)))
            .await
            .unwrap_or_else(|e| Err(e.to_string())),
        Err(e) => Err(e.to_string()),
    };

    let (r, mut w) = tokio::io::split(pipe);
    let mut lines = BufReader::new(r).lines();
    if let Err(why) = checked {
        let msg = json!({"id": null, "ok": false, "error": format!("client process {exe} is not allowed")});
        let _ = w.write_all(format!("{msg}\n").as_bytes()).await;
        return Err(format!("rejected client {image}: {why}"));
    }

    // One iteration per request line, until the client disconnects.
    while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
        if line.trim().is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<Value>(&line) {
            Ok(req) => {
                let id = req.get("id").cloned().unwrap_or(Value::Null);
                match dispatch(&ctx, &req).await {
                    Ok(result) => json!({"id": id, "ok": true, "result": result}),
                    Err(error) => json!({"id": id, "ok": false, "error": error}),
                }
            }
            Err(e) => json!({"id": null, "ok": false, "error": format!("bad JSON: {e}")}),
        };
        w.write_all(format!("{response}\n").as_bytes()).await.map_err(|e| e.to_string())?;
        w.flush().await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

// `req` is parsed JSON of unknown shape, a lot like a JS object.
async fn dispatch(ctx: &Ctx, req: &Value) -> Result<Value, String> {
    // A helper lambda: the named string field, or an error message.
    let str_field = |name: &str| {
        req.get(name)
            .and_then(|v| v.as_str())
            .map(String::from)
            .ok_or_else(|| format!("{name} is required"))
    };
    match req.get("op").and_then(|v| v.as_str()).unwrap_or("") {
        // `hello` works even when no person is chosen; it reports why.
        "hello" => {
            let device = crate::signer::ready(ctx.settings.signer.clone()).await;
            let id = ctx.identity.read().unwrap();
            return Ok(json!({
                "agent": concat!("rudrm-agent ", env!("CARGO_PKG_VERSION")),
                "deviceId": ctx.settings.signer.device_id(),
                "user": id.email,
                "userError": id.error,
                "deviceError": device.err(),
            }));
        }
        _ => {}
    }
    // Every other op acts for the current person.
    // Copy the two shared pointers out and release the lock BEFORE the slow network
    // call.
    let (api, state) = {
        let id = ctx.identity.read().unwrap();
        match &id.api {
            Some(api) => (api.clone(), id.state.clone()),
            None => {
                return Err(id
                    .error
                    .clone()
                    .unwrap_or_else(|| "rudrm-agent is still choosing a certificate; try again".into()))
            }
        }
    };
    match req.get("op").and_then(|v| v.as_str()).unwrap_or("") {
        "pending" => clip::pending(&api, &str_field("targetApp")?).await,
        "redeem" => {
            let pkg = clip::redeem(&api, &str_field("grantId")?).await?;
            serde_json::to_value(pkg).map_err(|e| e.to_string())
        }
        "read" => {
            let pkg = clip::read(&api, &str_field("ref")?).await?;
            serde_json::to_value(pkg).map_err(|e| e.to_string())
        }
        "open" => {
            let pkg: ClipPackage = serde_json::from_value(req.get("package").cloned().ok_or("package is required")?)
                .map_err(|e| format!("package: {e}"))?;
            let opened = clip::open(&api, &state, &pkg).await?;
            serde_json::to_value(opened).map_err(|e| e.to_string())
        }
        "close" => {
            clip::close(&state, &str_field("licenseId")?);
            Ok(json!({}))
        }
        other => Err(format!("unknown op '{other}'")),
    }
}

// Also used by device_service.rs and harden.rs.
// Terms: a SID is a user's id; a DACL is an access-control list; SDDL is the
// compact text form of one, e.g. "(A;;GA;;;SY)" = Allow Generic All to SYSTEM.
pub(crate) mod security {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::path::PathBuf;
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows::Win32::Security::{
        GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::System::Pipes::GetNamedPipeClientProcessId;
    use windows::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    /// A security descriptor to create pipes with.
    // Owns a Windows-allocated security descriptor; `Drop` below frees it (RAII).
/// A pipe security descriptor. Owns the Windows allocation; `Drop` frees it.
    pub struct PipeSd {
        sd: PSECURITY_DESCRIPTOR,
    }

    // Raw pointers are not thread-safe by default; these two lines are the author's
    // promise that this one is (it is never modified).
    unsafe impl Send for PipeSd {}
    unsafe impl Sync for PipeSd {}

    impl PipeSd {
        /// DACL protected (no inheritance), GENERIC_ALL for the current user's
        /// SID and SYSTEM only.
        pub fn owner_only() -> windows::core::Result<Self> {
            let sid = current_user_sid()?;
            Self::from_sddl(&format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)"))
        }

/// Builds a descriptor from an SDDL string.
///
/// # Errors
/// `Err` if the SDDL does not parse.
        pub fn from_sddl(sddl: &str) -> windows::core::Result<Self> {
            // To NUL-terminated UTF-16.
            let sddl: Vec<u16> = sddl.encode_utf16().chain([0]).collect();
            let mut sd = PSECURITY_DESCRIPTOR::default();
            unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    PCWSTR(sddl.as_ptr()),
                    SDDL_REVISION_1,
                    &mut sd,
                    None,
                )?;
            }
            Ok(Self { sd })
        }

/// Creates a named-pipe server instance with this descriptor.
///
/// # Errors
/// `Err` (io) if the pipe cannot be created.
        pub fn create(&self, opts: &mut ServerOptions, name: &str) -> std::io::Result<NamedPipeServer> {
            let mut sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: self.sd.0,
                bInheritHandle: false.into(),
            };
            unsafe { opts.create_with_security_attributes_raw(name, &mut sa as *mut _ as *mut c_void) }
        }
    }

    impl Drop for PipeSd {
        fn drop(&mut self) {
            unsafe {
                let _ = LocalFree(Some(HLOCAL(self.sd.0)));
            }
        }
    }

    // From the process token: ask the size, fetch, convert to "S-1-5-..." text,
    // free. `&*(ptr as *const TOKEN_USER)` is a reinterpret_cast of the buffer.
/// The current process's user SID as `S-1-5-...` text, for building DACLs.
///
/// # Errors
/// `Err` if the token or SID cannot be read or converted.
    pub fn current_user_sid() -> windows::core::Result<String> {
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
            let mut len = 0u32;
            let _ = GetTokenInformation(token, TokenUser, None, 0, &mut len);
            let mut buf = vec![0u8; len as usize];
            let res = GetTokenInformation(token, TokenUser, Some(buf.as_mut_ptr() as *mut c_void), len, &mut len);
            let _ = CloseHandle(token);
            res?;
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut s = PWSTR::null();
            ConvertSidToStringSidW(user.User.Sid, &mut s)?;
            let out = s.to_string().map_err(|_| windows::core::Error::from_thread())?;
            let _ = LocalFree(Some(HLOCAL(s.0 as *mut c_void)));
            Ok(out)
        }
    }

    // Ask Windows which process is on the other end, then that process's .exe path.
/// The image path of the process on the other end of `pipe`, for the
/// Word/PowerPoint-only check.
///
/// # Errors
/// `Err` if the client pid or its image path cannot be obtained.
    pub fn client_image_path(pipe: &NamedPipeServer) -> Result<PathBuf, String> {
        unsafe {
            let mut pid = 0u32;
            GetNamedPipeClientProcessId(HANDLE(pipe.as_raw_handle()), &mut pid).map_err(|e| e.to_string())?;
            let proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).map_err(|e| e.to_string())?;
            let path = image_path(proc);
            let _ = CloseHandle(proc);
            path
        }
    }

    /// The executable of a process handle with query-limited access.
    pub fn image_path(proc: HANDLE) -> Result<PathBuf, String> {
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        unsafe { QueryFullProcessImageNameW(proc, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len) }
            .map_err(|e| e.to_string())?;
        Ok(PathBuf::from(String::from_utf16_lossy(&buf[..len as usize])))
    }
}
