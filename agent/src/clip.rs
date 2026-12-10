//! Clip grants for the Office add-in (plan.md §6 "Clip to Word /
//! PowerPoint" + §7). The add-in never talks to the server and never sees
//! a key: it asks this agent (over the named pipe, `pipe.rs`) to
//!
//! - `pending`: list the device owner's unredeemed grants for an app;
//! - `redeem`: claim one, getting back a *package* - the clip license plus
//!   the segment ciphertext, no keys - which the add-in stores in the
//!   document (Word: a CustomXMLPart);
//! - `open`: lease keys for a package and return the plaintext to render.
//!   Called again at 80% of the lease TTL to renew; every call is a fresh
//!   server-side re-check (revocation, window, addressing), exactly like a
//!   browser lease.
//!
//! Keys only ever exist inside `open`: the ML-KEM decapsulation key, the
//! derived wrap key and the segment DEKs are dropped before it returns.
//! The only state kept between calls is the lease chain (licenseId ->
//! last leaseId), so renewals bump `renewalCount` server-side.

use crate::device_api::{purpose_digest, DeviceApi};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD as B64URL};
use base64::Engine;
use hkdf::Hkdf;
use ml_kem::{Ciphertext, Decapsulate, DecapsulationKey, KeyExport, MlKem768, Seed};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::Sha384;
use std::collections::HashMap;
use std::sync::Mutex;

/// What `redeem` returns and the add-in persists in the document. Holds
/// no key material - the ciphertext is useless without a lease, and a
/// lease can only be obtained by the device the license is bound to.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClipPackage {
    pub grant_id: String,
    pub license_id: String,
    pub license: String,
    pub content_id: String,
    pub title: String,
    pub tier: String,
    pub target_app: String,
    pub expires_at: String,
    pub segments: Vec<PackageSegment>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PackageSegment {
    pub segment_id: String,
    pub index: u32,
    pub kind: String,
    /// base64 of iv(12) || tag(16) || ciphertext, as stored server-side.
    pub ciphertext: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpenedClip {
    pub license_id: String,
    pub lease_id: String,
    pub expires_at: String,
    /// When the add-in should call `open` again: 80% of the lease TTL
    /// (plan.md §3 step 3), measured from now.
    pub renew_after_ms: u64,
    pub paragraphs: Vec<Paragraph>,
}

#[derive(Serialize, Debug)]
pub struct Paragraph {
    pub index: u32,
    pub text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeaseResponse {
    lease_id: String,
    kem_ciphertext: String,
    expires_at: String,
    segments: Vec<WrappedKey>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WrappedKey {
    segment_id: String,
    wrapped_key: String,
}

#[derive(Default)]
pub struct ClipState {
    last_lease: Mutex<HashMap<String, String>>,
}

pub async fn pending(api: &DeviceApi, target_app: &str) -> Result<Value, String> {
    check_target_app(target_app)?;
    let mut fields = Map::new();
    fields.insert("targetApp".into(), json!(target_app));
    api.signed_post("/api/clip/pending", &format!("clip-pending\n{target_app}"), fields).await
}

pub async fn redeem(api: &DeviceApi, grant_id: &str) -> Result<ClipPackage, String> {
    let mut fields = Map::new();
    fields.insert("grantId".into(), json!(grant_id));
    api.signed_post("/api/clip/redeem", &format!("clip-redeem\n{grant_id}"), fields).await
}

pub async fn open(api: &DeviceApi, state: &ClipState, pkg: &ClipPackage) -> Result<OpenedClip, String> {
    let segment_ids: Vec<String> = pkg.segments.iter().map(|s| s.segment_id.clone()).collect();
    let previous = state.last_lease.lock().unwrap().get(&pkg.license_id).cloned();

    // Fresh ephemeral ML-KEM-768 keypair per lease.
    let mut seed = [0u8; 64];
    getrandom::fill(&mut seed).map_err(|e| format!("getrandom: {e}"))?;
    let dk = DecapsulationKey::<MlKem768>::from_seed(Seed::from(seed));
    seed.fill(0);
    let pub_b64url = B64URL.encode(dk.encapsulation_key().to_bytes());

    let purpose = clip_lease_purpose(&pkg.license_id, &pub_b64url, &segment_ids, previous.as_deref());
    let mut fields = Map::new();
    fields.insert("licenseId".into(), json!(pkg.license_id));
    // Same JWK shape the browser sends (server/utils/pqc.ts MlKemJwk).
    fields.insert("clientKemPub".into(), json!({ "kty": "AKP", "alg": "ML-KEM-768", "pub": pub_b64url }));
    fields.insert("segmentIds".into(), json!(segment_ids));
    if let Some(p) = &previous {
        fields.insert("previousLeaseId".into(), json!(p));
    }
    let lease: LeaseResponse = api.signed_post("/api/clip/lease", &purpose, fields).await?;

    let kem_ct = B64.decode(&lease.kem_ciphertext).map_err(|e| format!("kemCiphertext: {e}"))?;
    let kem_ct = Ciphertext::<MlKem768>::try_from(kem_ct.as_slice())
        .map_err(|_| format!("kemCiphertext: wrong length {}", kem_ct.len()))?;
    let shared = dk.decapsulate(&kem_ct);
    let wrap_key = derive_lease_wrap_key(shared.as_slice(), &lease.lease_id);

    let mut paragraphs = Vec::with_capacity(pkg.segments.len());
    for seg in &pkg.segments {
        let wrapped = lease
            .segments
            .iter()
            .find(|w| w.segment_id == seg.segment_id)
            .ok_or_else(|| format!("lease has no key for segment {}", seg.segment_id))?;
        let mut dek = aes_gcm_decrypt(&wrap_key, &B64.decode(&wrapped.wrapped_key).map_err(|e| e.to_string())?)?;
        let plain = aes_gcm_decrypt(&dek, &B64.decode(&seg.ciphertext).map_err(|e| e.to_string())?);
        dek.fill(0);
        let text = String::from_utf8(plain?).map_err(|_| format!("segment {} is not UTF-8 text", seg.index))?;
        paragraphs.push(Paragraph { index: seg.index, text });
    }

    state.last_lease.lock().unwrap().insert(pkg.license_id.clone(), lease.lease_id.clone());
    Ok(OpenedClip {
        license_id: pkg.license_id.clone(),
        renew_after_ms: renew_after_ms(&lease.expires_at),
        lease_id: lease.lease_id,
        expires_at: lease.expires_at,
        paragraphs,
    })
}

/// Forget the lease chain for a clip (document closed / region reverted).
pub fn close(state: &ClipState, license_id: &str) {
    state.last_lease.lock().unwrap().remove(license_id);
}

fn check_target_app(app: &str) -> Result<(), String> {
    match app {
        "word" | "ppt" => Ok(()),
        _ => Err("targetApp must be 'word' or 'ppt'".into()),
    }
}

/// Must match `clipLeasePurpose` in server/server/api/clip/lease.post.ts.
fn clip_lease_purpose(license_id: &str, pub_b64url: &str, segment_ids: &[String], previous: Option<&str>) -> String {
    let digest = purpose_digest(&format!("{pub_b64url}\n{}\n{}", segment_ids.join(","), previous.unwrap_or("")));
    format!("clip-lease\n{license_id}\n{digest}")
}

/// HKDF-SHA-384, empty salt, info = leaseId, 32 bytes - server/utils/pqc.ts
/// `deriveLeaseWrapKey`.
fn derive_lease_wrap_key(shared: &[u8], lease_id: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    Hkdf::<Sha384>::new(None, shared)
        .expand(lease_id.as_bytes(), &mut out)
        .expect("32 bytes is a valid HKDF-SHA-384 output length");
    out
}

/// This repo's wire convention is iv(12) || tag(16) || ciphertext; the
/// `aead` API wants ciphertext || tag.
fn aes_gcm_decrypt(key: &[u8], blob: &[u8]) -> Result<Vec<u8>, String> {
    if blob.len() < 28 {
        return Err("AES-GCM blob too short".into());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "AES-256 key must be 32 bytes".to_string())?;
    let nonce = Nonce::try_from(&blob[..12]).map_err(|_| "bad IV".to_string())?;
    let mut ct_tag = Vec::with_capacity(blob.len() - 12);
    ct_tag.extend_from_slice(&blob[28..]);
    ct_tag.extend_from_slice(&blob[12..28]);
    cipher
        .decrypt(&nonce, ct_tag.as_slice())
        .map_err(|_| "AES-GCM authentication failed".to_string())
}

fn renew_after_ms(expires_at: &str) -> u64 {
    let Some(expiry) = parse_rfc3339_ms(expires_at) else { return 60_000 };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    ((expiry - now).max(0) as f64 * 0.8) as u64
}

/// Parses the `YYYY-MM-DDTHH:MM:SS(.fff)Z` form JSON.stringify(Date)
/// produces. Not a general RFC 3339 parser - the server only emits UTC.
fn parse_rfc3339_ms(s: &str) -> Option<i64> {
    let s = s.strip_suffix('Z')?;
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let (hms, frac) = time.split_once('.').unwrap_or((time, "0"));
    let mut t = hms.split(':').map(|p| p.parse::<i64>().ok());
    let (hh, mm, ss) = (t.next()??, t.next()??, t.next()??);
    let ms: i64 = format!("{frac:0<3}")[..3].parse().ok()?;
    // Days from civil (Howard Hinnant's algorithm).
    let (y2, m2) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 86400 + hh * 3600 + mm * 60 + ss) * 1000) + ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::Aead;

    #[test]
    fn parses_json_dates() {
        assert_eq!(parse_rfc3339_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_rfc3339_ms("2026-12-08T18:22:35.330Z"), Some(1_796_754_155_330));
        assert_eq!(parse_rfc3339_ms("2000-03-01T00:00:00Z"), Some(951_868_800_000));
    }

    #[test]
    fn aes_gcm_wire_format_round_trips() {
        let key = [7u8; 32];
        let iv = [9u8; 12];
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let ct_tag = cipher.encrypt(&Nonce::try_from(&iv[..]).unwrap(), b"hello".as_ref()).unwrap();
        let (ct, tag) = ct_tag.split_at(ct_tag.len() - 16);
        let blob = [&iv[..], tag, ct].concat();
        assert_eq!(aes_gcm_decrypt(&key, &blob).unwrap(), b"hello");
        let mut bad = blob.clone();
        bad[30] ^= 1;
        assert!(aes_gcm_decrypt(&key, &bad).is_err());
    }

    #[test]
    fn lease_purpose_matches_server_shape() {
        let p = clip_lease_purpose("L", "PUB", &["a".into(), "b".into()], None);
        assert_eq!(p, format!("clip-lease\nL\n{}", purpose_digest("PUB\na,b\n")));
    }
}
