//! The protected viewer's own check of the server certificate (threat model T-20).
//!
//! WebView2 trusts whatever the signed-in user's root store trusts, and a user can add a root there
//! without being an administrator. So before the agent answers a request for a key, it asks the
//! browser which chain it accepted and verifies that against the machine's CA bundle alone, the same
//! roots the agent's own HTTPS client uses.

use std::sync::Arc;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rustls::client::danger::ServerCertVerifier;
use rustls::client::WebPkiServerVerifier;
use rustls::pki_types::{pem::PemObject, CertificateDer, ServerName, UnixTime};

/// Verifies `chain_der` (leaf first) as a server certificate for `host`, trusting only the roots in
/// `ca_bundle_pem`.
pub fn verify_chain(ca_bundle_pem: &[u8], chain_der: &[Vec<u8>], host: &str) -> Result<(), String> {
    let mut roots = rustls::RootCertStore::empty();
    for c in CertificateDer::pem_slice_iter(ca_bundle_pem) {
        roots.add(c.map_err(|e| format!("CA bundle: {e}"))?).map_err(|e| format!("CA bundle: {e}"))?;
    }
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let verifier = WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider)
        .build()
        .map_err(|e| format!("CA bundle: {e}"))?;
    let (leaf, rest) = chain_der.split_first().ok_or("no server certificate")?;
    let rest: Vec<CertificateDer> = rest.iter().map(|der| CertificateDer::from(der.as_slice())).collect();
    let name = ServerName::try_from(host).map_err(|e| format!("server name: {e}"))?;
    verifier
        .verify_server_cert(&CertificateDer::from(leaf.as_slice()), &rest, &name, &[], UnixTime::now())
        .map(|_| ())
        .map_err(|e| format!("server certificate: {e}"))
}

/// The same check on the reply of the DevTools method `Network.getCertificate` for `origin`:
/// `{"tableNames": [base64 DER, leaf first]}`. Anything else fails.
pub fn check_reply(ca_bundle_pem: &[u8], origin: &str, reply_json: &str) -> Result<(), String> {
    let url = reqwest::Url::parse(origin).map_err(|e| format!("server address: {e}"))?;
    let host = url.host_str().ok_or("server address has no host")?;
    // An IPv6 address carries brackets in a URL and none in a certificate name.
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let reply: serde_json::Value = serde_json::from_str(reply_json).map_err(|e| format!("certificate reply: {e}"))?;
    let chain = reply["tableNames"]
        .as_array()
        .ok_or("the browser reported no server certificate")?
        .iter()
        .map(|c| B64.decode(c.as_str().unwrap_or("")).map_err(|e| format!("certificate reply: {e}")))
        .collect::<Result<Vec<_>, _>>()?;
    verify_chain(ca_bundle_pem, &chain, host)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;
    use rcgen::{BasicConstraints, CertificateParams, IsCa, Issuer, KeyPair};

    struct Ca {
        pem: String,
        der: Vec<u8>,
        issuer: Issuer<'static, KeyPair>,
    }

    fn ca() -> Ca {
        let mut params = CertificateParams::new(Vec::new()).unwrap();
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let key = KeyPair::generate().unwrap();
        let cert = params.self_signed(&key).unwrap();
        Ca { pem: cert.pem(), der: cert.der().to_vec(), issuer: Issuer::new(params, key) }
    }

    fn chain(ca: &Ca, name: &str) -> Vec<Vec<u8>> {
        let key = KeyPair::generate().unwrap();
        let leaf = CertificateParams::new(vec![name.to_string()]).unwrap().signed_by(&key, &ca.issuer).unwrap();
        vec![leaf.der().to_vec(), ca.der.clone()]
    }

    #[test]
    fn a_chain_to_the_bundle_passes() {
        let ours = ca();
        assert_eq!(verify_chain(ours.pem.as_bytes(), &chain(&ours, "drm.local"), "drm.local"), Ok(()));
    }

    #[test]
    fn another_root_another_name_and_nothing_fail() {
        let ours = ca();
        let theirs = ca();
        let bundle = ours.pem.as_bytes();
        assert!(verify_chain(bundle, &chain(&theirs, "drm.local"), "drm.local").is_err());
        assert!(verify_chain(bundle, &chain(&ours, "other.local"), "drm.local").is_err());
        assert!(verify_chain(bundle, &[], "drm.local").is_err());
        assert!(verify_chain(b"", &chain(&ours, "drm.local"), "drm.local").is_err());
    }

    #[test]
    fn the_browsers_reply_is_checked_for_the_origins_host() {
        let ours = ca();
        let names: Vec<String> = chain(&ours, "drm.local").iter().map(|der| B64.encode(der)).collect();
        let reply = serde_json::json!({ "tableNames": names }).to_string();
        assert_eq!(check_reply(ours.pem.as_bytes(), "https://drm.local:8443", &reply), Ok(()));
        assert!(check_reply(ours.pem.as_bytes(), "https://other.local", &reply).is_err());
        for bad in ["", "{}", r#"{"tableNames":[]}"#, r#"{"tableNames":["not base64!"]}"#] {
            assert!(check_reply(ours.pem.as_bytes(), "https://drm.local", bad).is_err(), "{bad}");
        }
    }
}
