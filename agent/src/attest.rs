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

// "Attestation" = a challenge/response login for the machine: ask the server for
// a one-time random number (nonce), sign it, send the signature back.
use crate::signer::{self, DeviceSigner};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;

// The request and response bodies as structs (serde library). `Serialize` = struct -> JSON,
// `Deserialize` = JSON -> struct. `<'a>` and `&'a str` mean the struct only
// borrows its strings instead of copying them. `skip_serializing_if` omits the
// field when it is None.
/// Body of `POST /api/attest/nonce`.
///
/// Called by: attest().
#[derive(Serialize)]
struct NonceRequest<'a> {
    /// The device asking, by the id the server gave it at enrollment.
    #[serde(rename = "deviceId")]
    device_id: &'a str,
}

/// The server's answer to `NonceRequest`.
#[derive(Deserialize)]
struct NonceResponse {
    /// A random value the server accepts once: signing it proves the key is here now, and that
    /// this is not a recording of an earlier login.
    nonce: String,
}

/// Body of `POST /api/attest`: the nonce, signed.
///
/// Called by: attest().
#[derive(Serialize)]
struct AttestRequest<'a> {
    /// The same device id the nonce was asked for.
    #[serde(rename = "deviceId")]
    device_id: &'a str,
    /// The nonce, sent back unchanged.
    nonce: &'a str,
    /// ML-DSA-87 signature over the nonce, base64.
    signature: String,
    /// ECDSA P-256 signature by the TPM over the same bytes, base64. Left out without a TPM.
    #[serde(rename = "tpmSignature", skip_serializing_if = "Option::is_none")]
    tpm_signature: Option<String>,
    /// The TPM's signed statement of how the PC booted. Left out when there is none.
    #[serde(skip_serializing_if = "Option::is_none")]
    quote: Option<crate::signer::Quote>,
}

// `Debug` makes the struct printable with {:?}.
#[derive(Deserialize, Serialize, Debug)]
/// The server's reply to a completed attestation: proof this device
/// signed the nonce, plus the short-lived bearer token Tier E needs.
///
/// The token is a 5-minute bearer token for its owner and is only ever
/// handed to the protected viewer page (`viewer.rs`), never to a browser
/// tab: a token in a tab would be Tier E without capture protection.
pub struct AttestResponse {
    /// Whether the server accepted the attestation.
    pub attested: bool,
    #[serde(rename = "deviceId")]
    /// The enrolled device this attests, as the server knows it.
    pub device_id: String,
    #[serde(rename = "verifiedAt")]
    /// When the server verified the signatures (ISO-8601).
    pub verified_at: String,
    /// Signed by the server; makes a session Tier E (threat model T-01). The
    /// protected viewer (viewer.rs) passes it to its page, which sends it with
    /// Tier E license requests. Short-lived: attest again to renew.
    #[serde(rename = "attestationToken")]
    pub attestation_token: String,
    #[serde(rename = "attestationExpiresAt")]
    /// When `attestation_token` expires (ISO-8601); attest again to renew.
    pub attestation_expires_at: String,
}

/// Runs the full attestation exchange: fetch a nonce, sign it with the device key, and return the
/// server's attestation response.
///
/// Auth is application-layer, not TLS-layer (see the module docs): plain HTTPS, then an ML-DSA
/// signature over the single-use nonce (empty purpose; see `device_api.rs`). When the signer has
/// a TPM half, its signature is sent too and the server requires both.
///
/// Called by: the `attest` command and the native host's `attest` message (main.rs), and the
/// protected viewer's `attest` bridge request (viewer.rs).
///
/// # Errors
/// Returns `Err` if the CA bundle cannot be read or parsed, the HTTP client cannot be built, the
/// nonce or attest request fails or returns a non-2xx status, the response cannot be parsed, or
/// signing fails.
// `.await` is JS `await`, written after the expression so it chains; `?` after it returns early
// on failure.
pub async fn attest(
    server_base_url: &str,
    ca_cert_path: &Path,
    signer: Arc<dyn DeviceSigner>,
) -> Result<AttestResponse, String> {
    // A signer that connects on first use has no device id until it has; this also gives the
    // reason (not enrolled, waiting for approval) instead of a refused nonce request.
    signer::ready(signer.clone()).await?;
    // Copied out, because `signer` itself is moved into signer::sign() below.
    let device_id = signer.device_id().to_string();
    let device_id = device_id.as_str();
    let ca_pem = std::fs::read(ca_cert_path).map_err(|e| format!("reading CA bundle: {e}"))?;
    let ca_cert =
        reqwest::Certificate::from_pem(&ca_pem).map_err(|e| format!("parsing CA bundle: {e}"))?;

    install_tls_provider();
    // Builder pattern: set options, then `build()`. The CA certificate added here is
    // what lets the client trust the server.
    let client = reqwest::Client::builder()
        .add_root_certificate(ca_cert)
        .build()
        .map_err(|e| format!("building HTTP client: {e}"))?;

    // Step 1: get the nonce. The declared type on the left tells `.json()` what to
    // parse into. `error_for_status` turns a 4xx/5xx into an Err.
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

    // Step 2: sign it (empty "purpose"; see device_api.rs).
    let signed = signer::sign(signer.clone(), nonce_res.nonce.clone(), String::new()).await?;
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);

    // Step 3: send the signature(s), base64-encoded.
    let attest_res: AttestResponse = client
        .post(format!("{server_base_url}/api/attest"))
        .json(&AttestRequest {
            device_id,
            nonce: &nonce_res.nonce,
            signature: b64(&signed.signature),
            tpm_signature: signed.tpm_signature.as_deref().map(b64),
            quote: signed.quote.clone(),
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
///
/// Called by: attest(), DeviceApi::new() (device_api.rs) and run_once() (enroll_client.rs), each
/// before building an HTTP client.
pub fn install_tls_provider() {
    // The provider is one setting for the whole process. A second call fails because it is
    // already set, which is fine, so the result is ignored.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

/// Checks the JSON that goes over the wire. No server needed: `cargo test`.
#[cfg(test)]
mod tests {
    use super::*;

    // The wire contract with server/api/attest.post.ts + device-auth.ts:
    // nonce request carries only deviceId; attest request carries deviceId,
    // nonce, base64 ML-DSA signature, and the TPM half only when present.
    // (Nodes' `deviceSigned` in tests/lib/drm.mjs builds the identical
    // fields; P6-01/P9-70 cover the live round-trip.)

    /// The nonce request carries nothing but the device id.
    #[test]
    fn nonce_request_serialises_device_id_only() {
        let v: serde_json::Value = serde_json::to_value(NonceRequest { device_id: "dev-1" }).unwrap();
        assert_eq!(v, serde_json::json!({"deviceId": "dev-1"}));
    }

    /// Without a TPM the field is absent, not `null`.
    #[test]
    fn attest_request_omits_tpm_signature_when_absent() {
        let v = serde_json::to_value(AttestRequest {
            device_id: "dev-1",
            nonce: "n-1",
            signature: "AAAA".into(),
            tpm_signature: None,
            quote: None,
        })
        .unwrap();
        assert_eq!(v, serde_json::json!({"deviceId": "dev-1", "nonce": "n-1", "signature": "AAAA"}));
        assert!(v.get("tpmSignature").is_none());
    }

    /// With a TPM its signature is sent under the server's name for it.
    #[test]
    fn attest_request_includes_tpm_signature_when_present() {
        let v = serde_json::to_value(AttestRequest {
            device_id: "dev-1",
            nonce: "n-1",
            signature: "AAAA".into(),
            tpm_signature: Some("BBBB".into()),
            quote: None,
        })
        .unwrap();
        assert_eq!(v["tpmSignature"], "BBBB");
    }

    /// The camelCase names in the server's JSON reach the right fields.
    #[test]
    fn attest_response_parses_server_shape() {
        let body = r#"{
            "attested": true,
            "deviceId": "dev-1",
            "verifiedAt": "2026-01-01T00:00:00Z",
            "attestationToken": "tok",
            "attestationExpiresAt": "2026-01-01T00:05:00Z"
        }"#;
        let r: AttestResponse = serde_json::from_str(body).unwrap();
        assert!(r.attested);
        assert_eq!(r.device_id, "dev-1");
        assert_eq!(r.attestation_token, "tok");
        assert_eq!(r.attestation_expires_at, "2026-01-01T00:05:00Z");
    }
}
