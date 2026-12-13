//! plan.md §6 device attestation, client side. Deliberately plain HTTPS
//! (no client certificate): rustls - what `reqwest`'s default TLS backend
//! uses - cannot present an ML-DSA client certificate at the TLS layer
//! (confirmed directly: `Identity::from_pem` on this repo's real device
//! key/cert rejects it with "failed to parse private key as RSA, ECDSA,
//! or EdDSA" - ML-DSA isn't in that list). So device authentication for
//! attestation happens at the *application* layer instead: sign a
//! server-issued nonce with the ML-DSA device key, exactly what
//! `server/api/attest.post.ts` verifies. See CLAUDE.md "Tier E device
//! attestation" for the full writeup; don't reintroduce a client-cert
//! attempt here without re-checking whether rustls has gained ML-DSA
//! support.

use crate::signer::{self, DeviceSigner};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;

#[derive(Serialize)]
struct NonceRequest<'a> {
    #[serde(rename = "deviceId")]
    device_id: &'a str,
}

#[derive(Deserialize)]
struct NonceResponse {
    nonce: String,
}

#[derive(Serialize)]
struct AttestRequest<'a> {
    #[serde(rename = "deviceId")]
    device_id: &'a str,
    nonce: &'a str,
    signature: String,
    #[serde(rename = "tpmSignature", skip_serializing_if = "Option::is_none")]
    tpm_signature: Option<String>,
}

#[derive(Deserialize, Serialize, Debug)]
pub struct AttestResponse {
    pub attested: bool,
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "verifiedAt")]
    pub verified_at: String,
    /// Signed by the server; makes a browser session Tier E (threat model
    /// T-01). The extension hands it to the viewer, which sends it with Tier
    /// E license and lease requests. Short-lived: attest again to renew.
    #[serde(rename = "attestationToken")]
    pub attestation_token: String,
    #[serde(rename = "attestationExpiresAt")]
    pub attestation_expires_at: String,
}

pub async fn attest(
    server_base_url: &str,
    ca_cert_path: &Path,
    signer: Arc<dyn DeviceSigner>,
) -> Result<AttestResponse, String> {
    let device_id = signer.device_id().to_string();
    let device_id = device_id.as_str();
    let ca_pem = std::fs::read(ca_cert_path).map_err(|e| format!("reading CA bundle: {e}"))?;
    let ca_cert =
        reqwest::Certificate::from_pem(&ca_pem).map_err(|e| format!("parsing CA bundle: {e}"))?;

    install_tls_provider();
    let client = reqwest::Client::builder()
        .add_root_certificate(ca_cert)
        .build()
        .map_err(|e| format!("building HTTP client: {e}"))?;

    let nonce_res: NonceResponse = client
        .post(format!("{server_base_url}/api/attest/nonce"))
        .json(&NonceRequest { device_id })
        .send()
        .await
        .map_err(|e| format!("nonce request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("nonce request returned an error status: {e}"))?
        .json()
        .await
        .map_err(|e| format!("parsing nonce response: {e}"))?;

    let signed = signer::sign(signer.clone(), nonce_res.nonce.clone(), String::new()).await?;
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);

    let attest_res: AttestResponse = client
        .post(format!("{server_base_url}/api/attest"))
        .json(&AttestRequest {
            device_id,
            nonce: &nonce_res.nonce,
            signature: b64(&signed.signature),
            tpm_signature: signed.tpm_signature.as_deref().map(b64),
        })
        .send()
        .await
        .map_err(|e| format!("attest request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("attest request returned an error status: {e}"))?
        .json()
        .await
        .map_err(|e| format!("parsing attest response: {e}"))?;

    Ok(attest_res)
}

/// The server only accepts the hybrid PQ key exchange (threat model T-10);
/// aws-lc-rs is the rustls provider that offers X25519MLKEM768 (and prefers
/// it). Idempotent: every HTTP client in the agent calls this first.
pub fn install_tls_provider() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}
