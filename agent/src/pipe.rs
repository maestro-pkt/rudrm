//! Named-pipe API for the Office add-in (plan.md §1/§7: "VSTO add-in ...
//! talks to drm-agent over a named pipe. All crypto and leases stay in the
//! agent.").
//!
//! Pipe: `\\.\pipe\pq-drm-agent.<USERNAME>` - one per logged-on user, run
//! by the user-session helper (no Windows-service half exists yet, see
//! README.md). Protocol: newline-delimited JSON, one request per line, one
//! response per line, any number of requests per connection:
//!
//!   -> {"id":1,"op":"hello"}
//!   <- {"id":1,"ok":true,"result":{"agent":"drm-agent 0.1.0","deviceId":"..."}}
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
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

pub fn pipe_name() -> String {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "unknown".into());
    format!(r"\\.\pipe\pq-drm-agent.{user}")
}

const ALLOWED_CLIENTS: &[&str] = &["winword.exe", "powerpnt.exe"];

struct Ctx {
    api: DeviceApi,
    state: ClipState,
    allow_any_client: bool,
}

pub async fn serve(api: DeviceApi, allow_any_client: bool) -> Result<(), String> {
    let name = pipe_name();
    let sa = security::OwnerOnly::new().map_err(|e| format!("building pipe security descriptor: {e}"))?;
    let ctx = Arc::new(Ctx { api, state: ClipState::default(), allow_any_client });

    let mut opts = ServerOptions::new();
    opts.reject_remote_clients(true);
    let mut first = opts.clone();
    first.first_pipe_instance(true);
    let mut server = sa
        .create(&mut first, &name)
        .map_err(|e| format!("creating {name} (already running, or squatted?): {e}"))?;
    eprintln!("drm-agent: listening on {name}{}", if allow_any_client { " (any client process allowed)" } else { "" });

    loop {
        server.connect().await.map_err(|e| format!("accepting pipe client: {e}"))?;
        let connected = server;
        server = sa.create(&mut opts, &name).map_err(|e| format!("creating next pipe instance: {e}"))?;
        let ctx = ctx.clone();
        tokio::spawn(async move {
            if let Err(e) = handle(connected, ctx).await {
                eprintln!("drm-agent: pipe client: {e}");
            }
        });
    }
}

async fn handle(pipe: NamedPipeServer, ctx: Arc<Ctx>) -> Result<(), String> {
    let image = security::client_image_name(&pipe).unwrap_or_else(|e| format!("<unknown: {e}>"));
    let exe = image.rsplit('\\').next().unwrap_or(&image).to_ascii_lowercase();
    let permitted = ctx.allow_any_client || ALLOWED_CLIENTS.contains(&exe.as_str());

    let (r, mut w) = tokio::io::split(pipe);
    let mut lines = BufReader::new(r).lines();
    if !permitted {
        let msg = json!({"id": null, "ok": false, "error": format!("client process {exe} is not allowed")});
        let _ = w.write_all(format!("{msg}\n").as_bytes()).await;
        return Err(format!("rejected client {image}"));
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
        "hello" => Ok(json!({ "agent": concat!("drm-agent ", env!("CARGO_PKG_VERSION")), "deviceId": ctx.api.device_id })),
        "pending" => clip::pending(&ctx.api, &str_field("targetApp")?).await,
        "redeem" => {
            let pkg = clip::redeem(&ctx.api, &str_field("grantId")?).await?;
            serde_json::to_value(pkg).map_err(|e| e.to_string())
        }
        "open" => {
            let pkg: ClipPackage = serde_json::from_value(req.get("package").cloned().ok_or("package is required")?)
                .map_err(|e| format!("package: {e}"))?;
            let opened = clip::open(&ctx.api, &ctx.state, &pkg).await?;
            serde_json::to_value(opened).map_err(|e| e.to_string())
        }
        "close" => {
            clip::close(&ctx.state, &str_field("licenseId")?);
            Ok(json!({}))
        }
        other => Err(format!("unknown op '{other}'")),
    }
}

mod security {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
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

    /// SECURITY_ATTRIBUTES whose DACL is protected (no inheritance) and
    /// grants GENERIC_ALL to the current user's SID and SYSTEM only.
    pub struct OwnerOnly {
        sd: PSECURITY_DESCRIPTOR,
    }

    unsafe impl Send for OwnerOnly {}
    unsafe impl Sync for OwnerOnly {}

    impl OwnerOnly {
        pub fn new() -> windows::core::Result<Self> {
            let sid = current_user_sid()?;
            let sddl: Vec<u16> = format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)\0").encode_utf16().collect();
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

    impl Drop for OwnerOnly {
        fn drop(&mut self) {
            unsafe {
                let _ = LocalFree(Some(HLOCAL(self.sd.0)));
            }
        }
    }

    fn current_user_sid() -> windows::core::Result<String> {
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

    pub fn client_image_name(pipe: &NamedPipeServer) -> Result<String, String> {
        unsafe {
            let mut pid = 0u32;
            GetNamedPipeClientProcessId(HANDLE(pipe.as_raw_handle()), &mut pid).map_err(|e| e.to_string())?;
            let proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).map_err(|e| e.to_string())?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let res = QueryFullProcessImageNameW(proc, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
            let _ = CloseHandle(proc);
            res.map_err(|e| e.to_string())?;
            Ok(String::from_utf16_lossy(&buf[..len as usize]))
        }
    }
}
