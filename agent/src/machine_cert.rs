//! The company machine certificate (site/history/fleet-enrollment-design.md).
//!
//! Intune or AD CS puts a certificate for this PC in `LocalMachine\My`. Showing it
//! when the service asks to be enrolled lets the server admit the machine with no
//! one approving it. The service runs as SYSTEM, which can use a machine key
//! (silently, like user_cert.rs does for the person's key).
//!
//! The server checks the signature in the encodings a TLS client would use, so
//! the signing goes through the same CNG code (rustls-cng): ECDSA as DER,
//! RSA as PSS with SHA-256.
//!
//! Used by run_once() in enroll_client.rs.

// `LocalMachine\\My` is Windows' store for the computer's own certificates. AD CS is Microsoft's
// certificate server and Intune its device management; either can fill that store. CNG is Windows'
// crypto API: we hold a handle to the private key and ask Windows to sign.

use rustls::sign::SigningKey;
use rustls::SignatureScheme;
use rustls_cng::signer::CngSigningKey;
use rustls_cng::store::{CertStore, CertStoreType};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use x509_cert::der::Decode;
use x509_cert::Certificate;

/// A usable machine certificate: what the server is shown, and the key to sign with.
pub struct MachineCert {
    /// The leaf first. Only the leaf is sent: the server holds the company CAs.
    pub chain: Vec<Vec<u8>>,
    /// SHA-256 of the leaf, lowercase hex: the digest both signatures commit to.
    pub leaf_sha256_hex: String,
    /// A handle to the private key, which stays in Windows.
    key: CngSigningKey,
}

/// Signing with the certificate's key.
impl MachineCert {
    /// A signature the server's `checkMachineCert` accepts, over exactly `data`.
    ///
    /// Called by: run_once() in enroll_client.rs.
    ///
    /// # Errors
    /// `Err` if the key is of another type, or Windows can't sign.
    pub fn sign(&self, data: &[u8]) -> Result<Vec<u8>, String> {
        // What the server accepts; choose_scheme() takes the first that fits this key.
        let offered = [
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::RSA_PSS_SHA256,
        ];
        let signer = self
            .key
            .choose_scheme(&offered)
            .ok_or("the machine certificate's key type is not supported (use ECDSA P-256/P-384 or RSA)")?;
        signer.sign(data).map_err(|e| format!("signing with the machine certificate: {e}"))
    }
}

/// Of `(not_before, not_after)` pairs (Unix seconds), the one valid at `now` that
/// ends last. Expired and not-yet-valid ones are skipped.
///
/// Returns its position in `pairs`.
///
/// Called by: find().
pub fn pick_latest(now: u64, pairs: &[(u64, u64)]) -> Option<usize> {
    pairs
        .iter()
        .enumerate()
        .filter(|(_, (from, to))| *from <= now && now <= *to)
        .max_by_key(|(_, (_, to))| *to)
        .map(|(i, _)| i)
}

/// The newest valid certificate in `LocalMachine\My` issued by a CA whose name is
/// `issuer_cn`, and whose private key this process can use.
///
/// Called by: run_once() in enroll_client.rs, when the settings name a company CA.
///
/// # Errors
/// `Err` if the store can't be read, or no certificate in it will do.
pub fn find(issuer_cn: &str) -> Result<MachineCert, String> {
    let store = CertStore::open(CertStoreType::LocalMachine, "my").map_err(|e| format!("opening LocalMachine\\My: {e}"))?;
    let contexts = store.find_by_issuer_str(issuer_cn).map_err(|e| format!("searching LocalMachine\\My: {e}"))?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);

    // Certificates that parse, with their dates; keep the index into `contexts`.
    let mut found = Vec::new();
    for (i, ctx) in contexts.iter().enumerate() {
        let Ok(cert) = Certificate::from_der(ctx.as_der()) else { continue };
        let v = cert.tbs_certificate().validity();
        found.push((i, (v.not_before.to_unix_duration().as_secs(), v.not_after.to_unix_duration().as_secs())));
    }
    // Try the best first; a certificate whose key can't be opened is skipped for the next.
    let mut left: Vec<_> = found;
    while let Some(best) = pick_latest(now, &left.iter().map(|(_, p)| *p).collect::<Vec<_>>()) {
        let (i, _) = left.remove(best);
        let ctx = &contexts[i];
        // Silent: a service must never wait on a Windows dialog.
        let Ok(key) = ctx.acquire_key(true) else { continue };
        let Ok(key) = CngSigningKey::new(key) else { continue };
        let leaf = ctx.as_der().to_vec();
        let leaf_sha256_hex = Sha256::digest(&leaf).iter().map(|b| format!("{b:02x}")).collect();
        return Ok(MachineCert { chain: vec![leaf], leaf_sha256_hex, key });
    }
    Err(format!("no valid certificate from \"{issuer_cn}\" with a usable key in LocalMachine\\My"))
}

/// Only the choice between dates; the store itself needs a real machine certificate.
#[cfg(test)]
mod tests {
    use super::*;

    /// Expired and future certificates lose, whatever their end date.
    #[test]
    fn latest_unexpired_candidate_wins() {
        let now = 1_000;
        // (not_before, not_after)
        let pairs = [(0, 500), (900, 2_000), (100, 3_000), (1_500, 9_000), (0, 2_500)];
        // 0 expired, 3 not valid yet; of 1, 2 and 4 the latest not_after is index 2.
        assert_eq!(pick_latest(now, &pairs), Some(2));
        assert_eq!(pick_latest(now, &[(0, 10), (2_000, 3_000)]), None);
        assert_eq!(pick_latest(now, &[]), None);
    }
}
