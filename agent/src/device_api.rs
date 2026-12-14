//! Device-signed requests to the server (milestone 7's clip routes). Same
//! application-layer device authentication as `attest.rs` - rustls can't
//! present an ML-DSA client cert, see that module's doc - generalized with
//! a *purpose* string bound into the signature, so a signature captured
//! for one action can't be replayed as another. Wire format, matching
//! `server/server/utils/device-auth.ts`: sign the UTF-8 bytes of
//! `"{nonce}\n{purpose}"` with the device's ML-DSA-65 key.
//!
//! The clip routes also need the *person*: since 2026-12-10 the client
//! presents their RUDRM certificate from the Windows store over mTLS
//! (user_cert.rs). The device signature says which machine; the certificate
//! says who.

use crate::signer::{self, DeviceSigner};
use base64::Engine;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::Arc;

pub struct DeviceApi {
    client: reqwest::Client,
    server: String,
    signer: Arc<dyn DeviceSigner>,
}

impl DeviceApi {
    /// `user`: the person's certificate to present over mTLS. The clip
    /// routes refuse requests without one.
    pub fn new(
        server: &str,
        ca_bundle: &Path,
        signer: Arc<dyn DeviceSigner>,
        user: Option<crate::user_cert::UserCert>,
    ) -> Result<Self, String> {
        let ca_pem = std::fs::read(ca_bundle).map_err(|e| format!("reading CA bundle: {e}"))?;
        crate::attest::install_tls_provider();
        let client = match user {
            None => {
                let ca = reqwest::Certificate::from_pem(&ca_pem).map_err(|e| format!("parsing CA bundle: {e}"))?;
                reqwest::Client::builder().add_root_certificate(ca).build()
            }
            Some(u) => {
                use rustls::pki_types::{pem::PemObject, CertificateDer};
                use rustls_cng::config::WithClientCngCredentials;
                let mut roots = rustls::RootCertStore::empty();
                for c in CertificateDer::pem_slice_iter(&ca_pem) {
                    roots.add(c.map_err(|e| format!("parsing CA bundle: {e}"))?).map_err(|e| format!("CA bundle: {e}"))?;
                }
                let tls = rustls::ClientConfig::builder()
                    .with_root_certificates(roots)
                    .with_client_cng_credentials(u.credentials)
                    .map_err(|e| format!("using the certificate for {}: {e}", u.email))?;
                reqwest::Client::builder().use_preconfigured_tls(tls).build()
            }
        }
        .map_err(|e| format!("building HTTP client: {e}"))?;
        Ok(Self {
            client,
            server: server.trim_end_matches('/').to_string(),
            signer,
        })
    }

    async fn post_json<T: DeserializeOwned>(&self, path: &str, body: &Value) -> Result<T, String> {
        let res = self
            .client
            .post(format!("{}{path}", self.server))
            .json(body)
            .send()
            .await
            .map_err(|e| format!("{path}: request failed: {e}"))?;
        let status = res.status();
        let text = res.text().await.map_err(|e| format!("{path}: reading response: {e}"))?;
        if !status.is_success() {
            // Nitro errors carry the human-readable reason in statusMessage.
            let reason = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v.get("statusMessage").and_then(|m| m.as_str()).map(String::from))
                .unwrap_or(text);
            return Err(format!("{path}: HTTP {} {reason}", status.as_u16()));
        }
        serde_json::from_str(&text).map_err(|e| format!("{path}: parsing response: {e}"))
    }

    /// `deviceId`, `nonce`, `signature` (and `tpmSignature`): a fresh nonce,
    /// signed over `purpose` (`DeviceSignedFields` on the server).
    pub async fn proof(&self, purpose: &str) -> Result<Map<String, Value>, String> {
        #[derive(serde::Deserialize)]
        struct Nonce {
            nonce: String,
        }
        signer::ready(self.signer.clone()).await?;
        let n: Nonce = self
            .post_json("/api/attest/nonce", &serde_json::json!({ "deviceId": self.signer.device_id() }))
            .await?;
        let signed = signer::sign(self.signer.clone(), n.nonce.clone(), purpose.to_string()).await?;
        let b64 = |b: &[u8]| Value::String(base64::engine::general_purpose::STANDARD.encode(b));
        let mut fields = Map::new();
        fields.insert("deviceId".into(), Value::String(self.signer.device_id().to_string()));
        fields.insert("nonce".into(), Value::String(n.nonce));
        fields.insert("signature".into(), b64(&signed.signature));
        if let Some(t) = &signed.tpm_signature {
            fields.insert("tpmSignature".into(), b64(t));
        }
        Ok(fields)
    }

    /// POST `path` with `fields` plus the device's proof over `purpose`.
    pub async fn signed_post<T: DeserializeOwned>(
        &self,
        path: &str,
        purpose: &str,
        mut fields: Map<String, Value>,
    ) -> Result<T, String> {
        fields.extend(self.proof(purpose).await?);
        self.post_json(path, &Value::Object(fields)).await
    }
}

pub fn signing_input(nonce: &str, purpose: &str) -> String {
    if purpose.is_empty() {
        nonce.to_string()
    } else {
        format!("{nonce}\n{purpose}")
    }
}

/// base64url(SHA-256(text)), no padding - `purposeDigest` on the server.
pub fn purpose_digest(text: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(text.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signing_input_matches_server_format() {
        assert_eq!(signing_input("abc", ""), "abc");
        assert_eq!(signing_input("abc", "clip-redeem\nG"), "abc\nclip-redeem\nG");
    }

    #[test]
    fn purpose_digest_is_base64url_sha256() {
        // Node: createHash("sha256").update("hello").digest("base64url")
        assert_eq!(purpose_digest("hello"), "LPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ");
    }
}
