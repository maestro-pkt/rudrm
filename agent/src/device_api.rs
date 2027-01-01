//! Device-signed requests to the server (milestone 7's clip routes). Same
//! application-layer device authentication as `attest.rs` - rustls can't
//! present an ML-DSA client cert, see that module's doc - generalized with
//! a *purpose* string bound into the signature, so a signature captured
//! for one action can't be replayed as another. Wire format, matching
//! `server/server/utils/device-auth.ts`: sign the UTF-8 bytes of
//! `"{nonce}\n{purpose}"` with the device's ML-DSA-87 key.
//!
//! The clip routes also need the *person*: since 2026-12-10 the client
//! presents their RUDRM certificate from the Windows store over mTLS
//! (user_cert.rs). The device signature says which machine; the certificate
//! says who.

// An HTTPS client whose requests carry proof of which device is calling.
use crate::signer::{self, DeviceSigner};
use base64::Engine;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::Arc;

/// An HTTPS client whose requests carry device proof: the connection pool, the server base URL,
/// and the signer that proves the machine.
///
/// Optionally also presents the person's client certificate over mTLS (the clip routes need it;
/// the viewer and the boot report send only signatures).
pub struct DeviceApi {
    /// The HTTP client; it keeps connections open and reuses them.
    client: reqwest::Client,
    /// Server base URL, without a trailing slash.
    server: String,
    /// Signs the proof each request carries.
    signer: Arc<dyn DeviceSigner>,
}

/// An HTTP client builder that trusts every certificate in the bundle: there
/// may be an old and a new root.
///
/// Called by: DeviceApi::new(), and run_once() in enroll_client.rs.
///
/// # Errors
/// `Err` if the bundle can't be parsed or holds no certificate.
pub fn trusting(ca_pem: &[u8]) -> Result<reqwest::ClientBuilder, String> {
    let certs = reqwest::Certificate::from_pem_bundle(ca_pem).map_err(|e| format!("parsing CA bundle: {e}"))?;
    if certs.is_empty() {
        return Err("parsing CA bundle: no certificate in it".into());
    }
    // `fold` starts with an empty builder and adds one certificate at a time.
    Ok(certs.into_iter().fold(reqwest::Client::builder(), |b, c| b.add_root_certificate(c)))
}

impl DeviceApi {
    /// Builds the client against `server`, trusting `ca_bundle` and signing with `signer`.
    ///
    /// `user`: the person's certificate to present over mTLS. The clip routes refuse requests
    /// without one; the viewer passes `None`.
    ///
    /// Called by: follow_identity() in pipe.rs, run() in viewer.rs and report_boot() in
    /// enroll_client.rs.
    ///
    /// # Errors
    /// `Err` if the CA bundle cannot be read or parsed, or the client cannot be built.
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
                trusting(&ca_pem)?.build()
            }
            // reqwest can't use a Windows-held key itself, so build the TLS configuration
            // with rustls and hand it over ready-made.
            Some(u) => {
                use rustls::pki_types::{pem::PemObject, CertificateDer};
                use rustls_cng::config::WithClientCngCredentials;
                let mut roots = rustls::RootCertStore::empty();
                for c in CertificateDer::pem_slice_iter(&ca_pem) {
                    roots.add(c.map_err(|e| format!("parsing CA bundle: {e}"))?).map_err(|e| format!("CA bundle: {e}"))?;
                }
                let tls = rustls::ClientConfig::builder()
                    .with_root_certificates(roots)
                    // Windows does the handshake's signature; the private key never enters this
                    // process.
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

    /// Whether the server signs this client's person in (`GET /api/session`).
    ///
    /// Called by: accepted() in pipe.rs, to choose between a person's old and new certificate.
    pub async fn signed_in(&self) -> bool {
        let Ok(res) = self.client.get(format!("{}/api/session", self.server)).send().await else { return false };
        res.json::<Value>().await.is_ok_and(|v| v["signedIn"] == true)
    }

    // Generic POST: `T` is the expected response type (a template parameter).
    // `DeserializeOwned` = "T can be parsed from JSON and doesn't borrow from it".
    /// Sends JSON to `path` and parses the JSON reply. A refusal becomes an error that holds the
    /// server's own reason.
    ///
    /// Called by: proof() and signed_post().
    ///
    /// # Errors
    /// `Err` if the server can't be reached, answers with an error status, or sends unexpected
    /// JSON.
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

    /// A request the person's certificate alone authorizes (no device proof).
    ///
    /// Called by: submit() in submit.rs.
    ///
    /// # Errors
    /// As for the request itself.
    pub async fn post<T: DeserializeOwned>(&self, path: &str, body: &Value) -> Result<T, String> {
        self.post_json(path, body).await
    }

    /// `deviceId`, `nonce`, `signature` (and `tpmSignature`): a fresh nonce,
    /// signed over `purpose` (`DeviceSignedFields` on the server).
    ///
    /// Called by: signed_post(), and run() in viewer.rs for the page's `tier-e-lease-key` request
    /// (the page sends that proof itself).
    ///
    /// # Errors
    /// `Err` if there is no signer yet, or the nonce or the signature can't be had.
    pub async fn proof(&self, purpose: &str) -> Result<Map<String, Value>, String> {
        // A struct may be declared inside a function when only it needs it.
        /// The reply of `/api/attest/nonce`.
        #[derive(serde::Deserialize)]
        struct Nonce {
            /// A one-time value from the server.
            nonce: String,
        }
        // First: a deferred signer has no device id until it is connected.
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
        if let Some(quote) = &signed.quote {
            fields.insert("quote".into(), serde_json::json!(quote));
        }
        Ok(fields)
    }

    /// POST `path` with `fields` plus the device's proof over `purpose`.
    ///
    /// Called by: the clip functions (clip.rs) and report_boot() (enroll_client.rs).
    ///
    /// # Errors
    /// As for proof() and the request itself.
    pub async fn signed_post<T: DeserializeOwned>(
        &self,
        path: &str,
        purpose: &str,
        // Taken by value (moved in), so it can be modified and reused as the body.
        // `extend` is dict.update() / Object.assign().
        mut fields: Map<String, Value>,
    ) -> Result<T, String> {
        fields.extend(self.proof(purpose).await?);
        self.post_json(path, &Value::Object(fields)).await
    }
}

/// The exact bytes that get signed: the bare nonce, or `nonce` plus a newline plus the purpose.
///
/// This is a wire contract with `server/utils/device-auth.ts` and must match it byte for byte;
/// the empty purpose is the attestation case (`attest.rs`). Changing either side without the
/// other breaks every device-signed route.
///
/// Called by: the signers (signer.rs, device_service.rs) and run_once() in enroll_client.rs.
pub fn signing_input(nonce: &str, purpose: &str) -> String {
    if purpose.is_empty() {
        nonce.to_string()
    } else {
        format!("{nonce}\n{purpose}")
    }
}

/// base64url(SHA-256(text)), no padding - `purposeDigest` on the server.
///
/// Called by: lease_purpose() in lease_crypto.rs and request_purpose() in enroll_client.rs.
pub fn purpose_digest(text: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(text.as_bytes()))
}

/// The two functions the server has its own copy of.
#[cfg(test)]
mod tests {
    use super::*;

    /// An empty purpose adds no newline.
    #[test]
    fn signing_input_matches_server_format() {
        assert_eq!(signing_input("abc", ""), "abc");
        assert_eq!(signing_input("abc", "clip-redeem\nG"), "abc\nclip-redeem\nG");
    }

    /// Compared with a value computed in Node.
    #[test]
    fn purpose_digest_is_base64url_sha256() {
        // Node: createHash("sha256").update("hello").digest("base64url")
        assert_eq!(purpose_digest("hello"), "LPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ");
    }
}
