//! Named-pipe API for the Office add-in (plan.md §1/§7: "VSTO add-in ...
//! talks to rudrm-agent over a named pipe. All crypto and leases stay in the
//! agent.").
//!
//! Pipe: `\\.\pipe\rudrm-agent.<USERNAME>` - one per logged-on user, run by
//! that user's own `pipe-server` process (the device key is elsewhere, in the
//! device service). Protocol: newline-delimited JSON, one request per line, one
//! response per line, any number of requests per connection:
//!
//!   -> {"id":1,"op":"hello"}
//!   <- {"id":1,"ok":true,"result":{"agent":"rudrm-agent 0.1.0","deviceId":"...","user":"alice@rudrm.test"}}
//!   -> {"id":2,"op":"pending","targetApp":"word"}
//!   -> {"id":3,"op":"redeem","grantId":"..."}          result: ClipPackage
//!   -> {"id":4,"op":"open","package":{...ClipPackage},"pageMarks":true} result: OpenedClip
//!   -> {"id":5,"op":"close","licenseId":"..."}
//!   -> {"id":6,"op":"read","ref":"..."}                result: ClipPackage (Outlook)
//!   -> {"id":7,"op":"submit","title":"...","html":"...","page":{...},"externalRef":"word:..."}
//!      result: {"id","url","existing"}: a held item with no recipients (submit.rs)
//!   <- {"id":n,"ok":false,"error":"..."}               on any failure
//!
//! Access control, in order:
//! 1. The pipe's DACL grants access only to the current user's SID and
//!    SYSTEM - no Everyone/anonymous read, unlike a default pipe DACL.
//! 2. Remote (SMB) clients are rejected outright.
//! 3. The connecting process must be Word, PowerPoint or Outlook, signed by
//!    Microsoft (authenticode.rs), unless started with --allow-any-client (manual testing only).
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
use crate::{submit, user_cert, user_setting};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

/// The longest request line: a document with its pictures (`submit`).
const MAX_LINE_BYTES: u64 = 60 * 1024 * 1024;

/// This user's pipe name: `\\.\pipe\rudrm-agent.<USERNAME>`, one per
/// logged-on user. `\\.\` is local-machine only, so there is no network
/// surface and remote clients are impossible by construction.
/// Falls back to `unknown` if `USERNAME` is unset.
///
/// Called by: serve(), and pipe_call() in main.rs. The add-ins build the same name themselves.
pub fn pipe_name() -> String {
    let user = std::env::var("USERNAME").unwrap_or_else(|_| "unknown".into());
    format!(r"\\.\pipe\rudrm-agent.{user}")
}

/// What the pipe server needs to build a client for any person: server, CA bundle and signer.
/// Fixed for the life of the server; the person can still change, through the registered user,
/// unless `pinned` is set.
///
/// Filled in by the `pipe-server` command in main.rs.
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

/// dispatch() is called directly, without a pipe or a server. One test needs the test PKI
/// (pki/out).
#[cfg(test)]
mod tests {
    use super::*;
    use crate::signer::{DeviceSignature, DeviceSigner, FileSigner};

    /// A signer with no key, for tests that never check a signature.
    struct StubSigner;
    /// Called by: dispatch(), in the tests below.
    impl DeviceSigner for StubSigner {
        /// A made-up device id.
        ///
        /// Called by: dispatch(), for `hello`.
        fn device_id(&self) -> &str {
            "dev-stub"
        }
        /// Three bytes that are no signature.
        ///
        /// Called by: nothing here yet; the trait requires it.
        fn sign(&self, _nonce: &str, _purpose: &str) -> Result<DeviceSignature, String> {
            Ok(DeviceSignature { signature: vec![1, 2, 3], tpm_signature: None, quote: None })
        }
    }

    /// The state of a pipe server that acts for `identity`.
    ///
    /// Called by: the tests below.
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

    /// The add-ins compute the same name, so it may not change.
    #[test]
    fn pipe_name_uses_username_env() {
        // Pinned behavior: \\.\pipe\rudrm-agent.<USERNAME> (add-ins address it
        // by this name; agent/src/../office-addin mirrors it).
        let name = pipe_name();
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "unknown".into());
        assert_eq!(name, format!(r"\\.\pipe\rudrm-agent.{user}"));
        assert!(name.starts_with(r"\\.\pipe\rudrm-agent."));
    }

    /// `hello` answers before any certificate is chosen.
    #[tokio::test]
    async fn hello_reports_device_and_identity_even_without_a_person() {
        let ctx = ctx_with(Identity::default());
        let v = dispatch(&ctx, &json!({"op": "hello"})).await.unwrap();
        assert_eq!(v["deviceId"], "dev-stub");
        assert!(v["agent"].as_str().unwrap().starts_with("rudrm-agent "));
        assert_eq!(v["user"], Value::Null);
        assert_eq!(v["userError"], Value::Null);
    }

    /// The reason there is no person is reported, not thrown.
    #[tokio::test]
    async fn hello_surfaces_identity_error() {
        let mut id = Identity::default();
        id.error = Some("no certificate for anyone".into());
        let ctx = ctx_with(id);
        let v = dispatch(&ctx, &json!({"op": "hello"})).await.unwrap();
        assert_eq!(v["userError"], "no certificate for anyone");
    }

    /// Anything that acts for a person fails with that person's own error.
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

    /// Bad requests are refused before the server is contacted.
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

    /// Serves one connection of a pipe with handle(), sends `lines`, and gives back what came
    /// back and how handle() ended.
    async fn over_a_pipe(tag: &str, allow_any_client: bool, lines: &[&str]) -> (Vec<Value>, Result<(), String>) {
        use tokio::net::windows::named_pipe::{ClientOptions, ServerOptions};
        let name = format!(r"\\.\pipe\rudrm-agent-test-{tag}-{}", std::process::id());
        let server = security::PipeSd::owner_only().unwrap().create(&mut ServerOptions::new(), &name).unwrap();
        let mut ctx = ctx_with(Identity::default());
        ctx.allow_any_client = allow_any_client;
        let served = tokio::spawn(async move {
            server.connect().await.map_err(|e| e.to_string())?;
            handle(server, Arc::new(ctx)).await
        });
        let (r, mut w) = tokio::io::split(ClientOptions::new().open(&name).unwrap());
        let mut replies = BufReader::new(r).lines();
        let mut got = Vec::new();
        for line in lines {
            w.write_all(format!("{line}\n").as_bytes()).await.unwrap();
            // A blank line is skipped, not answered.
            if !line.trim().is_empty() {
                got.push(serde_json::from_str(&replies.next_line().await.unwrap().unwrap()).unwrap());
            }
        }
        drop(w);
        drop(replies);
        (got, served.await.unwrap())
    }

    /// One JSON reply a line, carrying the request's id; bad input doesn't end the connection.
    #[tokio::test]
    async fn requests_are_answered_line_by_line_with_their_ids() {
        let (got, _) = over_a_pipe(
            "lines",
            true,
            &[r#"{"id":7,"op":"hello"}"#, "", "not json", r#"{"id":8,"op":"pending","targetApp":"word"}"#, r#"{"op":"hello"}"#],
        )
        .await;
        assert_eq!(got[0]["id"], 7);
        assert_eq!(got[0]["ok"], true);
        assert_eq!(got[0]["result"]["deviceId"], "dev-stub");
        assert_eq!(got[1]["ok"], false);
        assert!(got[1]["error"].as_str().unwrap().starts_with("bad JSON:"), "{}", got[1]);
        assert_eq!(got[2]["id"], 8);
        assert!(got[2]["error"].as_str().unwrap().contains("still choosing"), "{}", got[2]);
        assert_eq!(got[3]["id"], Value::Null);
        assert_eq!(got[3]["ok"], true);
    }

    /// A program that isn't Office is told so, with no reason, and served nothing.
    #[tokio::test]
    async fn a_client_that_is_not_office_is_refused() {
        let (got, ended) = over_a_pipe("refused", false, &[r#"{"id":1,"op":"hello"}"#]).await;
        assert_eq!(got[0]["ok"], false);
        assert_eq!(got[0]["id"], Value::Null);
        assert!(got[0]["error"].as_str().unwrap().ends_with("is not allowed"), "{}", got[0]);
        assert!(got[0].get("result").is_none());
        assert!(ended.unwrap_err().starts_with("rejected client"));
    }
}

/// The person the agent currently acts for. Swapped whole when the
/// registered user changes; a new person starts with an empty lease chain.
// The part that changes: the HTTPS client for the current person (or why there
// is none).
#[derive(Default)]
struct Identity {
    /// The HTTPS client that presents this person's certificate.
    api: Option<Arc<DeviceApi>>,
    /// This person's lease chain (clip.rs).
    state: Arc<ClipState>,
    /// Who it is.
    email: Option<String>,
    /// Why there is nobody to act for.
    error: Option<String>,
}

// Shared by all tasks (via Arc). `RwLock`: many readers or one writer.
// `Notify` is a "wake up now" signal, like a condition variable.
/// The pipe server's state, shared by its tasks.
struct Ctx {
    /// What the server was started with.
    settings: Settings,
    /// The current person.
    identity: RwLock<Identity>,
    allow_any_client: bool,
    /// Rung by the tray, so that follow_identity() looks again at once.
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
/// Skip the check of the client program (testing only).
///
/// Called by: the `pipe-server` command in main.rs.
///
/// # Errors
/// `Err` if hardening or pipe creation fails, or the pipe serve loop ends
/// with an error.
pub async fn serve(settings: Settings, allow_any_client: bool, tray: bool) -> Result<(), String> {
    // The person's lease keys pass through this process.
    // (see harden.rs)
    crate::harden::restrict_module_loading()?;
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
///
/// Called by: follow_identity(). `apis` is never empty.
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
///
/// Called by: serve(), as a background task.
async fn follow_identity(ctx: Arc<Ctx>, status: Arc<Mutex<TrayStatus>>, tray: Option<Tray>) {
    // Whose certificates count: this deployment's CA, from the bundle this
    // server was configured with (read once, not on every 2-second poll).
    let issuers = user_cert::trusted_issuer_cns(Some(&ctx.settings.ca_bundle));
    // The fingerprint of the certificate in use, to notice a newer one.
    let mut seen = None;
    loop {
        let pinned = ctx.settings.pinned.clone();
        let issuers_look = issuers.clone();
        // The certificate store calls block, so they run on a worker thread. The result
        // is (all usable emails, the chosen one or why not).
        let looked = tokio::task::spawn_blocking(move || {
            let usable = user_cert::list(&issuers_look);
            // Each of the three can fail on its own: list the certificates, choose a person, find
            // that person's newest certificate.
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
/// Checks who connected, then answers request lines until the client hangs up.
///
/// Called by: serve(), in a task of its own.
///
/// # Errors
/// `Err` if the client is refused or the connection breaks; that ends only this connection.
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
    let mut lines = BufReader::new(r);
    // Tell the client that it is refused, but keep the reason for our own log.
    if let Err(why) = checked {
        let msg = json!({"id": null, "ok": false, "error": format!("client process {exe} is not allowed")});
        let _ = w.write_all(format!("{msg}\n").as_bytes()).await;
        return Err(format!("rejected client {image}: {why}"));
    }

    // One iteration per request line, until the client disconnects.
    loop {
        let mut bytes = Vec::new();
        // `take` bounds what a line can make us hold.
        let read = (&mut lines).take(MAX_LINE_BYTES + 1).read_until(b'\n', &mut bytes).await.map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        if bytes.len() as u64 > MAX_LINE_BYTES {
            let msg = json!({"id": null, "ok": false, "error": "the request is too large"});
            let _ = w.write_all(format!("{msg}\n").as_bytes()).await;
            return Err("a request line was too long".into());
        }
        let line = String::from_utf8(bytes).map_err(|e| e.to_string())?;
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
/// Runs one request and returns its `result`.
///
/// Called by: handle(), and the tests above.
///
/// # Errors
/// The `Err` text is what the add-in gets as `error`.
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
            let opened = clip::open(&api, &state, &pkg, req.get("pageMarks").and_then(Value::as_bool).unwrap_or(false)).await?;
            serde_json::to_value(opened).map_err(|e| e.to_string())
        }
        "submit" => submit::submit(&api, &ctx.settings.server, req).await,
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
/// Windows permissions and process lookups for named pipes.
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

    /// A security descriptor to create pipes with. Owns the memory Windows allocated for it;
    /// `Drop` below frees it (RAII).
    pub struct PipeSd {
        /// Points to the descriptor, which is never changed.
        sd: PSECURITY_DESCRIPTOR,
    }

    // Raw pointers are not thread-safe by default; these two lines are the author's
    // promise that this one is (it is never modified).
    // SAFETY: see above; the memory belongs to this object and is only read.
    unsafe impl Send for PipeSd {}
    // SAFETY: as above.
    unsafe impl Sync for PipeSd {}

    /// Building a descriptor, and pipes with it.
    impl PipeSd {
        /// DACL protected (no inheritance), GENERIC_ALL for the current user's
        /// SID and SYSTEM only.
        ///
        /// Called by: serve() in this file.
        ///
        /// # Errors
        /// `Err` if the current user can't be read.
        pub fn owner_only() -> windows::core::Result<Self> {
            let sid = current_user_sid()?;
            Self::from_sddl(&format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)"))
        }

        /// Builds a descriptor from an SDDL string.
        ///
        /// Called by: owner_only(), pipe_security() in device_service.rs, and tests.
        ///
        /// # Errors
        /// `Err` if the SDDL does not parse.
        pub fn from_sddl(sddl: &str) -> windows::core::Result<Self> {
            // To NUL-terminated UTF-16.
            let sddl: Vec<u16> = sddl.encode_utf16().chain([0]).collect();
            let mut sd = PSECURITY_DESCRIPTOR::default();
            // SAFETY: the text is NUL-terminated and outlives the call; `sd` is a local it fills
            // in.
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
        /// Called by: serve() here and in device_service.rs, and tests in service_signer.rs.
        ///
        /// # Errors
        /// `Err` (io) if the pipe cannot be created.
        pub fn create(&self, opts: &mut ServerOptions, name: &str) -> std::io::Result<NamedPipeServer> {
            let mut sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: self.sd.0,
                bInheritHandle: false.into(),
            };
            // SAFETY: `sa` is a valid structure that outlives the call, and it points to a
            // descriptor this object owns.
            unsafe { opts.create_with_security_attributes_raw(name, &mut sa as *mut _ as *mut c_void) }
        }
    }

    /// Frees the descriptor.
    impl Drop for PipeSd {
        /// Called by: Rust, when a `PipeSd` goes out of scope.
        fn drop(&mut self) {
            // SAFETY: the memory came from Windows' LocalAlloc and is freed only here.
            unsafe {
                let _ = LocalFree(Some(HLOCAL(self.sd.0)));
            }
        }
    }

    /// The current process's user SID as `S-1-5-...` text, for building DACLs.
    ///
    /// Called by: owner_only(), pipe_security() in device_service.rs, descriptor() in harden.rs,
    /// and tests.
    ///
    /// # Errors
    /// `Err` if the token or SID cannot be read or converted.
    // From the process token (Windows' record of who a process runs as): ask the size, fetch,
    // convert to text, free. `&*(ptr as *const TOKEN_USER)` is a reinterpret_cast of the buffer.
    pub fn current_user_sid() -> windows::core::Result<String> {
        // SAFETY: `buf` has the size Windows asked for and outlives `user`, which points into it.
        // The token is closed once and the text `s` freed once, after it was copied.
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

    /// The image path (.exe file) of the process on the other end of `pipe`, for the check that
    /// it is an Office program.
    ///
    /// Called by: handle().
    ///
    /// # Errors
    /// `Err` if the client pid or its image path cannot be obtained.
    pub fn client_image_path(pipe: &NamedPipeServer) -> Result<PathBuf, String> {
        // SAFETY: the pipe handle is open while `pipe` is borrowed; `proc` is closed once, after
        // its last use.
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
    ///
    /// Called by: client_image_path(), and client_process() in device_service.rs.
    ///
    /// # Errors
    /// `Err` if the process can't be asked.
    pub fn image_path(proc: HANDLE) -> Result<PathBuf, String> {
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        // SAFETY: `len` holds the buffer's size, and afterwards the length of the path written
        // into it.
        unsafe { QueryFullProcessImageNameW(proc, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len) }
            .map_err(|e| e.to_string())?;
        Ok(PathBuf::from(String::from_utf16_lossy(&buf[..len as usize])))
    }
}
