//! Named-pipe API for the Office add-in (plan.md §1/§7: "VSTO add-in ...
//! talks to rudrm-agent over a named pipe. All crypto and leases stay in the
//! agent.").
//!
//! Pipe: `\\.\pipe\rudrm-agent.<USERNAME>` - one per logged-on user, run
//! by the user-session helper (no Windows-service half exists yet, see
//! README.md). Protocol: newline-delimited JSON, one request per line, one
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
//! impostor, but the add-in doesn't yet verify the server process either.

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

pub fn pipe_name() -> String {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "unknown".into());
    format!(r"\\.\pipe\rudrm-agent.{user}")
}

/// What the pipe server needs to build a client for any person.
pub struct Settings {
    pub server: String,
    pub ca_bundle: PathBuf,
    pub signer: Arc<dyn DeviceSigner>,
    /// `--user` / `RUDRM_AGENT_USER`: fixed for this run.
    pub pinned: Option<String>,
}

/// The person the agent currently acts for. Swapped whole when the
/// registered user changes; a new person starts with an empty lease chain.
#[derive(Default)]
struct Identity {
    api: Option<Arc<DeviceApi>>,
    state: Arc<ClipState>,
    email: Option<String>,
    error: Option<String>,
}

struct Ctx {
    settings: Settings,
    identity: RwLock<Identity>,
    allow_any_client: bool,
    wake: tokio::sync::Notify,
}

/// How often the server re-reads the registered user and the certificate
/// store (a tray choice also wakes it at once).
const IDENTITY_POLL: Duration = Duration::from_secs(2);

pub async fn serve(settings: Settings, allow_any_client: bool, tray: bool) -> Result<(), String> {
    // The person's lease keys pass through this process.
    crate::harden::restrict_self()?;
    let name = pipe_name();
    let sa = security::PipeSd::owner_only().map_err(|e| format!("building pipe security descriptor: {e}"))?;
    let ctx = Arc::new(Ctx {
        settings,
        identity: RwLock::new(Identity::default()),
        allow_any_client,
        wake: tokio::sync::Notify::new(),
    });

    let mut opts = ServerOptions::new();
    opts.reject_remote_clients(true);
    let mut first = opts.clone();
    first.first_pipe_instance(true);
    let mut server = sa
        .create(&mut first, &name)
        .map_err(|e| format!("creating {name} (already running, or squatted?): {e}"))?;
    eprintln!("rudrm-agent: listening on {name}{}", if allow_any_client { " (any client process allowed)" } else { "" });

    let status = Arc::new(Mutex::new(TrayStatus::default()));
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
    tokio::spawn(follow_identity(ctx.clone(), status, tray));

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

/// Keeps `ctx.identity` on the person chosen by `user_cert::resolve_choice`
/// (pinned, else registered, else the only certificate). Switching builds a
/// new HTTPS client with the new certificate; the pipe stays up throughout.
async fn follow_identity(ctx: Arc<Ctx>, status: Arc<Mutex<TrayStatus>>, tray: Option<Tray>) {
    loop {
        let pinned = ctx.settings.pinned.clone();
        let looked = tokio::task::spawn_blocking(move || {
            let usable = user_cert::list();
            let choice = usable.clone().and_then(|u| user_cert::resolve_choice(pinned.as_deref(), user_setting::read().as_deref(), &u));
            (usable.unwrap_or_default(), choice)
        })
        .await;
        if let Ok((usable, choice)) = looked {
            let current = ctx.identity.read().unwrap().email.clone();
            match choice {
                Ok(email) if current.as_deref() != Some(email.as_str()) => {
                    let s = &ctx.settings;
                    let (server, ca, signer) = (s.server.clone(), s.ca_bundle.clone(), s.signer.clone());
                    let wanted = email.clone();
                    let built = tokio::task::spawn_blocking(move || {
                        let person = user_cert::find(Some(&wanted))?;
                        let fp = person.fingerprint[..16].to_string();
                        DeviceApi::new(&server, &ca, signer, Some(person)).map(|api| (api, fp))
                    })
                    .await
                    .unwrap_or_else(|e| Err(e.to_string()));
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
                Ok(_) => {}
                Err(e) => {
                    let mut id = ctx.identity.write().unwrap();
                    if id.email.is_some() || id.error.as_deref() != Some(e.as_str()) {
                        eprintln!("rudrm-agent: {e}");
                        *id = Identity { error: Some(e), ..Identity::default() };
                    }
                }
            }
            {
                let id = ctx.identity.read().unwrap();
                let mut st = status.lock().unwrap();
                *st = TrayStatus { usable, current: id.email.clone(), error: id.error.clone() };
            }
            if let Some(t) = &tray {
                t.refresh();
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(IDENTITY_POLL) => {}
            _ = ctx.wake.notified() => {}
        }
    }
}

async fn handle(pipe: NamedPipeServer, ctx: Arc<Ctx>) -> Result<(), String> {
    let path = security::client_image_path(&pipe);
    let image = match &path {
        Ok(p) => p.to_string_lossy().into_owned(),
        Err(e) => format!("<unknown: {e}>"),
    };
    let exe = image.rsplit('\\').next().unwrap_or(&image).to_ascii_lowercase();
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

async fn dispatch(ctx: &Ctx, req: &Value) -> Result<Value, String> {
    let str_field = |name: &str| {
        req.get(name)
            .and_then(|v| v.as_str())
            .map(String::from)
            .ok_or_else(|| format!("{name} is required"))
    };
    match req.get("op").and_then(|v| v.as_str()).unwrap_or("") {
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
    pub struct PipeSd {
        sd: PSECURITY_DESCRIPTOR,
    }

    unsafe impl Send for PipeSd {}
    unsafe impl Sync for PipeSd {}

    impl PipeSd {
        /// DACL protected (no inheritance), GENERIC_ALL for the current user's
        /// SID and SYSTEM only.
        pub fn owner_only() -> windows::core::Result<Self> {
            let sid = current_user_sid()?;
            Self::from_sddl(&format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)"))
        }

        pub fn from_sddl(sddl: &str) -> windows::core::Result<Self> {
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
