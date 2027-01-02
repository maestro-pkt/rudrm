//! The device signing service: the only process that holds the device key.
//!
//! Installed as the SYSTEM service `RudrmDevice`, it serves
//! `\\.\pipe\rudrm-device` to the per-user helpers: one JSON line per request.
//!
//!   -> {"op":"hello"}
//!   <- {"ok":true,"deviceId":"<uuid>","tpm":false}
//!   -> {"op":"sign","nonce":"..","purpose":".."}
//!   <- {"ok":true,"signature":"<b64>","tpmSignature":"<b64>"|null,"quote":{..}|null}
//!   <- {"ok":false,"error":"..."}
//!
//! It never hands out the key, and it signs only for the installed
//! `rudrm-agent.exe` (the same file as the service) running as `viewer` or
//! `pipe-server`, and only the purposes that role uses ([`purpose_allowed`]).
//!
//! Honest limit: code running as the same user can start the installed exe
//! and inject into it. This keeps the key from being copied, not from being
//! used by the signed-in user's own malware.

// Sections of this file:
//   who is calling, and what may they sign   (caller_role, purpose_allowed)
//   the key itself                           (EnrolledSigner, load_signer)
//   the pipe server                          (serve, handle, answer)
//   Windows service boilerplate              (bottom)
// Terms: a Windows "service" is a background program (a daemon) started by the service control
// manager (SCM). SYSTEM is the account it runs as, with more rights than any user. A named pipe
// is a local socket.
// The design: even a helper of ours may only get signatures for the few message
// shapes its job needs.
use crate::config::AgentConfig;
use crate::device_api::signing_input;
use crate::attestation::{Attestor, AK_KEY};
use crate::device_key::DeviceKey;
use crate::signer::{DeviceSignature, DeviceSigner};
use crate::tpm::TpmKey;
use crate::viewer::valid_content_id as valid_uuid;
use base64::Engine;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

/// The device pipe the helpers reach the service on. `\\.\pipe\` is
/// local-machine only, so remote clients are impossible by construction.
pub const DEVICE_PIPE: &str = r"\\.\pipe\rudrm-device";

/// Longest request line (a sign request is about 300 bytes).
const MAX_LINE: u64 = 4096;

// Which kind of helper is calling.
#[derive(Clone, Copy, Debug, PartialEq)]
/// Which installed helper (if any) is calling: only the same exe run as
/// `viewer` or `pipe-server` may ask for signatures.
pub enum CallerRole {
    /// The installed exe run as `viewer` (protected viewer).
    Viewer,
    /// The installed exe run as `pipe-server` (Office clips) — not with
    /// `--allow-any-client`, which would let any process drive it.
    PipeServer,
    /// Anything else: not this exe, or neither helper. Refused.
    Other,
}

/// The client must be this same executable; its first argument says which
/// helper it is.
///
/// Called by: client_role(), for each new connection.
pub fn caller_role(image: &Path, own_exe: &Path, command_line: &str) -> CallerRole {
    // Normalize both paths (resolve links, lower-case) before comparing.
    let canonical = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()).to_string_lossy().to_lowercase();
    if canonical(image) != canonical(own_exe) {
        return CallerRole::Other;
    }
    let args = split_command_line(command_line);
    // argv[1] is the subcommand.
    match args.get(1).map(String::as_str) {
        Some("viewer") => CallerRole::Viewer,
        // With --allow-any-client, any process could drive this pipe server.
        Some("pipe-server") if !args.iter().any(|a| a.starts_with("--allow-any-client")) => CallerRole::PipeServer,
        _ => CallerRole::Other,
    }
}

/// Nonces are base64url, 16 to 128 characters, so no newline can smuggle a
/// second line (a second action) into the signed bytes.
///
/// Called by: answer(), and purpose_allowed() for digests (the same alphabet).
pub fn valid_nonce(n: &str) -> bool {
    (16..=128).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A clip reference from an email: `<uuid>:whole` or `<uuid>:<range>`, with `v<n>:`
/// after the id once the item has been replaced
/// (server/utils/clip-ref.ts, which does the full parse).
///
/// Called by: purpose_allowed().
fn valid_clip_ref(r: &str) -> bool {
    r.split_once(':').is_some_and(|(id, rest)| {
        let (version_ok, range) = match rest.split_once(':') {
            Some((v, range)) => (
                v.strip_prefix('v').is_some_and(|n| {
                    !n.is_empty() && n.len() <= 9 && n.bytes().all(|b| b.is_ascii_digit())
                }),
                range,
            ),
            None => (true, rest),
        };
        valid_uuid(id) && version_ok && (range == "whole" || (range.contains('-') && range.len() <= 40 && range.bytes().all(|b| b.is_ascii_digit() || b == b'+' || b == b'-')))
    })
}

/// What each helper may have signed. Every line is checked and the number of
/// lines is exact, so a purpose can't carry a second action.
///
/// Called by: answer(), before anything is signed.
pub fn purpose_allowed(role: CallerRole, purpose: &str) -> bool {
    // A SHA-256 in base64url is 43 characters.
    let digest = |d: &str| d.len() == 43 && valid_nonce(d);
    let lines: Vec<&str> = purpose.split('\n').collect();
    // Match on the PAIR (role, list of lines). `["tier-e-lease", id, d]` matches only
    // a list of exactly three whose first item is that string, naming the other two.
    // Anything not listed is refused.
    match (role, lines.as_slice()) {
        (CallerRole::Viewer, [""]) => true,
        (CallerRole::Viewer, ["tier-e-lease", id, d]) => valid_uuid(id) && digest(d),
        (CallerRole::PipeServer, ["clip-pending", app]) => matches!(*app, "word" | "ppt"),
        (CallerRole::PipeServer, ["clip-redeem", id]) => valid_uuid(id),
        (CallerRole::PipeServer, ["clip-read", r]) => valid_clip_ref(r),
        (CallerRole::PipeServer, ["clip-lease", id, d]) => valid_uuid(id) && digest(d),
        _ => false,
    }
}

/// SYSTEM and this service's own account: everything. Signed-in users: read
/// and write, but not FILE_CREATE_PIPE_INSTANCE (0x4), so they can't add an
/// instance of the pipe and answer in the service's place.
///
/// Called by: serve().
///
/// # Errors
/// `Err` if the current account can't be read or the descriptor can't be built.
fn pipe_security() -> Result<security::PipeSd, String> {
    let own = security::current_user_sid().map_err(|e| e.to_string())?;
    // SDDL, the text form of a permission list. D:P = a list that inherits nothing; each
    // (A;;rights;;;who) allows something. GA = everything, SY = SYSTEM, IU = users signed in at
    // this PC.
    security::PipeSd::from_sddl(&format!("D:P(A;;GA;;;SY)(A;;0x12019b;;;IU)(A;;GA;;;{own})"))
        .map_err(|e| format!("pipe security descriptor: {e}"))
}

/// Name of the TPM's ECDSA P-256 signing key. This and the names below are the parts of the
/// enrolled key; `enroll.rs` makes them.
pub const SIGN_KEY: &str = "RUDRM-Device-Sign";
/// Name of the TPM RSA-2048 sealing key: encrypts the ML-DSA seed at rest.
pub const SEAL_KEY: &str = "RUDRM-Device-Seal";
/// File holding the TPM-sealed ML-DSA seed, next to `device.json`.
pub const SEED_FILE: &str = "seed.sealed";
/// The same seed on a machine without a TPM 2.0, encrypted by Windows for SYSTEM.
pub const SOFTWARE_SEED_FILE: &str = "seed.dpapi";
/// File holding `{"deviceId": ...}` once the server has enrolled this machine.
pub const ID_FILE: &str = "device.json";

// The production implementation of DeviceSigner: both halves of the key.
/// The enrolled device key: ML-DSA-87 unsealed once and kept in memory, plus the
/// ECDSA P-256 key that signs beside it and never leaves the TPM. A machine
/// without a TPM 2.0 has only the first.
pub struct EnrolledSigner {
    /// The id the server gave this machine.
    device_id: String,
    /// The ML-DSA half.
    key: DeviceKey,
    /// The TPM half, if there is one.
    tpm: Option<TpmKey>,
    /// None without a TPM, or on a TPM that can't make an attestation key; proofs then carry no quote.
    attestor: Option<Attestor>,
}

/// Loading the key.
impl EnrolledSigner {
    /// Loads the enrolled key from the data directory. Refuses anything a user could have
    /// planted: the directory, its parent and the key files must be owned by SYSTEM or
    /// Administrators. Then the seed is opened, by the TPM or, without one, by Windows
    /// (enroll.rs).
    ///
    /// Called by: load_signer() at the service's start, and adopt() in enroll_client.rs once the
    /// server has enrolled the machine.
    ///
    /// # Errors
    /// `Err` if ownership checks fail, files are missing or malformed, or the seed can't be
    /// opened.
    pub fn load(dir: &Path) -> Result<Self, String> {
        let (key, tpm) = crate::enroll::load_keys(dir)?;
        // Checked before it is read, like the seed.
        if dir.join(ID_FILE).exists() {
            crate::enroll::system_owned(&dir.join(ID_FILE))?;
        }
        // `.ok()`: a TPM that can't do attestation still signs, only without a quote.
        let attestor = tpm.as_ref().and_then(|_| Attestor::open(AK_KEY, SIGN_KEY, true).ok());
        Ok(Self { device_id: read_device_id(dir)?, key, tpm, attestor })
    }
}

/// Called by: answer(), through the DeviceSigner trait (signer.rs); boot reports use it too.
impl DeviceSigner for EnrolledSigner {
    /// The id from `device.json`.
    ///
    /// Called by: answer(), for `hello`.
    fn device_id(&self) -> &str {
        &self.device_id
    }
    /// Whether there is a TPM half.
    ///
    /// Called by: answer(), for `hello`, and boot_loop() in enroll_client.rs.
    fn has_tpm(&self) -> bool {
        self.tpm.is_some()
    }
    /// Signs the same bytes with each key this machine has. A failing TPM signature is an error;
    /// a failing quote is only left out.
    ///
    /// Called by: signer::sign(), from answer() and report_boot() (enroll_client.rs).
    fn sign(&self, nonce: &str, purpose: &str) -> Result<DeviceSignature, String> {
        let input = signing_input(nonce, purpose);
        Ok(DeviceSignature {
            signature: self.key.sign(input.as_bytes()),
            // `transpose` turns "maybe a Result" into "a Result of maybe", so `?` can report the
            // error.
            tpm_signature: self.tpm.as_ref().map(|t| t.sign_sha256_p1363(input.as_bytes())).transpose()?.map(|s| s.to_vec()),
            quote: self.attestor.as_ref().and_then(|a| a.quote(input.as_bytes()).ok()),
        })
    }
}

// The id recorded when the server enrolled this machine (enroll_client.rs).
/// Reads the enrolled device id from `<dir>/device.json`.
///
/// Called by: EnrolledSigner::load(), and adopt() in enroll_client.rs.
///
/// # Errors
/// `Err` if the file is missing (not enrolled yet) or has no `deviceId`.
pub(crate) fn read_device_id(dir: &Path) -> Result<String, String> {
    let text = std::fs::read_to_string(dir.join(ID_FILE))
        .map_err(|_| "no device ID yet: the server has not given this machine one".to_string())?;
    serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| v.get("deviceId").and_then(Value::as_str).map(str::to_string))
        .ok_or_else(|| format!("{ID_FILE} has no deviceId"))
}

// Where the key should come from.
#[derive(Debug, PartialEq)]
/// Where the device key should come from for this machine.
pub enum SignerSource {
    /// The key the service made, in the data directory.
    Enrolled,
    /// Developer machine: a key file from the config, no sealed seed.
    File,
    /// Nothing yet: the service is still enrolling this machine.
    None,
}

/// An enrolled machine uses the key its service made and nothing else.
///
/// Called by: load_signer().
pub fn signer_source(dir: &Path, device_key: Option<&Path>) -> SignerSource {
    if dir.join(SEED_FILE).exists() || dir.join(SOFTWARE_SEED_FILE).exists() {
        SignerSource::Enrolled
    } else if device_key.is_some() {
        SignerSource::File
    } else {
        SignerSource::None
    }
}

/// The key the service holds. Never the service itself (which is what
/// `signer_from_config` falls back to in the helpers). `cfg` may be absent:
/// an enrolled key needs no settings.
///
/// Called by: service_body(), and the `device-service --console` command (main.rs).
///
/// # Errors
/// `Err` if there is no key yet, or the one there can't be loaded.
pub fn load_signer(cfg: Option<AgentConfig>, dir: &Path) -> Result<Arc<dyn DeviceSigner>, String> {
    match (signer_source(dir, cfg.as_ref().and_then(|c| c.device_key.as_deref())), cfg) {
        (SignerSource::Enrolled, _) => Ok(Arc::new(EnrolledSigner::load(dir)?)),
        (SignerSource::File, Some(cfg)) => crate::signer::signer_from_config(&cfg),
        _ => Err("no device key yet: the service is still enrolling this machine (it has made no device key and no DeviceKey file is set)".into()),
    }
}

/// The key, or the reason there is none. The service runs either way, so an unenrolled machine
/// answers `hello` with why, instead of not answering. (`type` only gives a long type a shorter
/// name.)
pub type Signer = Result<Arc<dyn DeviceSigner>, String>;

/// The signer the pipe answers with. The enrollment loop (enroll_client.rs) fills it
/// in once the server has enrolled this machine; each new connection sees the
/// current value.
pub type SharedSigner = Arc<std::sync::RwLock<Signer>>;

/// Puts a `Signer` behind the shared lock the pipe answers with; the enrollment
/// loop later stores the real key in the same cell.
///
/// Called by: service_body(), and the `device-service --console` command (main.rs).
pub fn shared(signer: Signer) -> SharedSigner {
    Arc::new(std::sync::RwLock::new(signer))
}

/// Serves `pipe_name` until it fails. `test_callers` treats this executable as
/// a pipe server whatever its command line (tests only).
///
/// Called by: service_body(), the `device-service --console` command (main.rs), and tests.
///
/// # Errors
/// `Err` if the pipe can't be created, usually because the name is already taken, or accepting a
/// client fails.
pub async fn serve(pipe_name: &str, signer: SharedSigner, test_callers: bool) -> Result<(), String> {
    if test_callers && !(cfg!(test) || crate::viewer::test_automation_enabled()) {
        return Err("test callers need a debug build and HKCU\\Software\\RUDRM\\EnableTestAutomation = 1".into());
    }
    let sd = pipe_security()?;
    let own_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut opts = ServerOptions::new();
    opts.reject_remote_clients(true);
    let mut first = opts.clone();
    // Fail if the name already exists: then another program is posing as this service.
    first.first_pipe_instance(true);
    let mut server = sd
        .create(&mut first, pipe_name)
        .map_err(|e| format!("creating {pipe_name} (already running, or squatted?): {e}"))?;
    // Same accept loop as pipe.rs. The caller is identified while the connection is
    // fresh, then served in its own task.
    loop {
        server.connect().await.map_err(|e| format!("accepting a client: {e}"))?;
        let connected = server;
        server = sd.create(&mut opts, pipe_name).map_err(|e| format!("creating the next pipe instance: {e}"))?;
        let role = client_role(&connected, &own_exe, test_callers);
        // A poisoned lock only means a writer panicked; the value inside is still a whole Signer.
        let signer = signer.read().unwrap_or_else(|e| e.into_inner()).clone();
        tokio::spawn(async move {
            if let Err(e) = handle(connected, signer, role).await {
                eprintln!("rudrm-agent device-service: client: {e}");
            }
        });
    }
}

/// Which helper is on the other end of `pipe`.
///
/// Called by: serve(), for each new connection.
fn client_role(pipe: &NamedPipeServer, own_exe: &Path, test_callers: bool) -> CallerRole {
    // If we can't tell who it is, it gets no rights.
    let Ok((image, command_line)) = client_process(pipe) else { return CallerRole::Other };
    match caller_role(&image, own_exe, &command_line) {
        CallerRole::Other if test_callers && image == own_exe => CallerRole::PipeServer,
        role => role,
    }
}

// Read request lines. `take(MAX_LINE)` caps a line's length so a client can't make
// the service allocate without limit.
/// Serves one connection until the client hangs up.
///
/// Called by: serve(), in a task of its own.
///
/// # Errors
/// `Err` if the connection breaks or a line is too long; that ends only this connection.
async fn handle(pipe: NamedPipeServer, signer: Signer, role: CallerRole) -> Result<(), String> {
    let (r, mut w) = tokio::io::split(pipe);
    let mut reader = BufReader::new(r);
    loop {
        let mut line = String::new();
        let n = (&mut reader).take(MAX_LINE).read_line(&mut line).await.map_err(|e| e.to_string())?;
        // 0 bytes = the client closed its end.
        if n == 0 {
            return Ok(());
        }
        if !line.ends_with('\n') {
            return Err("request too long, or cut off".into());
        }
        let response = match answer(&line, signer.clone(), role).await {
            Ok(v) => v,
            Err(error) => json!({"ok": false, "error": error}),
        };
        w.write_all(format!("{response}\n").as_bytes()).await.map_err(|e| e.to_string())?;
        w.flush().await.map_err(|e| e.to_string())?;
    }
}

/// What a caller is told while the service has no signer yet: why, in plain
/// terms, and what happens next. Approval is pull-based — the server cannot
/// reach this PC, so the PC picks the answer up at its next check
/// (`enroll_client::PENDING_RECHECK`) with no restart; restarting the service
/// checks immediately. The lead sentence is the state the service itself
/// recorded (`enroll_client::read_state_text`): pending approval with its code,
/// rejected, or the last error — never the raw stored error alone, which
/// reads as a permanent refusal and names internals (`DeviceKey`, device IDs).
///
/// Called by: answer().
fn not_enrolled_message() -> String {
    let mins = crate::enroll_client::PENDING_RECHECK.as_secs() / 60;
    format!(
        "This PC hasn't been approved to open protected items yet. Its status is: {}.\n\nAn administrator approves it in Admin → Devices (on the server) using the code shown for this PC — the tray menu shows it too.\n\nOnce approved, this PC notices on its own within {mins} minutes and can open items (restarting the RudrmDevice service makes it check now).",
        crate::enroll_client::read_state_text()
    )
}

// Validate, check the role may sign that purpose, sign.
/// Answers one request line.
///
/// Called by: handle().
///
/// # Errors
/// The `Err` text is what the caller gets as `error`.
async fn answer(line: &str, signer: Signer, role: CallerRole) -> Result<Value, String> {
    let req: Value = serde_json::from_str(line).map_err(|e| format!("bad JSON: {e}"))?;
    let field = |name: &str| req.get(name).and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("{name} is required"));
    let signer = signer.map_err(|_| not_enrolled_message())?;
    match req.get("op").and_then(Value::as_str) {
        Some("hello") => Ok(json!({"ok": true, "deviceId": signer.device_id(), "tpm": signer.has_tpm()})),
        Some("sign") => {
            let (nonce, purpose) = (field("nonce")?, field("purpose")?);
            if !valid_nonce(&nonce) {
                return Err("bad nonce".into());
            }
            if !purpose_allowed(role, &purpose) {
                return Err("this program may not use the device key for that".into());
            }
            let signed = crate::signer::sign(signer, nonce, purpose).await?;
            let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
            Ok(json!({"ok": true, "signature": b64(&signed.signature), "tpmSignature": signed.tpm_signature.as_deref().map(b64), "quote": signed.quote}))
        }
        _ => Err("unknown op".into()),
    }
}

/// The client's executable and command line.
///
/// Called by: client_role().
///
/// # Errors
/// `Err` if the client has gone, or Windows won't let us look at it.
fn client_process(pipe: &NamedPipeServer) -> Result<(PathBuf, String), String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Wdk::System::Threading::{NtQueryInformationProcess, PROCESSINFOCLASS};
    use windows::Win32::Foundation::{CloseHandle, HANDLE, UNICODE_STRING};
    use windows::Win32::System::Pipes::GetNamedPipeClientProcessId;
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // NtQueryInformationProcess is a low-level (ntdll) call; class 60 returns the
    // command line of another process.
    /// ProcessCommandLineInformation, which the `windows` crate has no name for.
    const PROCESS_COMMAND_LINE_INFORMATION: PROCESSINFOCLASS = PROCESSINFOCLASS(60);

    // SAFETY: the pipe handle is open for as long as `pipe` is borrowed; `proc` is closed once,
    // at the end. The buffer is large enough for the longest command line (65534 bytes plus the
    // header), and Windows sets `Buffer` to point into it.
    unsafe {
        let mut pid = 0u32;
        GetNamedPipeClientProcessId(HANDLE(pipe.as_raw_handle()), &mut pid).map_err(|e| e.to_string())?;
        let proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).map_err(|e| e.to_string())?;
        // A lambda that is called at once: `?` leaves only the lambda, so CloseHandle always
        // runs.
        let queried = (|| {
            let image = security::image_path(proc)?;
            // A UNICODE_STRING followed by its characters; u64 for alignment.
            let mut buf = vec![0u64; 9000];
            let mut len = 0u32;
            NtQueryInformationProcess(proc, PROCESS_COMMAND_LINE_INFORMATION, buf.as_mut_ptr().cast(), (buf.len() * 8) as u32, &mut len)
                .ok()
                .map_err(|e| e.to_string())?;
            // reinterpret_cast the buffer, then view the characters as a slice.
            let s = &*(buf.as_ptr() as *const UNICODE_STRING);
            let chars = std::slice::from_raw_parts(s.Buffer.0, s.Length as usize / 2);
            Ok::<_, String>((image, String::from_utf16_lossy(chars)))
        })();
        let _ = CloseHandle(proc);
        queried
    }
}

// Let Windows do the argv quoting rules.
/// A command line as its separate arguments, the program's name first.
///
/// Called by: caller_role().
fn split_command_line(command_line: &str) -> Vec<String> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::UI::Shell::CommandLineToArgvW;
    // An empty string would give this process's own exe name.
    if command_line.is_empty() {
        return Vec::new();
    }
    // SAFETY: `argv` is null-checked, holds `n` strings, and is freed once, after they were
    // copied.
    unsafe {
        let mut n = 0i32;
        let argv = CommandLineToArgvW(&HSTRING::from(command_line), &mut n);
        if argv.is_null() {
            return Vec::new();
        }
        let args = (0..n as usize).map(|i| (*argv.add(i)).to_string().unwrap_or_default()).collect();
        let _ = LocalFree(Some(HLOCAL(argv.cast())));
        args
    }
}

use crate::pipe::security;

// ------------------------------------------------------------------ service

/// Windows service name (`RudrmDevice`), as installed by the MSI.
pub const SERVICE_NAME: &str = "RudrmDevice";

// Macro that writes the ServiceMain C entry point (`ffi_service_main`), which
// calls our `service_main`.
windows_service::define_windows_service!(ffi_service_main, service_main);

/// Hands this process to the service control manager; returns when the
/// service stops. Fails when not started by it (use --console).
///
/// Called by: the `device-service` command (main.rs), which is how the installed service is
/// started.
///
/// # Errors
/// `Err` if this process wasn't started by the service control manager.
pub fn run_as_service() -> Result<(), String> {
    windows_service::service_dispatcher::start(SERVICE_NAME, ffi_service_main)
        .map_err(|e| format!("not started by the service manager (use --console to run it here): {e}"))
}

/// The service's entry point. Nobody sees its errors, so they go to the log file.
///
/// Called by: the service control manager, on its own thread, through `ffi_service_main`.
fn service_main(_args: Vec<std::ffi::OsString>) {
    if let Err(e) = service_body() {
        log(&e);
    }
}

/// A service has no console; the data folder is readable by admins only.
///
/// Called by: service_main() and service_body().
fn log(message: &str) {
    log_to(&data_dir(), message);
}

/// Writes nothing unless a user can't redirect it: the folder and its parent
/// trusted (this is LocalSystem), the file a plain one with a single name. The
/// reason a key didn't load still reaches the callers of the pipe.
///
/// Called by: log(), and enroll_client.rs.
pub(crate) fn log_to(dir: &Path, message: &str) {
    use std::io::Write;
    use std::os::windows::fs::OpenOptionsExt;
    let trusted = |p: &Path| crate::enroll::system_owned(p).is_ok();
    if !trusted(dir) || !dir.parent().is_some_and(trusted) {
        return;
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .custom_flags(0x0020_0000) // FILE_FLAG_OPEN_REPARSE_POINT
        .open(dir.join("service.log"));
    if let Ok(mut file) = file {
        // A hard link would be a second name for some other file, which SYSTEM would then write
        // to.
        if crate::enroll::single_link(&file) {
            let _ = writeln!(file, "{message}");
        }
    }
}

/// `C:\ProgramData\RUDRM\device`: the service's key material.
///
/// Called by: this file, enroll_client.rs, and the `device-service --console` command (main.rs).
pub fn data_dir() -> PathBuf {
    PathBuf::from(std::env::var_os("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into())).join("RUDRM").join("device")
}

/// Has Windows start the service again if it dies: without it, Tier E stays
/// off until someone notices. Set by the service itself (the MSI's own table
/// for this is unreliable).
///
/// Called by: service_body(), at every start.
///
/// # Errors
/// `Err` if the service manager refuses; the service runs anyway.
fn restart_on_failure() -> Result<(), String> {
    use std::time::Duration;
    use windows_service::service::{ServiceAccess, ServiceAction, ServiceActionType, ServiceFailureActions, ServiceFailureResetPeriod};
    use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT).map_err(|e| e.to_string())?;
    // Restart actions can only be set through a handle that may start it.
    let service = manager
        .open_service(SERVICE_NAME, ServiceAccess::CHANGE_CONFIG | ServiceAccess::START)
        .map_err(|e| e.to_string())?;
    // First and second failure: after 5 seconds. Every later one: after a minute. A day without a
    // failure starts the count again.
    let restart = |secs| ServiceAction { action_type: ServiceActionType::Restart, delay: Duration::from_secs(secs) };
    service
        .update_failure_actions(ServiceFailureActions {
            reset_period: ServiceFailureResetPeriod::After(Duration::from_secs(24 * 60 * 60)),
            reboot_msg: None,
            command: None,
            actions: Some(vec![restart(5), restart(5), restart(60)]),
        })
        .map_err(|e| e.to_string())?;
    // Also when it stops itself with an error, not only when it crashes.
    service.set_failure_actions_on_non_crash_failures(true).map_err(|e| e.to_string())
}

// The usual service lifecycle: register a control handler (Stop sends a message
// on a channel), report Running, serve until stopped or failed, report Stopped.
/// Runs the service from start to stop.
///
/// Called by: service_main().
///
/// # Errors
/// `Err` if it can't register with the service manager, or the pipe server fails.
fn service_body() -> Result<(), String> {
    use std::time::Duration;
    use windows_service::service::{ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType};
    use windows_service::service_control_handler::{self, ServiceControlHandlerResult};

    // The device key is unsealed into this process; before anything else (T-30).
    crate::harden::restrict_module_loading()?;

    let (stop_tx, stop_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let status = service_control_handler::register(SERVICE_NAME, move |control| match control {
        ServiceControl::Stop | ServiceControl::Shutdown => {
            let _ = stop_tx.send(());
            ServiceControlHandlerResult::NoError
        }
        // The manager asks "are you there?"; answering is enough.
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    })
    .map_err(|e| format!("registering the service: {e}"))?;
    // Tells the service manager which state we are in. A service that never reports counts as
    // failed to start.
    let report = |state: ServiceState, exit: u32| {
        let accepts = match state {
            ServiceState::Running => ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN,
            _ => ServiceControlAccept::empty(),
        };
        status
            .set_service_status(ServiceStatus {
                service_type: ServiceType::OWN_PROCESS,
                current_state: state,
                controls_accepted: accepts,
                exit_code: ServiceExitCode::Win32(exit),
                checkpoint: 0,
                wait_hint: Duration::default(),
                process_id: None,
            })
            .map_err(|e| format!("reporting service status: {e}"))
    };

    if let Err(e) = restart_on_failure() {
        log(&format!("setting the restart actions: {e}"));
    }
    let cfg = crate::config::resolve(None).ok();
    let signer = load_signer(cfg.clone(), &data_dir());
    if let Err(e) = &signer {
        log(&format!("no device key yet: {e}"));
    }
    let signer = shared(signer);
    let runtime = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    // Settings from the machine and no key file: this is a managed machine, which
    // enrolls itself (and shows its company certificate again now and then).
    let enrolling = cfg.filter(|c| !c.user_supplied && c.device_key.is_none());
    if enrolling.is_some() {
        // Before "Running" is reported: the installer reads the state file from then on.
        crate::enroll_client::mark_checking(&data_dir());
    }
    report(ServiceState::Running, 0)?;
    let mut stop_rx = stop_rx;
    // `block_on` runs async code from this ordinary (non-async) function. `select!`
    // returns when EITHER the server ends or a stop arrives.
    let ended = runtime.block_on(async {
        if let Some(cfg) = enrolling {
            tokio::spawn(crate::enroll_client::boot_loop(cfg.clone(), signer.clone()));
            tokio::spawn(crate::enroll_client::run_loop(cfg, data_dir(), signer.clone()));
        }
        tokio::select! {
            r = serve(DEVICE_PIPE, signer, false) => r,
            _ = stop_rx.recv() => Ok(()),
        }
    });
    report(ServiceState::Stopped, u32::from(ended.is_err()))?;
    ended
}

// The tests double as a specification of who may sign what.
/// Several serve real pipes, and those that sign need the test PKI (pki/out).
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use signature::Verifier;
    use std::path::Path;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::windows::named_pipe::ClientOptions;

    /// A device or license id for the tests.
    const ID: &str = "7c405506-a7d0-4b58-9a2a-f454813bea46";
    /// Any valid purpose digest.
    const DIGEST: &str = "LPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ";

    /// Only this executable, only as a helper.
    #[test]
    fn caller_role_needs_same_exe() {
        let own = std::env::current_exe().unwrap();
        let other = Path::new(r"C:\Windows\System32\cmd.exe");
        let line = |rest: &str| format!("\"{}\" {rest}", own.display());
        assert_eq!(caller_role(other, &own, "\"C:\\x\\rudrm-agent.exe\" viewer --content x"), CallerRole::Other);
        assert_eq!(caller_role(&own, &own, &line("viewer --content x")), CallerRole::Viewer);
        assert_eq!(caller_role(&own, &own, &line("pipe-server --hide-console --tray")), CallerRole::PipeServer);
        assert_eq!(caller_role(&own, &own, &line("attest")), CallerRole::Other);
        assert_eq!(caller_role(&own, &own, &line("chrome-extension://abc/")), CallerRole::Other);
        assert_eq!(caller_role(&own, &own, &line("")), CallerRole::Other);
        // --allow-any-client would let any process use the pipe server, so
        // that pipe server doesn't get the device key.
        assert_eq!(caller_role(&own, &own, &line("pipe-server --allow-any-client")), CallerRole::Other);
    }

    /// Each role may sign its own purposes and none of the other's.
    #[test]
    fn purpose_allowed_by_role() {
        use CallerRole::*;
        let tier_e = format!("tier-e-lease\n{ID}\n{DIGEST}");
        let clip_lease = format!("clip-lease\n{ID}\n{DIGEST}");
        let redeem = format!("clip-redeem\n{ID}");
        assert!(purpose_allowed(Viewer, ""));
        assert!(purpose_allowed(Viewer, &tier_e));
        assert!(!purpose_allowed(Viewer, &clip_lease));
        assert!(!purpose_allowed(Viewer, &redeem));
        assert!(!purpose_allowed(PipeServer, ""));
        assert!(!purpose_allowed(PipeServer, &tier_e));
        assert!(purpose_allowed(PipeServer, &clip_lease));
        assert!(purpose_allowed(PipeServer, &redeem));
        assert!(purpose_allowed(PipeServer, "clip-pending\nword"));
        assert!(purpose_allowed(PipeServer, "clip-pending\nppt"));
        assert!(!purpose_allowed(PipeServer, "clip-pending\nexcel"));
        for r in ["whole", "0-1", "0+5-1+9", "v2:whole", "v12:0+5-1+9"] {
            assert!(purpose_allowed(PipeServer, &format!("clip-read\n{ID}:{r}")), "{r}");
        }
        for r in ["", "0", "0-1 ", "0-1\nx", "../x", "v:whole", "vx:0-1", "2:whole", "v2:v3:whole"] {
            assert!(!purpose_allowed(PipeServer, &format!("clip-read\n{ID}:{r}")), "{r}");
        }
        assert!(!purpose_allowed(PipeServer, "clip-read\nnot-a-uuid:whole"));
        assert!(!purpose_allowed(Viewer, &format!("clip-read\n{ID}:whole")));
        for p in ["", tier_e.as_str(), clip_lease.as_str(), redeem.as_str()] {
            assert!(!purpose_allowed(Other, p));
        }
    }

    /// An extra line, or an id that isn't one, is refused.
    #[test]
    fn purpose_rejects_smuggled_lines() {
        use CallerRole::*;
        assert!(!purpose_allowed(PipeServer, &format!("clip-redeem\n{ID}\nextra")));
        assert!(!purpose_allowed(PipeServer, &format!("clip-redeem\n{ID}\n")));
        assert!(!purpose_allowed(PipeServer, "clip-redeem\nnot-a-uuid"));
        assert!(!purpose_allowed(PipeServer, &format!("clip-lease\n{ID}\nshort")));
        assert!(!purpose_allowed(Viewer, "\n"));
    }

    /// Also checks the shortest and longest length allowed.
    #[test]
    fn nonce_rejects_newline() {
        assert!(valid_nonce("0123456789abcdef_-XY"));
        assert!(!valid_nonce("abc\nclip-lease"));
        assert!(!valid_nonce("0123456789abcdef\nclip-lease"));
        assert!(!valid_nonce("0123456789abcde")); // 15
        assert!(!valid_nonce(&"a".repeat(129)));
    }

    /// The text names the wait, the place to approve and no internals.
    #[test]
    fn not_enrolled_message_explains_the_wait() {
        let m = not_enrolled_message();
        assert!(m.contains("hasn't been approved"), "{m}");
        assert!(m.contains("within 5 minutes"), "{m}");
        assert!(m.contains("restarting the RudrmDevice service makes it check now"), "{m}");
        assert!(m.contains("Admin → Devices"), "{m}");
        // No internal names leak into what the user reads.
        assert!(!m.contains("DeviceKey"), "{m}");
        assert!(!m.contains("device ID"), "{m}");
    }

    /// A real client over a real pipe: hello, a good signature, and three refusals.
    #[tokio::test]
    async fn serve_signs_for_allowed_caller() {
        let key_path = crate::signer::tests::device_01_key();
        let signer = std::sync::Arc::new(crate::signer::FileSigner::load("dev-1", &key_path).unwrap());
        let name = format!(r"\\.\pipe\rudrm-device-test-{}", std::process::id());
        let server = {
            let name = name.clone();
            tokio::spawn(async move { serve(&name, shared(Ok(signer)), true).await })
        };
        let mut client = None;
        for _ in 0..100 {
            match ClientOptions::new().open(&name) {
                Ok(c) => {
                    client = Some(c);
                    break;
                }
                Err(_) => tokio::time::sleep(std::time::Duration::from_millis(20)).await,
            }
        }
        let (r, mut w) = tokio::io::split(client.expect("service pipe"));
        let mut lines = BufReader::new(r).lines();
        let mut ask = async |req: Value| -> Value {
            w.write_all(format!("{req}\n").as_bytes()).await.unwrap();
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap()
        };

        let hello = ask(json!({"op": "hello"})).await;
        assert_eq!(hello, json!({"ok": true, "deviceId": "dev-1", "tpm": false}));

        let nonce = "0123456789abcdefghij";
        let purpose = format!("clip-redeem\n{ID}");
        let signed = ask(json!({"op": "sign", "nonce": nonce, "purpose": purpose})).await;
        assert_eq!(signed["ok"], true, "{signed}");
        assert_eq!(signed["tpmSignature"], Value::Null);
        use base64::Engine;
        let sig = base64::engine::general_purpose::STANDARD.decode(signed["signature"].as_str().unwrap()).unwrap();
        let sig = ml_dsa::Signature::<ml_dsa::MlDsa87>::try_from(sig.as_slice()).unwrap();
        crate::device_key::DeviceKey::load_from_pkcs8_pem(&key_path)
            .unwrap()
            .verifying_key()
            .verify(format!("{nonce}\n{purpose}").as_bytes(), &sig)
            .unwrap();

        // The test binary counts as a pipe server: it may not attest.
        let refused = ask(json!({"op": "sign", "nonce": nonce, "purpose": ""})).await;
        assert_eq!(refused["ok"], false, "{refused}");
        let bad = ask(json!({"op": "sign", "nonce": "x\ny", "purpose": purpose})).await;
        assert_eq!(bad["ok"], false, "{bad}");
        let unknown = ask(json!({"op": "export-key"})).await;
        assert_eq!(unknown["ok"], false, "{unknown}");
        server.abort();
    }

    /// Opens the pipe with exactly the rights an ordinary user is granted on it.
    ///
    /// Called by: clients_that_hang_up_do_not_stop_the_service().
    fn open_as_a_user(name: &str) -> std::io::Result<std::fs::File> {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().access_mode(0x0012_019b).open(name)
    }

    /// Starts a service on a pipe of its own, with the test device's key. Returns the pipe's name
    /// and the task, which the test must abort.
    ///
    /// Called by: clients_that_hang_up_do_not_stop_the_service().
    async fn test_service(tag: &str) -> (String, tokio::task::JoinHandle<Result<(), String>>) {
        let signer = std::sync::Arc::new(crate::signer::FileSigner::load("dev-1", &crate::signer::tests::device_01_key()).unwrap());
        let name = format!(r"\\.\pipe\rudrm-device-{tag}-{}", std::process::id());
        let served = name.clone();
        let task = tokio::spawn(async move { serve(&served, shared(Ok(signer)), true).await });
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        (name, task)
    }

    /// Any signed-in user may connect. One who hangs up at once must not end
    /// the service for everybody else.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn clients_that_hang_up_do_not_stop_the_service() {
        let (name, server) = test_service("hangup").await;
        let hammer: Vec<_> = (0..4)
            .map(|_| {
                let name = name.clone();
                std::thread::spawn(move || {
                    for _ in 0..1000 {
                        drop(open_as_a_user(&name));
                    }
                })
            })
            .collect();
        tokio::task::spawn_blocking(move || hammer.into_iter().for_each(|t| t.join().unwrap())).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        if server.is_finished() {
            panic!("the service stopped: {:?}", server.await);
        }
        let n = name.clone();
        tokio::task::spawn_blocking(move || crate::service_signer::ServiceSigner::connect_to(&n, crate::service_signer::Server::Any))
            .await
            .unwrap()
            .unwrap();
        server.abort();
    }

    /// A new empty folder for one test.
    ///
    /// Called by: the folder tests below.
    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rudrm-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A sealed seed always wins over a key file in the settings.
    #[test]
    fn service_prefers_tpm_signer() {
        let dir = temp_dir("source");
        let with_key = |k: Option<&str>| signer_source(&dir, k.map(Path::new));
        assert_eq!(with_key(None), SignerSource::None);
        assert_eq!(with_key(Some("device.key")), SignerSource::File);
        std::fs::write(dir.join("seed.sealed"), b"x").unwrap();
        // Enrolled but not yet told its id: never fall back to a key file.
        assert_eq!(with_key(Some("device.key")), SignerSource::Enrolled);
        std::fs::write(dir.join("device.json"), br#"{"deviceId":"d"}"#).unwrap();
        assert_eq!(with_key(Some("device.key")), SignerSource::Enrolled);
        // The same on a machine without a TPM.
        std::fs::rename(dir.join("seed.sealed"), dir.join("seed.dpapi")).unwrap();
        assert_eq!(with_key(Some("device.key")), SignerSource::Enrolled);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// An existing seed that can't be used is an error, never a reason to make a new key.
    #[test]
    fn enrollment_never_overwrites_a_key() {
        let dir = temp_dir("enrolled");
        std::fs::write(dir.join("seed.sealed"), b"x").unwrap();
        // The folder isn't SYSTEM's, so nothing in it is trusted: an error, and the seed untouched.
        for seed in ["seed.sealed", "seed.dpapi"] {
            std::fs::write(dir.join(seed), b"x").unwrap();
            assert!(crate::enroll::load_or_create_keys(&dir).is_err());
            assert_eq!(std::fs::read(dir.join(seed)).unwrap(), b"x");
            std::fs::remove_file(dir.join(seed)).unwrap();
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The enrollment loop fills the signer in later; callers that connect afterwards see it.
    #[tokio::test(flavor = "multi_thread")]
    async fn signer_can_be_swapped_while_serving() {
        let name = format!(r"\\.\pipe\rudrm-device-swap-{}", std::process::id());
        let lock = shared(Err("waiting for approval".into()));
        let served = (name.clone(), lock.clone());
        let server = tokio::spawn(async move { serve(&served.0, served.1, true).await });
        let hello = |name: String| async move {
            let mut client = None;
            for _ in 0..100 {
                match ClientOptions::new().open(&name) {
                    Ok(c) => {
                        client = Some(c);
                        break;
                    }
                    Err(_) => tokio::time::sleep(std::time::Duration::from_millis(20)).await,
                }
            }
            let (r, mut w) = tokio::io::split(client.expect("service pipe"));
            w.write_all(b"{\"op\":\"hello\"}\n").await.unwrap();
            let line = BufReader::new(r).lines().next_line().await.unwrap().unwrap();
            serde_json::from_str::<Value>(&line).unwrap()
        };
        let before = hello(name.clone()).await;
        assert_eq!(before["ok"], false, "{before}");
        assert!(before["error"].as_str().unwrap().contains("hasn't been approved"), "{before}");

        let key = crate::signer::FileSigner::load("dev-1", &crate::signer::tests::device_01_key()).unwrap();
        *lock.write().unwrap() = Ok(std::sync::Arc::new(key));
        let after = hello(name.clone()).await;
        assert_eq!(after["deviceId"], "dev-1", "{after}");
        server.abort();
    }

    /// Makes the current user the owner, whatever account runs the tests (an elevated one would
    /// create folders owned by Administrators).
    ///
    /// Called by: the two tests of untrusted folders below.
    fn give_to_current_user(path: &Path) {
        let owned = std::process::Command::new("icacls")
            .arg(path)
            .args(["/setowner", &std::env::var("USERNAME").unwrap()])
            .output()
            .unwrap();
        assert!(owned.status.success());
    }

    /// The service writes the id as SYSTEM, so it must be a UUID and the folder a trusted one.
    #[test]
    fn set_device_id_wants_a_uuid_and_a_trusted_folder() {
        let dir = temp_dir("id");
        give_to_current_user(&dir);
        assert!(crate::enroll::set_device_id(&dir, "not-a-uuid").err().unwrap().contains("UUID"));
        let err = crate::enroll::set_device_id(&dir, ID).err().unwrap();
        assert!(err.contains("not owned by SYSTEM or Administrators"), "{err}");
        assert!(!dir.join("device.json").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The service is LocalSystem: it must not append where a user can redirect it.
    #[test]
    fn the_service_does_not_log_into_an_untrusted_folder() {
        let dir = temp_dir("log");
        give_to_current_user(&dir);
        log_to(&dir, "hello");
        assert!(!dir.join("service.log").exists());
        log_to(&dir.join("missing"), "hello");
        assert!(!dir.join("missing").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Two names for one file, however they were made.
    #[test]
    fn a_hard_linked_file_is_noticed() {
        let dir = temp_dir("hardlink");
        let file = dir.join("a");
        std::fs::write(&file, b"x").unwrap();
        assert!(crate::enroll::single_link(&std::fs::File::open(&file).unwrap()));
        std::fs::hard_link(&file, dir.join("b")).unwrap();
        assert!(!crate::enroll::single_link(&std::fs::File::open(&file).unwrap()));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Any user can create folders in ProgramData; theirs isn't trusted.
    #[test]
    fn a_key_folder_a_user_owns_is_refused() {
        let dir = temp_dir("planted");
        std::fs::write(dir.join("seed.sealed"), b"x").unwrap();
        std::fs::write(dir.join("device.json"), br#"{"deviceId":"d"}"#).unwrap();
        let owned = std::process::Command::new("icacls")
            .arg(&dir)
            .args(["/setowner", &std::env::var("USERNAME").unwrap()])
            .output()
            .unwrap();
        assert!(owned.status.success());
        let err = EnrolledSigner::load(&dir).err().unwrap();
        assert!(err.contains("not owned by SYSTEM or Administrators"), "{err}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// `mklink /J` makes a junction: a folder that leads to another folder.
    #[test]
    fn a_key_folder_that_is_a_link_is_refused() {
        let base = temp_dir("link");
        let target = base.join("target");
        std::fs::create_dir_all(&target).unwrap();
        let link = base.join("device");
        let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&target).output().unwrap();
        assert!(made.status.success());
        for err in [
            EnrolledSigner::load(&link).err().unwrap(),
            crate::enroll::protect_dir(&link, crate::enroll::KEY_DIR_SDDL).err().unwrap(),
        ] {
            assert!(err.contains("is a link"), "{err}");
        }
        std::fs::remove_dir(&link).unwrap();
        std::fs::remove_dir_all(&base).unwrap();
    }
}
