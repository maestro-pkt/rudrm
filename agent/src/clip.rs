//! Clip grants for the Office add-in (plan.md §6 "Clip to Word /
//! PowerPoint" + §7). The add-in never talks to the server and never sees
//! a key: it asks this agent (over the named pipe, `pipe.rs`) to
//!
//! - `pending`: list the signed-in person's unredeemed grants for an app;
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

// A "clip" is a piece of protected content pasted into Office. The structs below
// mirror the server's JSON; rename_all = "camelCase" maps `grant_id` to
// "grantId".
use crate::device_api::DeviceApi;
use crate::lease_crypto::{decrypt_segment, lease_purpose, new_kem, unwrap_lease};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::Mutex;

/// What `redeem` returns and the add-in persists in the document. Holds
/// no key material - the ciphertext is useless without a lease, and a
/// lease can only be obtained by the person and device the license is bound to.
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
// What goes back to the add-in: plain text, plus when to ask again.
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

// The server's reply to a lease request. `default`: a missing field is None.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeaseResponse {
    lease_id: String,
    kem_ciphertext: String,
    expires_at: String,
    segments: Vec<WrappedKey>,
    /// A snippet clip: keep only this much of the text (from the grant,
    /// server-side - the package in the document never decides it).
    #[serde(default)]
    trim: Option<Trim>,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Trim {
    start_index: u32,
    start_offset: usize,
    end_index: u32,
    end_offset: usize,
}

/// Cuts the first and last paragraph down to the selected text. Offsets are
/// UTF-16 code units (what the browser counted), clamped to the text and
/// moved off a surrogate pair's middle; end exclusive.
// `&mut Vec<..>` = modify the caller's list in place. The browser counts
// characters in UTF-16 (as JS strings do) while Rust strings are UTF-8, hence
// the conversion.
fn apply_trim(paragraphs: &mut Vec<Paragraph>, trim: Trim) {
    let cut = |text: &str, from: usize, to: Option<usize>| -> String {
        let units: Vec<u16> = text.encode_utf16().collect();
        // Clamp an offset, and step back if it lands between the two halves of a
        // surrogate pair (0xDC00-0xDFFF is the second half).
        let fix = |mut i: usize| {
            i = i.min(units.len());
            if i > 0 && i < units.len() && (0xDC00..0xE000).contains(&units[i]) {
                i -= 1;
            }
            i
        };
        let (a, b) = (fix(from), fix(to.unwrap_or(units.len())));
        String::from_utf16_lossy(&units[a..b.max(a)])
    };
    // Trim the first and last paragraphs, then drop those outside the range
    // (`retain` = keep where true).
    for p in paragraphs.iter_mut() {
        let from = if p.index == trim.start_index { trim.start_offset } else { 0 };
        let to = (p.index == trim.end_index).then_some(trim.end_offset);
        if from > 0 || to.is_some() {
            p.text = cut(&p.text, from, to);
        }
    }
    paragraphs.retain(|p| p.index >= trim.start_index && p.index <= trim.end_index);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WrappedKey {
    segment_id: String,
    wrapped_key: String,
}

// The only memory kept between requests: licenseId -> last leaseId. A Mutex
// because several pipe connections may use it at once.
#[derive(Default)]
pub struct ClipState {
    last_lease: Mutex<HashMap<String, String>>,
}

// Ask the server which grants are waiting for Word or PowerPoint. The second
// argument of signed_post is the "purpose" that gets signed.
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

// Lease keys, decrypt, return text. Every secret here is a local variable, so it
// is destroyed (and wiped) when the function returns.
pub async fn open(api: &DeviceApi, state: &ClipState, pkg: &ClipPackage) -> Result<OpenedClip, String> {
    let segment_ids: Vec<String> = pkg.segments.iter().map(|s| s.segment_id.clone()).collect();
    // Lock, look up, copy the value out; the lock is released at the end of this
    // statement. `unwrap` here only fails if another thread crashed while holding it.
    let previous = state.last_lease.lock().unwrap().get(&pkg.license_id).cloned();

    let (dk, pub_b64url) = new_kem();
    let purpose = lease_purpose("clip-lease", &pkg.license_id, &pub_b64url, &segment_ids, previous.as_deref());
    let mut fields = Map::new();
    fields.insert("licenseId".into(), json!(pkg.license_id));
    // Same JWK shape the browser sends (server/utils/pqc.ts MlKemJwk).
    fields.insert("clientKemPub".into(), json!({ "kty": "AKP", "alg": "ML-KEM-768", "pub": pub_b64url }));
    fields.insert("segmentIds".into(), json!(segment_ids));
    if let Some(p) = &previous {
        fields.insert("previousLeaseId".into(), json!(p));
    }
    let lease: LeaseResponse = api.signed_post("/api/clip/lease", &purpose, fields).await?;

    let wrapped: Vec<(String, String)> = lease.segments.iter().map(|w| (w.segment_id.clone(), w.wrapped_key.clone())).collect();
    let deks = unwrap_lease(&dk, &lease.kem_ciphertext, &lease.lease_id, &wrapped)?;

    // Decrypt each segment of the package with its leased key.
    let mut paragraphs = Vec::with_capacity(pkg.segments.len());
    for seg in &pkg.segments {
        let dek = deks.get(&seg.segment_id).ok_or_else(|| format!("lease has no key for segment {}", seg.segment_id))?;
        let plain = decrypt_segment(dek, &B64.decode(&seg.ciphertext).map_err(|e| e.to_string())?)?;
        let text = segment_text(&seg.kind, plain).map_err(|e| format!("segment {}: {e}", seg.index))?;
        paragraphs.push(Paragraph { index: seg.index, text });
    }

    if let Some(t) = lease.trim {
        apply_trim(&mut paragraphs, t);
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

/// A segment's plaintext as one paragraph for the add-ins. Plain-text items
/// store the paragraph itself; a document's text blocks (`rich_text`) store
/// JSON `{b, t, m}` (block type, text, formatting marks - server/utils/
/// document.ts), of which only the text goes into Office. Headings, list
/// items and quotes arrive as plain paragraphs, without bold or italic.
/// Any other kind (an image tile) is refused.
fn segment_text(kind: &str, plain: Vec<u8>) -> Result<String, String> {
    let text = String::from_utf8(plain).map_err(|_| "not UTF-8 text".to_string())?;
    match kind {
        "text_paragraph" => Ok(text),
        "rich_text" => {
            let v: Value = serde_json::from_str(&text).map_err(|_| "rich_text block is not JSON".to_string())?;
            v.get("t").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| "rich_text block has no text".to_string())
        }
        other => Err(format!("a {other} segment can't be clipped")),
    }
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

fn renew_after_ms(expires_at: &str) -> u64 {
    // let-else: if the date can't be parsed, renew in a minute.
    let Some(expiry) = parse_rfc3339_ms(expires_at) else { return 60_000 };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    ((expiry - now).max(0) as f64 * 0.8) as u64
}

/// Parses the `YYYY-MM-DDTHH:MM:SS(.fff)Z` form JSON.stringify(Date)
/// produces. Not a general RFC 3339 parser - the server only emits UTC.
// Hand-written date parsing to avoid a date library. Returns milliseconds since
// 1970, or None. In `d.next()??` the first `?` handles "no more parts" and the
// second "not a number".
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

    #[test]
    fn segment_text_handles_each_kind() {
        assert_eq!(segment_text("text_paragraph", b"Plain para".to_vec()).unwrap(), "Plain para");
        let rt = br#"{"b":"h1","t":"Quarterly outlook","m":[[10,17,"i"]]}"#.to_vec();
        assert_eq!(segment_text("rich_text", rt).unwrap(), "Quarterly outlook");
        assert!(segment_text("rich_text", b"not json".to_vec()).is_err());
        assert!(segment_text("rich_text", br#"{"b":"p"}"#.to_vec()).is_err());
        assert!(segment_text("image_tile", vec![0x89, b'P']).is_err());
        assert!(segment_text("text_paragraph", vec![0xff, 0xfe]).is_err());
    }

    #[test]
    fn parses_json_dates() {
        assert_eq!(parse_rfc3339_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_rfc3339_ms("2026-12-08T18:22:35.330Z"), Some(1_796_754_155_330));
        assert_eq!(parse_rfc3339_ms("2000-03-01T00:00:00Z"), Some(951_868_800_000));
    }

    #[test]
    fn apply_trim_keeps_only_the_selection() {
        let ps = |v: &[(u32, &str)]| v.iter().map(|(i, t)| Paragraph { index: *i, text: t.to_string() }).collect::<Vec<_>>();
        let texts = |v: &Vec<Paragraph>| v.iter().map(|p| p.text.clone()).collect::<Vec<_>>();
        // Inside one paragraph.
        let mut one = ps(&[(2, "Revenue rose 12% this quarter.")]);
        apply_trim(&mut one, Trim { start_index: 2, start_offset: 8, end_index: 2, end_offset: 16 });
        assert_eq!(texts(&one), ["rose 12%"]);
        // Across paragraphs: tail of the first, all of the middle, head of the last.
        let mut many = ps(&[(0, "First para."), (1, "Middle."), (3, "Last one here.")]);
        apply_trim(&mut many, Trim { start_index: 0, start_offset: 6, end_index: 3, end_offset: 4 });
        assert_eq!(texts(&many), ["para.", "Middle.", "Last"]);
        // Offsets past the end clamp; a surrogate pair isn't split.
        let mut odd = ps(&[(0, "a😀b")]);
        apply_trim(&mut odd, Trim { start_index: 0, start_offset: 2, end_index: 0, end_offset: 99 });
        assert_eq!(texts(&odd), ["😀b"]);
    }
}
