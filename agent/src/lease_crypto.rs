//! The client half of a lease: an ephemeral ML-KEM-1024 key, HKDF-SHA-384 and
//! AES-256-GCM, matching server/utils/pqc.ts. Used for Office clips (clip.rs)
//! and for the protected viewer's Tier E keys (viewer.rs).

// How a content key reaches this process without ever being sent in the clear:
//   1. we make a temporary ML-KEM key pair and send the server the public half;
//   2. the server "encapsulates" to it: a shared secret only we can recover, plus
//      the ciphertext that carries it (kemCiphertext);
//   3. both sides stretch the secret with HKDF into a "wrap key";
//   4. the server sends each segment's AES key encrypted under the wrap key.
// A "DEK" (data encryption key) is one segment's AES key.
use crate::device_api::purpose_digest;
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD as B64URL};
use base64::Engine;
use hkdf::Hkdf;
use ml_kem::{Ciphertext, Decapsulate, DecapsulationKey, EncapsulationKey, KeyExport, MlKem1024, Seed};
use sha2::Sha384;
use std::collections::HashMap;
use zeroize::Zeroizing;

/// A fresh ephemeral ML-KEM-1024 key pair for one lease; returns the private half (zeroizing on
/// drop) and the public half as base64url, the JWK `pub` value (server/utils/pqc.ts MlKemJwk).
///
/// Called by: open() in clip.rs, and TierESession::lease_key() in viewer.rs.
///
/// # Panics
/// Panics if the OS random source fails; there is no safe fallback for a lease key, so this does
/// not paper over it.
pub fn new_kem() -> (DecapsulationKey<MlKem1024>, String) {
    let mut seed = Zeroizing::new([0u8; 64]);
    getrandom::fill(seed.as_mut_slice()).expect("the system random source");
    let dk = DecapsulationKey::<MlKem1024>::from_seed(Seed::from(*seed));
    let public = B64URL.encode(dk.encapsulation_key().to_bytes());
    (dk, public)
}

/// What is signed for a lease (`prefix`: clip-lease or tier-e-lease). Matches
/// `leaseRequestDigest` in server/server/utils/device-auth.ts.
///
/// Called by: open() in clip.rs, and TierESession::lease_key() in viewer.rs.
pub fn lease_purpose(prefix: &str, license_id: &str, pub_b64url: &str, segment_ids: &[String], previous: Option<&str>) -> String {
    let digest = purpose_digest(&format!("{pub_b64url}\n{}\n{}", segment_ids.join(","), previous.unwrap_or("")));
    format!("{prefix}\n{license_id}\n{digest}")
}

/// Recovers a lease's segment keys: decapsulate the shared secret, HKDF it (salt empty, info
/// bound to `lease_id`), and unwrap each segment key. `wrapped` holds (segmentId, wrappedKey)
/// pairs; the result maps segmentId to its key, and each key is wiped when the map is dropped.
///
/// The contract mirrors `server/utils/pqc.ts` exactly; changing one side without the other breaks
/// every lease.
///
/// Called by: open() in clip.rs, and TierESession::handle() in viewer.rs.
///
/// # Errors
/// `Err` if the KEM ciphertext or a wrapped key is malformed, or a segment key does not unwrap
/// (wrong lease, tampered bytes).
// These are steps 2 to 4 at the top of this file.
pub fn unwrap_lease(
    dk: &DecapsulationKey<MlKem1024>,
    kem_ct_b64: &str,
    lease_id: &str,
    wrapped: &[(String, String)],
) -> Result<HashMap<String, Zeroizing<Vec<u8>>>, String> {
    let kem_ct = B64.decode(kem_ct_b64).map_err(|e| format!("kemCiphertext: {e}"))?;
    let kem_ct = Ciphertext::<MlKem1024>::try_from(kem_ct.as_slice())
        .map_err(|_| format!("kemCiphertext: wrong length {}", kem_ct.len()))?;
    // Decapsulation never says "wrong key": it then gives a different secret, and the AES-GCM
    // check below fails.
    let mut shared = dk.decapsulate(&kem_ct);
    // HKDF-SHA-384, empty salt, info = leaseId - pqc.ts `deriveLeaseWrapKey`.
    let mut wrap_key = Zeroizing::new([0u8; 32]);
    let expanded = Hkdf::<Sha384>::new(None, shared.as_slice()).expand(lease_id.as_bytes(), wrap_key.as_mut_slice());
    shared.as_mut_slice().fill(0);
    expanded.map_err(|_| "HKDF failed".to_string())?;
    // `.map(..)` yields a Result per item; collecting them into a
    // Result<HashMap, _> stops at the first error.
    wrapped
        .iter()
        .map(|(segment_id, key)| {
            let blob = B64.decode(key).map_err(|e| format!("wrappedKey: {e}"))?;
            Ok((segment_id.clone(), Zeroizing::new(decrypt_segment(wrap_key.as_slice(), &blob)?)))
        })
        .collect()
}

/// Decrypts one segment: AES-256-GCM over this repo's `iv || tag || ciphertext` wire layout (the
/// `aead` crate wants `ciphertext || tag`).
///
/// Called by: unwrap_lease() for the keys, open() in clip.rs and TierESession::handle() in
/// viewer.rs for the content.
///
/// # Errors
/// `Err` if the blob is too short, the key is not 32 bytes, or the GCM tag does not verify.
// AES-GCM both decrypts and verifies: any modified byte makes it fail.
pub fn decrypt_segment(key: &[u8], blob: &[u8]) -> Result<Vec<u8>, String> {
    // 12 bytes of IV and 16 of tag.
    if blob.len() < 28 {
        return Err("AES-GCM blob too short".into());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "AES-256 key must be 32 bytes".to_string())?;
    let nonce = Nonce::try_from(&blob[..12]).map_err(|_| "bad IV".to_string())?;
    // Reorder the bytes: the server writes iv|tag|ciphertext, the library expects
    // ciphertext|tag. `&blob[12..28]` is a slice (Python blob[12:28]).
    let mut ct_tag = Vec::with_capacity(blob.len() - 12);
    ct_tag.extend_from_slice(&blob[28..]);
    ct_tag.extend_from_slice(&blob[12..28]);
    cipher
        .decrypt(&nonce, ct_tag.as_slice())
        .map_err(|_| "AES-GCM authentication failed".to_string())
}

// The two helpers below play the server's part, so tests can run without one.
/// `pub(crate)` lets the tests in viewer.rs use the two helpers.
#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// iv || tag || ciphertext, as the server writes it.
    ///
    /// Called by: server_lease(), and tests here and in viewer.rs.
    pub(crate) fn server_encrypt(key: &[u8], plain: &[u8]) -> Vec<u8> {
        let mut iv = [0u8; 12];
        getrandom::fill(&mut iv).unwrap();
        let cipher = Aes256Gcm::new_from_slice(key).unwrap();
        let ct_tag = cipher.encrypt(&Nonce::try_from(&iv[..]).unwrap(), plain).unwrap();
        let (ct, tag) = ct_tag.split_at(ct_tag.len() - 16);
        [&iv[..], tag, ct].concat()
    }

    /// What the server does for a lease to `pub_b64url`: (kemCiphertext, wrapped keys).
    ///
    /// Called by: tests here and in viewer.rs.
    pub(crate) fn server_lease(pub_b64url: &str, lease_id: &str, deks: &[(&str, [u8; 32])]) -> (String, Vec<(String, String)>) {
        let bytes = B64URL.decode(pub_b64url).unwrap();
        let ek = EncapsulationKey::<MlKem1024>::new(&bytes.as_slice().try_into().unwrap()).unwrap();
        let mut m = [0u8; 32];
        getrandom::fill(&mut m).unwrap();
        let (ct, shared) = ek.encapsulate_deterministic(&m.into());
        let mut wrap = [0u8; 32];
        Hkdf::<Sha384>::new(None, shared.as_slice()).expand(lease_id.as_bytes(), &mut wrap).unwrap();
        let wrapped = deks.iter().map(|(id, dek)| (id.to_string(), B64.encode(server_encrypt(&wrap, dek)))).collect();
        (B64.encode(ct), wrapped)
    }

    /// The digest is Node's: tierELeasePurpose("L","PUB",["a","b"],"p") from tests/lib/drm.mjs.
    #[test]
    fn lease_purpose_matches_server() {
        assert_eq!(
            lease_purpose("tier-e-lease", "L", "PUB", &["a".into(), "b".into()], Some("p")),
            "tier-e-lease\nL\nzoSX6XQee6u25wEgZZ9baj6hA6Kjs53BKYEgyp2IsGg"
        );
        assert_eq!(
            lease_purpose("clip-lease", "L", "PUB", &["a".into(), "b".into()], None),
            format!("clip-lease\nL\n{}", crate::device_api::purpose_digest("PUB\na,b\n"))
        );
    }

    /// The keys the "server" wrapped come out, but only with the right lease id.
    #[test]
    fn unwrap_round_trip() {
        let (dk, public) = new_kem();
        let (kem_ct, wrapped) = server_lease(&public, "lease-1", &[("a", [1; 32]), ("b", [2; 32])]);
        let deks = unwrap_lease(&dk, &kem_ct, "lease-1", &wrapped).unwrap();
        assert_eq!(deks["a"].as_slice(), [1; 32]);
        assert_eq!(decrypt_segment(&deks["b"], &server_encrypt(&[2; 32], b"hello")).unwrap(), b"hello");
        // Bound to the lease id.
        assert!(unwrap_lease(&dk, &kem_ct, "lease-2", &wrapped).is_err());
    }

    /// One flipped bit, or a missing end, is an error.
    #[test]
    fn a_tampered_blob_is_refused() {
        let blob = server_encrypt(&[7; 32], b"hello");
        assert_eq!(decrypt_segment(&[7; 32], &blob).unwrap(), b"hello");
        let mut bad = blob.clone();
        bad[30] ^= 1;
        assert!(decrypt_segment(&[7; 32], &bad).is_err());
        assert!(decrypt_segment(&[7; 32], &blob[..20]).is_err());
    }
}
