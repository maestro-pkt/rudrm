//! Who holds the device key. Everything that needs a device signature goes
//! through [`DeviceSigner`], so the key can live in this process (a PEM file,
//! `FileSigner`) or in the device service (`service_signer.rs`).

use crate::config::AgentConfig;
use crate::device_api::signing_input;
use crate::device_key::DeviceKey;
use std::path::Path;
use std::sync::Arc;

pub struct DeviceSignature {
    /// ML-DSA-65 over `signing_input(nonce, purpose)`.
    pub signature: Vec<u8>,
    /// ECDSA P-256 over the same bytes, when the device key has a TPM half.
    pub tpm_signature: Option<Vec<u8>>,
}

/// Synchronous (the TPM and the pipe are); async callers use [`sign`].
pub trait DeviceSigner: Send + Sync {
    fn device_id(&self) -> &str;
    fn sign(&self, nonce: &str, purpose: &str) -> Result<DeviceSignature, String>;
    /// Whether signatures carry a TPM half.
    fn has_tpm(&self) -> bool {
        false
    }
}

/// `signer.sign` off the async threads.
pub async fn sign(signer: Arc<dyn DeviceSigner>, nonce: String, purpose: String) -> Result<DeviceSignature, String> {
    tokio::task::spawn_blocking(move || signer.sign(&nonce, &purpose))
        .await
        .map_err(|e| e.to_string())?
}

/// A device key this process reads from a PEM file.
pub struct FileSigner {
    device_id: String,
    key: DeviceKey,
}

impl FileSigner {
    pub fn load(device_id: &str, key: &Path) -> Result<Self, String> {
        Ok(Self { device_id: device_id.to_string(), key: DeviceKey::load_from_pkcs8_pem(key)? })
    }
}

impl DeviceSigner for FileSigner {
    fn device_id(&self) -> &str {
        &self.device_id
    }
    fn sign(&self, nonce: &str, purpose: &str) -> Result<DeviceSignature, String> {
        Ok(DeviceSignature { signature: self.key.sign(signing_input(nonce, purpose).as_bytes()), tpm_signature: None })
    }
}

pub fn signer_from_config(cfg: &AgentConfig) -> Result<Arc<dyn DeviceSigner>, String> {
    let key = cfg.device_key.as_ref().ok_or("rudrm-agent setting DeviceKey is not set")?;
    let device_id = cfg.device_id.as_ref().ok_or("rudrm-agent setting DeviceId is not set")?;
    Ok(Arc::new(FileSigner::load(device_id, key)?))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use signature::Verifier;

    pub(crate) fn device_01_key() -> std::path::PathBuf {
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
}
