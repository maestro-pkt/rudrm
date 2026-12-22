//! Signing through the device service (`device_service.rs`).

// The client side of device_service.rs: a DeviceSigner whose `sign` sends a JSON
// line down a pipe and reads the answer. The helpers never hold the key.
use crate::device_service::DEVICE_PIPE;
use crate::signer::{DeviceSignature, DeviceSigner};
use base64::Engine;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::sync::{mpsc, OnceLock};
use std::time::{Duration, Instant};

const NOT_RUNNING: &str = "rudrm-agent device service isn't running";
/// FILE_GENERIC_READ | FILE_WRITE_DATA | FILE_WRITE_EA | FILE_WRITE_ATTRIBUTES:
/// what the service grants. GENERIC_WRITE would also ask for
/// FILE_CREATE_PIPE_INSTANCE and be refused.
const PIPE_ACCESS: u32 = 0x0012_019b;
/// Whoever serves the pipe may look at who's asking, not act as them.
const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
const ERROR_PIPE_BUSY: i32 = 231;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// A signature may include a TPM operation.
const SIGN_TIMEOUT: Duration = Duration::from_secs(10);

/// Who must be on the other end of the pipe.
// Which pipe owner we accept. The `Any` case exists only in test builds.
#[derive(Clone, Copy, PartialEq)]
/// Who must be on the other end of the device pipe.
/// `Service`: the pipe owner is SYSTEM or Administrators (the real service).
/// `Any`: tests only, where the fake service runs as the test user.
pub enum Server {
    /// The installed service: the pipe's owner is SYSTEM or Administrators.
    /// Anyone can create the pipe name while the service is down, and would
    /// otherwise answer for it with a device of their own.
    Service,
    /// Tests only, where the "service" runs as the test user.
    #[cfg(test)]
    Any,
}

// Holds what `hello` told us; it opens a new connection for each request.
/// A signer that asks the device service for each signature over its pipe.
/// Holds only what `hello` reported (device id, TPM?) — never the key.
pub struct ServiceSigner {
    server: Server,
    pipe: String,
    device_id: String,
    tpm: bool,
}

impl ServiceSigner {
    // `connect_to` takes the pipe name so tests can use their own.
/// Connects to the installed device service on its well-known pipe.
///
/// # Errors
/// `Err` if the service is not running/reachable, the pipe owner is not
/// SYSTEM/Administrators, or its `hello` has no device id.
    pub fn connect() -> Result<Self, String> {
        Self::connect_to(DEVICE_PIPE, Server::Service)
    }

/// Connects to `pipe`, requiring the owner required by `server`
/// (`Service`: SYSTEM/Administrators; `Any`: tests only).
///
/// Verifying the owner matters while the service is down: anyone can create
/// the pipe name then, and must not be able to answer as the device.
///
/// # Errors
/// `Err` if unreachable, wrong owner, or `hello` has no device id.
    pub fn connect_to(pipe: &str, server: Server) -> Result<Self, String> {
        let hello = request(pipe, server, json!({"op": "hello"}), CONNECT_TIMEOUT)?;
        let device_id = hello.get("deviceId").and_then(Value::as_str).ok_or("device service: no deviceId")?;
        Ok(Self {
            server,
            pipe: pipe.to_string(),
            device_id: device_id.to_string(),
            tpm: hello.get("tpm").and_then(Value::as_bool).unwrap_or(false),
        })
    }
}

impl DeviceSigner for ServiceSigner {
    fn device_id(&self) -> &str {
        &self.device_id
    }

    fn has_tpm(&self) -> bool {
        self.tpm
    }

    fn sign(&self, nonce: &str, purpose: &str) -> Result<DeviceSignature, String> {
        let res = request(&self.pipe, self.server, json!({"op": "sign", "nonce": nonce, "purpose": purpose}), SIGN_TIMEOUT)?;
        let decode = |v: &str| base64::engine::general_purpose::STANDARD.decode(v).map_err(|e| format!("device service: {e}"));
        Ok(DeviceSignature {
            signature: decode(res.get("signature").and_then(Value::as_str).ok_or("device service: no signature")?)?,
            // `.map(decode).transpose()?`: decode only if present, turning
            // Option<Result<..>> inside out so that `?` can report a decoding error.
            tpm_signature: res.get("tpmSignature").and_then(Value::as_str).map(decode).transpose()?, quote: res.get("quote").filter(|q| !q.is_null()).map(|q| serde_json::from_value(q.clone())).transpose().map_err(|e| format!("device service: {e}"))?,
        })
    }
}

/// A [`ServiceSigner`] that connects when first used, and keeps trying until
/// there is a service with a key: for the pipe server, which the MSI starts at
/// every sign-in, also on a machine that isn't enrolled yet.
// A lazy wrapper: `inner` is filled by the first successful connection and reused
// from then on.
/// A `ServiceSigner` that connects on first use and keeps retrying until a
/// service with a key appears: the pipe server's start-without-service case.
///
/// `deviceId` is empty and `ready()` errs while disconnected, so callers can
/// say why (e.g. `hello`'s `deviceError`) instead of crashing at sign-in.
pub struct DeferredSigner {
    pipe: String,
    server: Server,
    inner: OnceLock<ServiceSigner>,
}

impl DeferredSigner {
/// A deferred signer for the installed device service pipe.
    pub fn new() -> Self {
        Self::to(DEVICE_PIPE, Server::Service)
    }

/// A deferred signer for `pipe`, requiring the owner required by `server`.
    pub fn to(pipe: &str, server: Server) -> Self {
        Self { pipe: pipe.to_string(), server, inner: OnceLock::new() }
    }

    // Returns a reference to the connected signer, connecting if necessary.
    fn get(&self) -> Result<&ServiceSigner, String> {
        if let Some(signer) = self.inner.get() {
            return Ok(signer);
        }
        let signer = ServiceSigner::connect_to(&self.pipe, self.server)?;
        Ok(self.inner.get_or_init(|| signer))
    }
}

impl DeviceSigner for DeferredSigner {
    fn device_id(&self) -> &str {
        self.get().map(|s| s.device_id()).unwrap_or("")
    }

    fn has_tpm(&self) -> bool {
        self.get().is_ok_and(|s| s.has_tpm())
    }

    fn ready(&self) -> Result<(), String> {
        self.get().map(|_| ())
    }

    fn sign(&self, nonce: &str, purpose: &str) -> Result<DeviceSignature, String> {
        self.get()?.sign(nonce, purpose)
    }
}

/// One connection per request, on its own thread so a service that hangs
/// can't hang the caller.
// The timeout pattern: do the blocking I/O on a throwaway thread, send the result
// over a channel, and wait at most `timeout` for it. The `??` below peels two
// layers: "timed out", then "the exchange failed".
fn request(pipe: &str, server: Server, body: Value, timeout: Duration) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    let pipe = pipe.to_string();
    std::thread::spawn(move || {
        let _ = tx.send(exchange(&pipe, server, &body));
    });
    let res = rx.recv_timeout(timeout).map_err(|_| "rudrm-agent device service didn't answer".to_string())??;
    if res.get("ok").and_then(Value::as_bool) != Some(true) {
        let why = res.get("error").and_then(Value::as_str).unwrap_or("refused");
        return Err(format!("device service: {why}"));
    }
    Ok(res)
}

/// SYSTEM's default owner is the Administrators group, and a user who isn't
/// elevated can give a pipe neither owner.
// Is this object's owner SYSTEM or Administrators? A program run by an ordinary
// user can't create such an object, so it proves the pipe is the real service's.
/// Whether `object`'s owner is SYSTEM or Administrators.
///
/// A non-elevated user cannot give an object either owner, so this proves a
/// pipe is the real service's and not an impostor's.
pub fn owned_by_the_system(object: &std::fs::File) -> bool {
    use windows::Win32::Foundation::{LocalFree, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
    use windows::Win32::Security::{
        IsWellKnownSid, WinBuiltinAdministratorsSid, WinLocalSystemSid, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    };
    unsafe {
        let mut owner = PSID::default();
        let mut sd = PSECURITY_DESCRIPTOR::default();
        let read = GetSecurityInfo(
            HANDLE(object.as_raw_handle()),
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            None,
            None,
            Some(&mut sd),
        );
        if read.is_err() {
            return false;
        }
        let trusted = IsWellKnownSid(owner, WinLocalSystemSid).as_bool() || IsWellKnownSid(owner, WinBuiltinAdministratorsSid).as_bool();
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        trusted
    }
}

// Open the pipe (a pipe can be opened like a file), check its owner, write one
// line, read one line.
fn exchange(pipe: &str, server: Server, body: &Value) -> Result<Value, String> {
    let started = Instant::now();
    // `loop` can produce a value: `break f` makes `f` the value of the whole loop.
    let mut file = loop {
        let opened = std::fs::OpenOptions::new()
            .access_mode(PIPE_ACCESS)
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(pipe);
        match opened {
            Ok(f) => break f,
            // Between two instances of the pipe: try again.
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && started.elapsed() < CONNECT_TIMEOUT => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(NOT_RUNNING.into()),
            Err(e) => return Err(format!("{NOT_RUNNING} ({e})")),
        }
    };
    if server == Server::Service && !owned_by_the_system(&file) {
        return Err(format!("{NOT_RUNNING}: what answers on its pipe is not the RUDRM device service"));
    }
    file.write_all(format!("{body}\n").as_bytes()).map_err(|e| format!("device service: {e}"))?;
    let mut line = String::new();
    BufReader::new(file).read_line(&mut line).map_err(|e| format!("device service: {e}"))?;
    serde_json::from_str(&line).map_err(|_| "device service: bad answer".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::signer::DeviceSigner;
    use signature::Verifier;
    use std::time::{Duration, Instant};

    // Tests run a real pipe server and client inside the test process.
    #[test]
    fn connect_without_service_fails_fast() {
        let started = Instant::now();
        let err = ServiceSigner::connect_to(r"\\.\pipe\rudrm-device-nobody-serves-this", Server::Service).err().unwrap();
        assert_eq!(err, "rudrm-agent device service isn't running");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn signs_through_the_service() {
        let key_path = crate::signer::tests::device_01_key();
        let signer = std::sync::Arc::new(crate::signer::FileSigner::load("dev-1", &key_path).unwrap());
        let name = format!(r"\\.\pipe\rudrm-device-test2-{}", std::process::id());
        let server = {
            let name = name.clone();
            tokio::spawn(async move { crate::device_service::serve(&name, crate::device_service::shared(Ok(signer)), true).await })
        };
        tokio::time::sleep(Duration::from_millis(100)).await;
        let (signed, id, tpm) = tokio::task::spawn_blocking(move || {
            let s = ServiceSigner::connect_to(&name, Server::Any).unwrap();
            (s.sign("0123456789abcdefghij", "clip-redeem\n7c405506-a7d0-4b58-9a2a-f454813bea46"), s.device_id().to_string(), s.has_tpm())
        })
        .await
        .unwrap();
        assert_eq!(id, "dev-1");
        assert!(!tpm);
        let signed = signed.unwrap();
        let sig = ml_dsa::Signature::<ml_dsa::MlDsa65>::try_from(signed.signature.as_slice()).unwrap();
        crate::device_key::DeviceKey::load_from_pkcs8_pem(&key_path)
            .unwrap()
            .verifying_key()
            .verify(b"0123456789abcdefghij\nclip-redeem\n7c405506-a7d0-4b58-9a2a-f454813bea46", &sig)
            .unwrap();
        server.abort();
    }

    /// The pipe server starts at sign-in, maybe before the service is up or
    /// the machine enrolled: it says why, and works once there is a service.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_deferred_signer_connects_once_the_service_is_there() {
        let name = format!(r"\\.\pipe\rudrm-device-test5-{}", std::process::id());
        let signer = std::sync::Arc::new(DeferredSigner::to(&name, Server::Any));
        let s = signer.clone();
        let (err, id) = tokio::task::spawn_blocking(move || (s.ready(), s.device_id().to_string())).await.unwrap();
        assert_eq!(err, Err("rudrm-agent device service isn't running".to_string()));
        assert_eq!(id, "");

        let key = crate::signer::signer_from_config(&crate::config::AgentConfig {
            device_id: Some("dev-1".into()),
            device_key: Some(crate::signer::tests::device_01_key()),
            server: String::new(),
            ca_bundle: Default::default(),
            user_supplied: false,
            machine_cert_issuer: None,
        })
        .unwrap();
        let served = name.clone();
        let server = tokio::spawn(async move { crate::device_service::serve(&served, crate::device_service::shared(Ok(key)), true).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let (ready, id) = tokio::task::spawn_blocking(move || (signer.ready(), signer.device_id().to_string())).await.unwrap();
        assert_eq!(ready, Ok(()));
        assert_eq!(id, "dev-1");
        server.abort();
    }

    /// What an ordinary signed-in user gets on the service's pipe: no
    /// FILE_CREATE_PIPE_INSTANCE, so asking for GENERIC_WRITE would be refused.
    #[tokio::test(flavor = "multi_thread")]
    async fn interactive_rights_are_enough_to_connect() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let name = format!(r"\\.\pipe\rudrm-device-test3-{}", std::process::id());
        let sd = crate::pipe::security::PipeSd::from_sddl("D:P(A;;GA;;;SY)(A;;0x12019b;;;IU)").unwrap();
        let mut opts = tokio::net::windows::named_pipe::ServerOptions::new();
        let server = sd.create(&mut opts, &name).unwrap();
        let answering = tokio::spawn(async move {
            server.connect().await.unwrap();
            let (r, mut w) = tokio::io::split(server);
            let mut lines = BufReader::new(r).lines();
            lines.next_line().await.unwrap().unwrap();
            w.write_all(b"{\"ok\":true,\"deviceId\":\"d\",\"tpm\":true}\n").await.unwrap();
            w.flush().await.unwrap();
            let _ = lines.next_line().await;
        });
        let n = name.clone();
        let signer = tokio::task::spawn_blocking(move || ServiceSigner::connect_to(&n, Server::Any)).await.unwrap().unwrap();
        assert!(signer.has_tpm());
        answering.await.unwrap();
    }

    /// Anyone can create the pipe while the service is down. Only one owned by
    /// SYSTEM or Administrators is the service.
    #[tokio::test(flavor = "multi_thread")]
    async fn refuses_a_pipe_a_user_created() {
        let name = format!(r"\\.\pipe\rudrm-device-test4-{}", std::process::id());
        let own = crate::pipe::security::current_user_sid().unwrap();
        let sddl = format!("O:{own}D:P(A;;GA;;;{own})");
        let sd = crate::pipe::security::PipeSd::from_sddl(&sddl).unwrap();
        let mut opts = tokio::net::windows::named_pipe::ServerOptions::new();
        let server = sd.create(&mut opts, &name).unwrap();
        let waiting = tokio::spawn(async move {
            server.connect().await.unwrap();
            tokio::time::sleep(Duration::from_secs(5)).await;
        });
        let n = name.clone();
        let err = tokio::task::spawn_blocking(move || ServiceSigner::connect_to(&n, Server::Service)).await.unwrap().err().unwrap();
        assert!(err.contains("not the RUDRM device service"), "{err}");
        waiting.abort();
    }

    /// The quote travels with the signatures from the service to its helpers.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_quote_comes_through_the_pipe() {
        use crate::signer::{DeviceSignature, Quote};
        struct Quoting;
        impl DeviceSigner for Quoting {
            fn device_id(&self) -> &str {
                "dev-q"
            }
            fn sign(&self, _: &str, _: &str) -> Result<DeviceSignature, String> {
                Ok(DeviceSignature { signature: vec![1], tpm_signature: Some(vec![2]), quote: Some(Quote { attest: "YQ==".into(), signature: "cw==".into() }) })
            }
        }
        let name = format!(r"\\.\pipe\rudrm-device-test6-{}", std::process::id());
        let served = name.clone();
        let server = tokio::spawn(async move { crate::device_service::serve(&served, crate::device_service::shared(Ok(std::sync::Arc::new(Quoting))), true).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let signed = tokio::task::spawn_blocking(move || {
            ServiceSigner::connect_to(&name, Server::Any).unwrap().sign("0123456789abcdefghij", "clip-redeem\n7c405506-a7d0-4b58-9a2a-f454813bea46")
        })
        .await
        .unwrap()
        .unwrap();
        assert_eq!(signed.quote, Some(Quote { attest: "YQ==".into(), signature: "cw==".into() }));
        server.abort();
    }
}
