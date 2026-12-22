//! Who holds the device key. Everything that needs a device signature goes
//! through [`DeviceSigner`], so the key can live in this process (a PEM file,
//! `FileSigner`) or in the device service (`service_signer.rs`).

// `crate::` is the root namespace of this program.
// The key idea of this file: code that needs a signature asks for "a
// DeviceSigner" and doesn't care whether the key is in a file, in the TPM, or in
// another process.
use crate::config::AgentConfig;
use crate::device_api::signing_input;
use crate::device_key::DeviceKey;
use std::path::Path;
use std::sync::Arc;

// The result of signing: two signatures over the same bytes.
/// The two signatures over the same bytes: ML-DSA-65 always, plus the TPM's
/// ECDSA P-256 half when the device key has one.
pub struct DeviceSignature {
    /// ML-DSA-65 over `signing_input(nonce, purpose)`.
    pub signature: Vec<u8>,
    /// ECDSA P-256 over the same bytes, when the device key has a TPM half.
    pub tpm_signature: Option<Vec<u8>>,
    /// The attestation key's statement of the boot PCRs, over the same bytes.
    pub quote: Option<Quote>,
}

/// TPM2_Quote, both fields base64, as the server takes them.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Quote {
    pub attest: String,
    pub signature: String,
}

/// Synchronous (the TPM and the pipe are); async callers use [`sign`].
// The interface (abstract class). `Send + Sync` are compile-time promises that
// an implementation may be passed to, and shared between, threads. Methods with
// a body here are defaults that an implementation may override.
/// Anything that can sign as this device: a key file in-process, or the
/// SYSTEM device service over its pipe. Callers ask for this trait and do
/// not care which (see module docs).
///
/// Synchronous: the TPM and the pipe are; async callers use `sign` below.
/// `sign` signs `signing_input(nonce, purpose)` from `device_api.rs`.
pub trait DeviceSigner: Send + Sync {
    fn device_id(&self) -> &str;
    fn sign(&self, nonce: &str, purpose: &str) -> Result<DeviceSignature, String>;
    /// Whether signatures carry a TPM half.
    fn has_tpm(&self) -> bool {
        false
    }
    /// Why nothing can be signed yet; `device_id` means nothing until this is Ok.
    fn ready(&self) -> Result<(), String> {
        Ok(())
    }
}

/// `signer.ready` off the async threads.
// `Arc<dyn DeviceSigner>` = shared_ptr<DeviceSigner>. Signing can take seconds
// (TPM, pipe), so it runs on a worker thread to keep the event loop responsive.
// `??`-like `?` here unwraps the "did the thread survive" layer.
/// `signer.ready()` run off the async threads (signing can block on the TPM
/// or the pipe); surfaces why nothing can be signed yet.
///
/// # Errors
/// `Err` if the signer is not ready, or the worker thread died.
pub async fn ready(signer: Arc<dyn DeviceSigner>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || signer.ready()).await.map_err(|e| e.to_string())?
}

/// `signer.sign` off the async threads.
pub async fn sign(signer: Arc<dyn DeviceSigner>, nonce: String, purpose: String) -> Result<DeviceSignature, String> {
    tokio::task::spawn_blocking(move || signer.sign(&nonce, &purpose))
        .await
        .map_err(|e| e.to_string())?
}

/// A device key this process reads from a PEM file.
// Implementation 1: the key was read from a file into this process (developer
// machines and tests).
/// A device key this process holds in memory, loaded from a PEM file.
/// Developer machines and tests only; a managed machine's key lives in the
/// device service and never enters this process.
pub struct FileSigner {
    device_id: String,
    key: DeviceKey,
}

impl FileSigner {
/// Loads a `FileSigner` for `device_id` from the PEM key at `key`.
///
/// # Errors
/// `Err` if the key file cannot be loaded (see `DeviceKey::load_from_pkcs8_pem`).
    pub fn load(device_id: &str, key: &Path) -> Result<Self, String> {
        Ok(Self { device_id: device_id.to_string(), key: DeviceKey::load_from_pkcs8_pem(key)? })
    }
}

// "FileSigner implements DeviceSigner".
impl DeviceSigner for FileSigner {
    fn device_id(&self) -> &str {
        &self.device_id
    }
    fn sign(&self, nonce: &str, purpose: &str) -> Result<DeviceSignature, String> {
        Ok(DeviceSignature { signature: self.key.sign(signing_input(nonce, purpose).as_bytes()), tpm_signature: None, quote: None })
    }
}

/// The key file named by the settings, or (the managed case) the device
/// service.
// Factory: picks the implementation from the settings.
/// The signer the config names: a key file, or (the managed case) the device
/// service, which must already be running.
///
/// # Errors
/// `Err` if neither is available; see `deferred_signer_from_config` for the
/// start-at-sign-in variant that connects later.
pub fn signer_from_config(cfg: &AgentConfig) -> Result<Arc<dyn DeviceSigner>, String> {
    build(cfg, false)
}

/// The same, for a process that starts at sign-in and stays: it doesn't need
/// the device service to be there yet, and uses it once it is.
pub fn deferred_signer_from_config(cfg: &AgentConfig) -> Result<Arc<dyn DeviceSigner>, String> {
    build(cfg, true)
}

fn build(cfg: &AgentConfig, deferred: bool) -> Result<Arc<dyn DeviceSigner>, String> {
    // `ok_or` turns an Option into a Result so `?` can report it. `Arc::new` boxes
    // the object; the compiler converts it to the interface type.
    if let Some(key) = &cfg.device_key {
        let device_id = cfg.device_id.as_ref().ok_or("rudrm-agent setting DeviceId is not set")?;
        return Ok(Arc::new(FileSigner::load(device_id, key)?));
    }
    // The service signs whatever nonce the server hands this process. If the
    // user chose that server, they could relay the signature elsewhere.
    if cfg.user_supplied {
        return Err("the device service is only used with the machine's settings (policy or install defaults), \
                    not --config, RUDRM_AGENT_CONFIG or command-line values"
            .into());
    }
    // Implementation 2 (the normal case): ask the device service. "deferred" means
    // connect on first use instead of now.
    #[cfg(windows)]
    {
        use crate::service_signer::{DeferredSigner, ServiceSigner};
        Ok(if deferred { Arc::new(DeferredSigner::new()) } else { Arc::new(ServiceSigner::connect()?) })
    }
    #[cfg(not(windows))]
    {
        let _ = deferred;
        Err("rudrm-agent setting DeviceKey is not set".into())
    }
}

// `pub(crate)`: other files' tests reuse `device_01_key()`.
#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use signature::Verifier;

    pub(crate) fn device_01_key() -> std::path::PathBuf {
        // `env!` reads an environment variable at COMPILE time (here: the project dir).
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../pki/out/pq/devices/device-01.key")
    }

    #[test]
    fn file_signer_matches_device_key() {
        let signer = FileSigner::load("dev-1", &device_01_key()).unwrap();
        let signed = signer.sign("n1", "clip-redeem\nG").unwrap();
        let key = crate::device_key::DeviceKey::load_from_pkcs8_pem(&device_01_key()).unwrap();
        let sig = ml_dsa::Signature::<ml_dsa::MlDsa65>::try_from(signed.signature.as_slice()).unwrap();
        key.verifying_key().verify(b"n1\nclip-redeem\nG", &sig).unwrap();
        assert!(signed.tpm_signature.is_none());
        assert_eq!(signer.device_id(), "dev-1");
    }

    #[test]
    fn service_key_needs_machine_settings() {
        // A user-supplied server must not get the machine key's signatures.
        let cfg = crate::config::AgentConfig {
            device_id: None,
            device_key: None,
            server: "https://evil.test".into(),
            ca_bundle: "evil.pem".into(),
            user_supplied: true,
            machine_cert_issuer: None,
        };
        let err = signer_from_config(&cfg).err().unwrap();
        assert!(err.contains("machine's settings"), "{err}");
    }
}
