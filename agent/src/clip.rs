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
///
/// redeem() and read() receive it from the server; pipe.rs passes it to the add-in,
/// and back into open().
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClipPackage {
    /// The single-use grant this package redeemed.
    pub grant_id: String,
    /// The clip license the grant became (bound to person + device).
    pub license_id: String,
    /// The ML-DSA-signed license token the add-in persists with the package.
    pub license: String,
    /// The content item this clip came from.
    pub content_id: String,
    /// Item title, for the add-in's placeholder text.
    pub title: String,
    /// Tier the license allows (`E` or `D`).
    pub tier: String,
    /// `word`, `ppt` or `outlook`: the app this grant was issued for.
    pub target_app: String,
    /// License expiry (ISO-8601); renewals cannot pass it.
    pub expires_at: String,
    /// Encrypted segments (ciphertext only, no keys).
    pub segments: Vec<PackageSegment>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
/// One encrypted segment inside a `ClipPackage`: ciphertext only, no keys.
pub struct PackageSegment {
    /// Segment id in the server's content.
    pub segment_id: String,
    /// Reading-order index among the item's segments.
    pub index: u32,
    /// `text`, `rich_text` or `image_tile`.
    pub kind: String,
    /// base64 of iv(12) || tag(16) || ciphertext, as stored server-side.
    pub ciphertext: String,
    /// Picture tiles only: which picture (a document's block, or none for an image
    /// item) and where this tile sits in it, in pixels.
    ///
    /// `skip_serializing_if` below leaves the field out of the JSON when it is `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block: Option<i64>,
    /// The tile's left edge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<u32>,
    /// The tile's top edge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top: Option<u32>,
    /// The tile's width.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    /// The tile's height.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    /// In a side by side layout: `[layout, column, how many columns]`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

/// Where a block sits in a column layout: `[layout number, column, how many columns]`.
type Place = [u32; 3];

/// A place the add-ins can lay out: a column of a two or three column layout.
/// The package comes back from the document, so it is checked on every open.
///
/// Called by: open() and add_tile().
fn valid_place(place: Option<Place>) -> Option<Place> {
    place.filter(|[_, column, count]| (2..=3).contains(count) && column < count)
}

/// One picture of the clip: its tiles, in the order stored.
#[derive(Serialize, Debug)]
pub struct Picture {
    /// Segment index of the first tile, so the add-in can place the picture among the text blocks
    /// (reading order).
    pub index: u32,
    /// The pieces the picture was cut into.
    pub tiles: Vec<PictureTile>,
    /// Its column, in a side by side layout.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

/// A PNG tile (base64) and its place in the picture.
#[derive(Serialize, Debug)]
pub struct PictureTile {
    /// Distance from the picture's left edge, in pixels.
    pub left: u32,
    /// Distance from the picture's top edge, in pixels.
    pub top: u32,
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// The tile's PNG file, base64.
    pub png: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
// What goes back to the add-in: plain text, plus when to ask again.
/// The result of `open`: decrypted paragraphs and pictures for the add-in to
/// render, plus the lease facts (id, expiry, when to renew).
///
/// Carries plaintext by design: it goes only to the Office add-in over the
/// named pipe, and every key that produced it dies inside `open`.
pub struct OpenedClip {
    /// The clip license this opening leased.
    pub license_id: String,
    /// The lease this opening used.
    pub lease_id: String,
    /// Lease expiry (ISO-8601).
    pub expires_at: String,
    /// When the add-in should call `open` again: 80% of the lease TTL
    /// (plan.md §3 step 3), measured from now.
    pub renew_after_ms: u64,
    /// Decrypted text blocks, in reading order.
    pub paragraphs: Vec<Paragraph>,
    /// Decrypted pictures (tiles grouped per picture).
    pub pictures: Vec<Picture>,
    /// The viewer's number, for the add-in to show (Word on every page, PowerPoint around the
    /// content). Unless it asked with `pageMarks`, the text carries it too (add_viewer_lines()).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub viewer_number: Option<String>,
}

/// One block of the clip. `kind` is the document block type (`p title subtitle h1..h6 intense character dialogue direction lyric scene song bullet ordered
/// quote code`; plain-text items are all `p`); `marks` are `(start, end, flag)` over UTF-16
/// offsets of `text`, flag one of `b i u s c`.
#[derive(Serialize, Debug, Default)]
pub struct Paragraph {
    /// Its column, in a side by side layout.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
    /// Alignment: `center`, `right` or `justify`; left when absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    /// Indent steps, 1 to 8.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent: Option<u64>,
    /// Line spacing in hundredths (150 = one and a half).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spacing: Option<u64>,
    /// Its table cell: `[table, row, column, columns spanned, rows spanned, header, width in px]`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell: Option<[u32; 7]>,
    /// Reading-order index of this block.
    pub index: u32,
    /// Decrypted text of this block (snippet-trimmed).
    pub text: String,
    /// Block kind (`#[serde(rename = "type")]`): `p`, `h1`.., `bullet`, `code`.
    #[serde(rename = "type")]
    pub kind: String,
    /// `(start, end, flag)` runs over UTF-16 offsets; flag in `b i u s c`.
    pub marks: Vec<(usize, usize, String)>,
    /// Footnotes as `(offset, text)`; add_footnotes() writes them into `text`.
    #[serde(skip)]
    pub notes: Vec<(usize, String)>,
}

// The server's reply to a lease request. `default`: a missing field is None.
/// The server's reply to `POST /api/clip/lease`.
///
/// Called by: open(), which parses the reply into this.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeaseResponse {
    /// The new lease's id.
    lease_id: String,
    /// The shared secret, encrypted to this lease's ML-KEM key (base64).
    kem_ciphertext: String,
    /// When the lease ends (ISO-8601).
    expires_at: String,
    /// One encrypted key per segment.
    segments: Vec<WrappedKey>,
    /// A snippet clip: keep only this much of the text (from the grant,
    /// server-side - the package in the document never decides it).
    #[serde(default)]
    trim: Option<Trim>,
    /// The viewer's 7-digit user number, for the lines add_viewer_lines() writes into the text.
    #[serde(default)]
    user_number: Option<String>,
}

/// The part of the text a snippet clip shows: from `start_offset` in paragraph `start_index` up
/// to, but not including, `end_offset` in paragraph `end_index`.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Trim {
    /// Segment index of the first paragraph.
    start_index: u32,
    /// Where the text starts in it (UTF-16 units).
    start_offset: usize,
    /// Segment index of the last paragraph.
    end_index: u32,
    /// Where the text ends in it (UTF-16 units, exclusive).
    end_offset: usize,
}

/// Cuts the first and last paragraph down to the selected text. Offsets are
/// UTF-16 code units (what the browser counted), clamped to the text and
/// moved off a surrogate pair's middle; end exclusive.
///
/// Called by: open(), when the lease says the clip is a snippet.
// `&mut Vec<..>` = modify the caller's list in place. The browser counts
// characters in UTF-16 (as JS strings do) while Rust strings are UTF-8, hence
// the conversion.
fn apply_trim(paragraphs: &mut Vec<Paragraph>, trim: Trim) {
    // Cut the text to `from..to` and move the marks with it: each mark is clipped to the
    // kept range and shifted left by the cut-off head; marks left empty are dropped.
    let cut = |p: &mut Paragraph, from: usize, to: Option<usize>| {
        let units: Vec<u16> = p.text.encode_utf16().collect();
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
        let b = b.max(a);
        p.text = String::from_utf16_lossy(&units[a..b]);
        // `mem::take` moves the list out and leaves an empty one, so it can be rebuilt.
        p.marks = std::mem::take(&mut p.marks)
            .into_iter()
            .filter_map(|(s, e, f)| {
                let (s, e) = (s.clamp(a, b) - a, e.clamp(a, b) - a);
                (e > s).then_some((s, e, f))
            })
            .collect();
        // A footnote goes along if its place is in what is kept.
        p.notes = std::mem::take(&mut p.notes).into_iter().filter(|(at, _)| *at > a && *at <= b || a == 0 && *at == 0).map(|(at, n)| (at - a, n)).collect();
    };
    // Trim the first and last paragraphs, then drop those outside the range
    // (`retain` = keep where true).
    for p in paragraphs.iter_mut() {
        let from = if p.index == trim.start_index { trim.start_offset } else { 0 };
        let to = (p.index == trim.end_index).then_some(trim.end_offset);
        if from > 0 || to.is_some() {
            cut(p, from, to);
        }
    }
    paragraphs.retain(|p| p.index >= trim.start_index && p.index <= trim.end_index);
}

/// One segment's key inside a `LeaseResponse`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WrappedKey {
    /// Which segment the key opens.
    segment_id: String,
    /// The segment's AES key, encrypted under the lease's wrap key (base64).
    wrapped_key: String,
}

// The only memory kept between requests: licenseId -> last leaseId. A Mutex
// because several pipe connections may use it at once.
#[derive(Default)]
/// All the state kept between clip calls: the last lease id per license, so a
/// renewal chains onto it and bumps the server-side renewal count. No keys,
/// no plaintext: only ids.
pub struct ClipState {
    /// License id -> the id of its latest lease.
    last_lease: Mutex<HashMap<String, String>>,
}

// Ask the server which grants are waiting for Word or PowerPoint. The second
// argument of signed_post is the "purpose" that gets signed.
/// Lists the signed-in person's unredeemed clip grants for `target_app`.
///
/// Lists only: claiming a grant is `redeem`'s job, and the server re-checks
/// who the certificate holder is on every call.
///
/// Called by: dispatch() in pipe.rs, for the add-in's `pending` request.
///
/// # Errors
/// `Err` for an unknown `target_app`, or if the device-signed request fails.
pub async fn pending(api: &DeviceApi, target_app: &str) -> Result<Value, String> {
    check_target_app(target_app)?;
    let mut fields = Map::new();
    fields.insert("targetApp".into(), json!(target_app));
    api.signed_post("/api/clip/pending", &format!("clip-pending\n{target_app}"), fields).await
}

/// Claims one grant and returns its package: the clip license plus segment
/// ciphertext, with no keys. The add-in stores the package in the document.
///
/// Single-use and atomic server-side; the purpose signed is exactly
/// `clip-redeem` plus the grant id.
///
/// Called by: dispatch() in pipe.rs, for the add-in's `redeem` request.
///
/// # Errors
/// `Err` if the grant is unknown, already used, expired, or not the
/// certificate holder's, or if the request fails.
pub async fn redeem(api: &DeviceApi, grant_id: &str) -> Result<ClipPackage, String> {
    let mut fields = Map::new();
    fields.insert("grantId".into(), json!(grant_id));
    api.signed_post("/api/clip/redeem", &format!("clip-redeem\n{grant_id}"), fields).await
}

// Lease keys, decrypt, return text. Every secret here is a local variable, so it
// is destroyed (and wiped) when the function returns.
/// Leases keys for a package, decrypts inside this process, and returns the
/// plaintext for the add-in to render.
///
/// Every secret (ML-KEM private key, HKDF wrap key, segment DEKs) is a local
/// dropped when this returns; only `state`'s lease chain survives. Calling it
/// again at the renewal point re-checks everything server-side, exactly like
/// a browser lease renewal.
///
/// Called by: dispatch() in pipe.rs, for the add-in's `open` request.
///
/// # Errors
/// `Err` if the lease is refused (revoked, expired, out of window), the
/// device signature is rejected, or a key does not unwrap.
pub async fn open(api: &DeviceApi, state: &ClipState, pkg: &ClipPackage, page_marks: bool) -> Result<OpenedClip, String> {
    let segment_ids: Vec<String> = pkg.segments.iter().map(|s| s.segment_id.clone()).collect();
    // Lock, look up, copy the value out; the lock is released at the end of this
    // statement. `unwrap` here only fails if another thread crashed while holding it.
    let previous = state.last_lease.lock().unwrap().get(&pkg.license_id).cloned();

    // A new key pair for this lease. `dk`, the private half, stays in this function.
    let (dk, pub_b64url) = new_kem();
    // Signing the public key, the segment list and the previous lease means none of them can be
    // swapped on the way to the server.
    let purpose = lease_purpose("clip-lease", &pkg.license_id, &pub_b64url, &segment_ids, previous.as_deref());
    let mut fields = Map::new();
    fields.insert("licenseId".into(), json!(pkg.license_id));
    // Same JWK shape the browser sends (server/utils/pqc.ts MlKemJwk).
    fields.insert("clientKemPub".into(), json!({ "kty": "AKP", "alg": "ML-KEM-1024", "pub": pub_b64url }));
    fields.insert("segmentIds".into(), json!(segment_ids));
    if let Some(p) = &previous {
        fields.insert("previousLeaseId".into(), json!(p));
    }
    let lease: LeaseResponse = api.signed_post("/api/clip/lease", &purpose, fields).await?;

    let wrapped: Vec<(String, String)> = lease.segments.iter().map(|w| (w.segment_id.clone(), w.wrapped_key.clone())).collect();
    let deks = unwrap_lease(&dk, &lease.kem_ciphertext, &lease.lease_id, &wrapped)?;

    // Decrypt each segment of the package with its leased key.
    let mut paragraphs = Vec::with_capacity(pkg.segments.len());
    let mut pictures: Vec<(Option<i64>, Picture)> = Vec::new();
    for seg in &pkg.segments {
        let dek = deks.get(&seg.segment_id).ok_or_else(|| format!("lease has no key for segment {}", seg.segment_id))?;
        let plain = decrypt_segment(dek, &B64.decode(&seg.ciphertext).map_err(|e| e.to_string())?)?;
        if seg.kind == "image_tile" {
            add_tile(&mut pictures, seg, plain).map_err(|e| format!("segment {}: {e}", seg.index))?;
        } else {
            let mut block = segment_block(seg.index, &seg.kind, plain).map_err(|e| format!("segment {}: {e}", seg.index))?;
            block.place = valid_place(seg.place);
            paragraphs.push(block);
        }
    }
    let mut pictures: Vec<Picture> = pictures.into_iter().map(|(_, p)| p).collect();

    // Cut a snippet to size here, so the rest of the text never leaves this process.
    if let Some(t) = lease.trim {
        apply_trim(&mut paragraphs, t);
    }
    // After the cut, so a snippet's offsets still count the original paragraphs.
    add_footnotes(&mut paragraphs);
    // Every add-in gets the number, to show it on the page or around the content. One that asks
    // with `pageMarks` shows it itself; for the others it is also written into the text.
    let number = viewer_number(lease.user_number.as_deref())?.to_owned();
    if !page_marks {
        add_viewer_lines(&mut paragraphs, &mut pictures, lease.user_number.as_deref())?;
    }
    state.last_lease.lock().unwrap().insert(pkg.license_id.clone(), lease.lease_id.clone());
    Ok(OpenedClip {
        license_id: pkg.license_id.clone(),
        renew_after_ms: renew_after_ms(&lease.expires_at),
        lease_id: lease.lease_id,
        expires_at: lease.expires_at,
        paragraphs,
        pictures,
        viewer_number: Some(number),
    })
}

/// Writes each footnote into its paragraph, in brackets at its place, moving the marks after it.
///
/// Called by: open(), after the snippet cut.
fn add_footnotes(paragraphs: &mut [Paragraph]) {
    for p in paragraphs {
        let mut notes = std::mem::take(&mut p.notes);
        notes.sort_by_key(|(at, _)| *at);
        // From the last to the first, so that earlier offsets still hold.
        for (at, note) in notes.into_iter().rev() {
            let mut units: Vec<u16> = p.text.encode_utf16().collect();
            let mut at = at.min(units.len());
            if at > 0 && at < units.len() && (0xDC00..0xE000).contains(&units[at]) {
                at -= 1;
            }
            let added: Vec<u16> = format!(" [{note}]").encode_utf16().collect();
            let len = added.len();
            units.splice(at..at, added);
            p.text = String::from_utf16_lossy(&units);
            for (start, end, _) in &mut p.marks {
                if *start >= at {
                    *start += len;
                }
                if *end > at {
                    *end += len;
                }
            }
        }
    }
}

/// Put a decrypted tile into its picture (tiles of one block share a picture; segments
/// arrive in index order). Only a PNG with its position and size is accepted.
///
/// Called by: open(), for each picture segment.
///
/// # Errors
/// `Err` if the bytes aren't a PNG, or the tile has no position or size.
fn add_tile(pictures: &mut Vec<(Option<i64>, Picture)>, seg: &PackageSegment, png: Vec<u8>) -> Result<(), String> {
    // The first four bytes of every PNG file.
    if !png.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Err("a picture tile is not a PNG".into());
    }
    let (Some(left), Some(top), Some(width), Some(height)) = (seg.left, seg.top, seg.width, seg.height) else {
        return Err("a picture tile has no position".into());
    };
    let tile = PictureTile { left, top, width, height, png: B64.encode(png) };
    match pictures.iter_mut().find(|(block, _)| *block == seg.block) {
        Some((_, p)) => p.tiles.push(tile),
        None => pictures.push((seg.block, Picture { index: seg.index, tiles: vec![tile], place: valid_place(seg.place) })),
    }
    Ok(())
}

/// How many text blocks go between two viewer lines, so that cropping a photo of the screen
/// is unlikely to remove them all.
const BLOCKS_PER_VIEWER_LINE: usize = 5;
/// The longest one-paragraph clip (UTF-16 units) that gets its mark on the same line.
const INLINE_VIEWER_MARK_MAX: usize = 200;

/// Writes "Shown to <user number>" into a clip's text: before the first block, before every
/// fifth one after it, and after the last. It is deterrence only - someone who means to can
/// crop or erase it. A line of its own would restart a numbered list at 1, so inside one the
/// mark goes on a new line within the item before the gap. One short paragraph with no picture
/// is usually pasted mid-sentence, so it gets "[Shown to <number>]" after its text instead. A
/// clip with no text gets none: its pictures are already watermarked by the server.
///
/// To make room, every block and picture index `n` becomes `2n + 1`, and a line before block
/// `n` takes `2n`.
///
/// Called by: open(), on every lease.
///
/// # Errors
/// `Err` if the server sent no 7-digit number: a clip is not shown without its line.
fn add_viewer_lines(paragraphs: &mut Vec<Paragraph>, pictures: &mut [Picture], user_number: Option<&str>) -> Result<(), String> {
    let number = viewer_number(user_number)?;
    if paragraphs.is_empty() {
        return Ok(());
    }
    let text = format!("Shown to {number}");
    // Italic over the whole mark; offsets are UTF-16 units, and the mark is ASCII.
    let line = |index| Paragraph { index, kind: "p".into(), marks: vec![(0, text.len(), "i".into())], text: text.clone(), notes: Vec::new(), ..Default::default() };
    let append = |block: &mut Paragraph, separator: &str, mark: &str| {
        let start = block.text.encode_utf16().count() + separator.len();
        block.text = format!("{}{separator}{mark}", block.text);
        block.marks.push((start, start + mark.len(), "i".into()));
    };

    if let ([only], true) = (paragraphs.as_mut_slice(), pictures.is_empty()) {
        if only.kind == "p" && !only.text.contains('\n') && only.text.encode_utf16().count() <= INLINE_VIEWER_MARK_MAX {
            append(only, " ", &format!("[{text}]"));
            return Ok(());
        }
    }

    let mut out: Vec<Paragraph> = Vec::with_capacity(paragraphs.len() * 2 + 1);
    let mut since = BLOCKS_PER_VIEWER_LINE; // so the first block gets one
    for mut block in paragraphs.drain(..) {
        // A table row is laid out as one line: a mark due inside one waits for the next block.
        if since >= BLOCKS_PER_VIEWER_LINE && block.kind != "cell" {
            match out.last_mut() {
                Some(item) if item.kind == "ordered" && block.kind == "ordered" => append(item, "\n", &text),
                _ => out.push(line(2 * block.index)),
            }
            since = 0;
        }
        block.index = 2 * block.index + 1;
        out.push(block);
        since += 1;
    }
    // `out` ends with a text block, whose index is now 2m + 1.
    let end = out.last().map_or(0, |b| b.index + 1);
    out.push(line(end));
    for p in pictures {
        p.index = 2 * p.index + 1;
    }
    *paragraphs = out;
    Ok(())
}

/// A segment's plaintext as one block for the add-ins. Plain-text items store the
/// paragraph itself (type `p`, no marks); a document's text blocks (`rich_text`) store
/// JSON `{b, t, m}` (block type, text, formatting marks - server/utils/document.ts),
/// which the add-ins turn into formatting through the Office object model. An unknown
/// block type becomes `p`; an unknown or malformed mark is dropped.
/// Any other kind (an image tile) is refused.
///
/// Called by: open(), for each text segment.
///
/// # Errors
/// `Err` if the bytes aren't UTF-8, a rich block isn't the expected JSON, or `kind` is unknown.
fn segment_block(index: u32, kind: &str, plain: Vec<u8>) -> Result<Paragraph, String> {
    let text = String::from_utf8(plain).map_err(|_| "not UTF-8 text".to_string())?;
    match kind {
        "text_paragraph" => Ok(Paragraph { index, text, kind: "p".into(), marks: Vec::new(), notes: Vec::new(), ..Default::default() }),
        "rich_text" => {
            let v: Value = serde_json::from_str(&text).map_err(|_| "rich_text block is not JSON".to_string())?;
            let t = v.get("t").and_then(Value::as_str).ok_or_else(|| "rich_text block has no text".to_string())?;
            let block = v.get("b").and_then(Value::as_str).filter(|b| BLOCK_TYPES.contains(b)).unwrap_or("p");
            // Each mark is `[start, end, flag]`. Inside filter_map, `?` returns None from the
            // lambda, which drops just that mark.
            let marks = v
                .get("m")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|m| {
                    let m = m.as_array()?;
                    let flag = m.get(2)?.as_str().filter(|f| known_mark(f))?;
                    Some((m.first()?.as_u64()? as usize, m.get(1)?.as_u64()? as usize, flag.to_owned()))
                })
                .collect();
            // Footnotes: `[offset, text]`.
            let notes = v
                .get("n")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|n| Some((n.get(0)?.as_u64()? as usize, n.get(1)?.as_str()?.to_owned())))
                .collect();
            // Layout settings; anything out of range is dropped, as for marks.
            let a = v.get("a");
            let set = |key| a.and_then(|a| a.get(key));
            Ok(Paragraph {
                index,
                text: t.to_owned(),
                kind: block.to_owned(),
                marks,
                notes,
                place: None,
                align: set("al").and_then(Value::as_str).filter(|v| ["center", "right", "justify"].contains(v)).map(str::to_owned),
                indent: set("in").and_then(Value::as_u64).filter(|n| (1..=8).contains(n)),
                spacing: set("lh").and_then(Value::as_f64).filter(|n| (1.0..=3.0).contains(n)).map(|n| (n * 100.0).round() as u64),
                cell: set("cell").and_then(|c| serde_json::from_value(c.clone()).ok()).filter(valid_cell),
            })
        }
        other => Err(format!("a {other} segment can't be clipped")),
    }
}

/// A table cell of a size the server's own limits allow (server/utils/document.ts).
///
/// Called by: segment_block().
fn valid_cell(cell: &[u32; 7]) -> bool {
    let [_, row, column, columns, rows, ..] = *cell;
    row < 10_000 && column < 10_000 && (1..=100).contains(&columns) && (1..=10_000).contains(&rows)
}

/// The viewer's number, if the server sent a well-formed one.
///
/// Called by: open() and add_viewer_lines().
///
/// # Errors
/// `Err` if there is none: a clip is not shown without it.
fn viewer_number(sent: Option<&str>) -> Result<&str, String> {
    sent.filter(|n| n.len() == 7 && n.bytes().all(|b| b.is_ascii_digit()))
        .ok_or_else(|| "the server sent no viewer number; update the RUDRM server".into())
}

/// The block types the add-ins can format.
const BLOCK_TYPES: [&str; 24] = ["p", "title", "subtitle", "h1", "h2", "h3", "h4", "h5", "h6", "intense",
    "character", "dialogue", "direction", "lyric", "scene", "song",
    "bullet", "ordered", "task", "done", "quote", "code", "row", "cell"];
/// The text formatting flags without a value: bold, italic, underline, strikethrough, code,
/// subscript, superscript, link.
const MARK_FLAGS: [&str; 8] = ["b", "i", "u", "s", "c", "sub", "sup", "a"];

/// A flag, or a well-formed valued one: color `k:#rrggbb`, highlight `h:#rrggbb`, size `z:<px>`,
/// font `f:serif|mono` (server/utils/document.ts).
///
/// Called by: segment_block().
fn known_mark(flag: &str) -> bool {
    match flag.split_once(':') {
        None => MARK_FLAGS.contains(&flag),
        Some(("k" | "h", v)) => v.len() == 7 && v.starts_with('#') && v[1..].bytes().all(|b| b.is_ascii_hexdigit()),
        Some(("z", v)) => v.parse::<u8>().is_ok_and(|n| (8..=96).contains(&n)),
        Some(("f", v)) => v == "serif" || v == "mono",
        _ => false,
    }
}

/// Opens a clip reference found in an email: the server decides whether this
/// person may read it and answers with the same package a redeemed grant gives.
///
/// Called by: dispatch() in pipe.rs, for the Outlook add-in's `read` request.
///
/// # Errors
/// `Err` if the server refuses this reader or the request fails.
pub async fn read(api: &DeviceApi, reference: &str) -> Result<ClipPackage, String> {
    let mut fields = Map::new();
    fields.insert("ref".into(), json!(reference));
    api.signed_post("/api/clip/read", &format!("clip-read\n{reference}"), fields).await
}

/// Forget the lease chain for a clip (document closed / region reverted).
///
/// Called by: dispatch() in pipe.rs, for the add-in's `close` request.
pub fn close(state: &ClipState, license_id: &str) {
    state.last_lease.lock().unwrap().remove(license_id);
}

/// Refuses anything but the two apps that have pending grants, before the value is signed.
///
/// Called by: pending().
fn check_target_app(app: &str) -> Result<(), String> {
    match app {
        "word" | "ppt" => Ok(()),
        _ => Err("targetApp must be 'word' or 'ppt'".into()),
    }
}

/// 80% of the time left until `expires_at`, in milliseconds; 0 when it has passed.
///
/// Called by: open().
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
///
/// Called by: renew_after_ms().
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
    // Pad the fraction with zeros on the right and keep three digits: ".5" is 500 ms.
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

/// `cargo test`: only the pure functions; no server, no pipe.
#[cfg(test)]
mod tests {
    use super::*;

    /// Text blocks 0.. of the given kinds.
    fn blocks(kinds: &[&str]) -> Vec<Paragraph> {
        kinds.iter().enumerate()
            .map(|(i, k)| Paragraph { index: i as u32, text: format!("t{i}"), kind: k.to_string(), marks: Vec::new(), notes: Vec::new(), ..Default::default() })
            .collect()
    }

    #[test]
    fn footnotes_are_written_in_at_their_places_after_the_trim() {
        let rich = r#"{"b":"p","t":"Fact and more.","m":[[5,8,"b"]],"n":[[4,"A"],[13,"B"]]}"#;
        let mut p = vec![segment_block(0, "rich_text", rich.as_bytes().to_vec()).unwrap()];
        add_footnotes(&mut p);
        assert_eq!(p[0].text, "Fact [A] and more [B].");
        assert_eq!(p[0].marks, vec![(9, 12, "b".into())]);

        // a snippet keeps only the notes inside it
        let mut s = vec![segment_block(0, "rich_text", rich.as_bytes().to_vec()).unwrap()];
        apply_trim(&mut s, Trim { start_index: 0, start_offset: 5, end_index: 0, end_offset: 14 });
        add_footnotes(&mut s);
        assert_eq!(s[0].text, "and more [B].");
    }

    /// The indexes of the inserted lines.
    fn lines(p: &[Paragraph]) -> Vec<u32> {
        p.iter().filter(|b| b.text == "Shown to 4821093").map(|b| b.index).collect()
    }

    #[test]
    fn viewer_lines_go_first_last_and_every_fifth() {
        let mut p = blocks(&["p"; 7]);
        add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
        assert_eq!(lines(&p), [0, 10, 14]);
        assert_eq!(p.iter().map(|b| b.index).collect::<Vec<_>>(), [0, 1, 3, 5, 7, 9, 10, 11, 13, 14]);
        assert_eq!((p[0].kind.as_str(), p[0].marks.clone()), ("p", vec![(0, 16, "i".to_string())]));
    }

    #[test]
    fn viewer_lines_never_split_a_numbered_list() {
        let mut p = blocks(&["ordered"; 12]);
        add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
        // Lines of their own only outside the list; inside, the mark ends every fifth item.
        assert_eq!(lines(&p), [0, 24]);
        let marked: Vec<usize> = p.iter().enumerate().filter(|(_, b)| b.text.ends_with("\nShown to 4821093")).map(|(i, _)| i).collect();
        assert_eq!(marked, [5, 10]); // items 4 and 9, after the first line
        assert_eq!((p[5].text.as_str(), p[5].marks.clone()), ("t4\nShown to 4821093", vec![(3, 19, "i".to_string())]));
    }

    #[test]
    fn viewer_lines_never_split_a_table_row() {
        let mut p = blocks(&["p", "p", "p", "p", "row", "cell", "cell", "p"]);
        add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
        let kinds: Vec<&str> = p.iter().map(|b| b.kind.as_str()).collect();
        assert_eq!(kinds, ["p", "p", "p", "p", "p", "row", "cell", "cell", "p", "p", "p"]);
        assert_eq!(lines(&p), [0, 14, 16]); // the due line waits for the row to end
    }

    #[test]
    fn segment_block_keeps_valued_marks_that_are_well_formed() {
        let rt = br##"{"b":"task","t":"abc","m":[[0,1,"sub"],[0,1,"sup"],[0,1,"a"],[0,1,"k:#c0392b"],[0,1,"h:#ffe08a"],[0,1,"z:24"],[0,1,"f:mono"],[0,1,"k:red"],[0,1,"z:x"],[0,1,"f:wingdings"],[0,1,"q:1"]]}"##.to_vec();
        let p = segment_block(0, "rich_text", rt).unwrap();
        assert_eq!(p.kind, "task");
        assert_eq!(p.marks.iter().map(|m| m.2.as_str()).collect::<Vec<_>>(),
            ["sub", "sup", "a", "k:#c0392b", "h:#ffe08a", "z:24", "f:mono"]);
    }

    #[test]
    fn segment_block_keeps_every_block_type_and_the_largest_size() {
        for kind in ["title", "subtitle", "h4", "h5", "h6", "intense", "character", "dialogue", "direction", "lyric", "scene", "song"] {
            let rt = format!(r#"{{"b":"{kind}","t":"abc","m":[[0,1,"z:96"],[1,2,"z:97"]]}}"#).into_bytes();
            let p = segment_block(0, "rich_text", rt).unwrap();
            assert_eq!(p.kind, kind);
            assert_eq!(p.marks.iter().map(|m| m.2.as_str()).collect::<Vec<_>>(), ["z:96"]);
        }
    }

    #[test]
    fn viewer_mark_stays_inline_for_one_short_paragraph() {
        let mut p = blocks(&["p"]);
        p[0].text = "40 mg".into();
        add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
        assert_eq!(p.len(), 1);
        assert_eq!((p[0].text.as_str(), p[0].marks.clone()), ("40 mg [Shown to 4821093]", vec![(6, 24, "i".to_string())]));
        let mut long = blocks(&["p"]);
        long[0].text = "a".repeat(201);
        add_viewer_lines(&mut long, &mut [], Some("4821093")).unwrap();
        assert_eq!(lines(&long), [0, 2]);
    }

    #[test]
    fn viewer_lines_keep_pictures_in_order() {
        let mut p = blocks(&["p"]);
        let mut pics = [Picture { index: 1, tiles: Vec::new(), place: None }];
        add_viewer_lines(&mut p, &mut pics, Some("4821093")).unwrap();
        assert_eq!(lines(&p), [0, 2]);
        assert_eq!((p[1].index, pics[0].index), (1, 3));
    }

    #[test]
    fn viewer_lines_go_on_after_a_snippet_is_trimmed() {
        let mut p = blocks(&["p", "p", "p"]);
        p[1].text = "abcdef".into();
        apply_trim(&mut p, Trim { start_index: 1, start_offset: 2, end_index: 1, end_offset: 4 });
        add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
        assert_eq!(p.iter().map(|b| b.text.as_str()).collect::<Vec<_>>(), ["cd [Shown to 4821093]"]);
    }

    #[test]
    fn viewer_lines_are_the_same_on_every_renewal() {
        let run = || {
            let mut p = blocks(&["p"; 12]);
            add_viewer_lines(&mut p, &mut [], Some("4821093")).unwrap();
            p.iter().map(|b| (b.index, b.text.clone())).collect::<Vec<_>>()
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn viewer_lines_skip_a_clip_without_text() {
        let mut pics = [Picture { index: 0, tiles: Vec::new(), place: None }];
        let mut p = Vec::new();
        add_viewer_lines(&mut p, &mut pics, Some("4821093")).unwrap();
        assert!(p.is_empty());
        assert_eq!(pics[0].index, 0);
    }

    #[test]
    fn viewer_lines_refuse_a_missing_or_bad_number() {
        for bad in [None, Some(""), Some("123456"), Some("12345678"), Some("12a4567")] {
            let err = add_viewer_lines(&mut blocks(&["p"]), &mut [], bad).unwrap_err();
            assert_eq!(err, "the server sent no viewer number; update the RUDRM server");
        }
    }

    /// Plain and rich text come through; bad bytes and picture tiles are refused.
    #[test]
    fn layout_settings_reach_the_add_in_and_bad_ones_are_dropped() {
        let block = |a: &str| segment_block(0, "rich_text", format!(r#"{{"b":"p","t":"x","m":[],"a":{a}}}"#).into_bytes()).unwrap();
        let good = block(r#"{"al":"center","in":2,"lh":1.5,"cell":[1,0,2,1,1,1,120]}"#);
        assert_eq!((good.align.as_deref(), good.indent, good.spacing), (Some("center"), Some(2), Some(150)));
        assert_eq!(good.cell, Some([1, 0, 2, 1, 1, 1, 120]));
        let bad = block(r#"{"al":"<w:p>","in":99,"lh":-1,"cell":[1,0,0,5000,1,0,0]}"#);
        assert_eq!((bad.align, bad.indent, bad.spacing, bad.cell), (None, None, None, None));
        assert_eq!(valid_place(Some([4, 2, 3])), Some([4, 2, 3]));
        assert_eq!(valid_place(Some([4, 3, 3])), None);
        assert_eq!(valid_place(Some([4, 0, 90])), None);
    }

    #[test]
    fn segment_block_handles_each_kind() {
        let plain = segment_block(4, "text_paragraph", b"Plain para".to_vec()).unwrap();
        assert_eq!((plain.index, plain.text.as_str(), plain.kind.as_str(), plain.marks.len()), (4, "Plain para", "p", 0));
        let rt = br#"{"b":"h1","t":"Quarterly outlook","m":[[10,17,"i"],[0,9,"b"]]}"#.to_vec();
        let rich = segment_block(0, "rich_text", rt).unwrap();
        assert_eq!((rich.text.as_str(), rich.kind.as_str()), ("Quarterly outlook", "h1"));
        assert_eq!(rich.marks, [(10, 17, "i".to_string()), (0, 9, "b".to_string())]);
        assert!(segment_block(0, "rich_text", b"not json".to_vec()).is_err());
        assert!(segment_block(0, "rich_text", br#"{"b":"p"}"#.to_vec()).is_err());
        assert!(segment_block(0, "image_tile", vec![0x89, b'P']).is_err());
        assert!(segment_block(0, "text_paragraph", vec![0xff, 0xfe]).is_err());
    }

    /// Content made by a newer server still opens.
    #[test]
    fn segment_block_drops_what_it_does_not_know() {
        // Unknown block type -> p; unknown flag, short, negative or non-numeric marks are dropped.
        let rt = br#"{"b":"script","t":"abc","m":[[0,1,"b"],[0,1,"x"],[1],[-1,2,"i"],["a",2,"i"],[1,2,5]]}"#.to_vec();
        let p = segment_block(0, "rich_text", rt).unwrap();
        assert_eq!(p.kind, "p");
        assert_eq!(p.marks, [(0, 1, "b".to_string())]);
        // No marks key at all is fine.
        assert!(segment_block(0, "rich_text", br#"{"t":"abc"}"#.to_vec()).unwrap().marks.is_empty());
    }

    /// A 512 x 512 picture segment at the given place.
    ///
    /// Called by: the picture tests below.
    fn tile(index: u32, block: Option<i64>, left: u32, top: u32) -> PackageSegment {
        PackageSegment {
            segment_id: format!("s{index}"), index, kind: "image_tile".into(), ciphertext: String::new(),
            block, left: Some(left), top: Some(top), width: Some(512), height: Some(512),
            place: None,
        }
    }

    /// Tiles of one block make one picture, in the order they arrive.
    #[test]
    fn tiles_group_by_picture_in_order() {
        let png = || vec![0x89, b'P', b'N', b'G', 1];
        let mut pics = Vec::new();
        add_tile(&mut pics, &tile(2, Some(1), 0, 0), png()).unwrap();
        add_tile(&mut pics, &tile(3, Some(1), 512, 0), png()).unwrap();
        add_tile(&mut pics, &tile(4, Some(3), 0, 0), png()).unwrap();
        assert_eq!(pics.len(), 2);
        assert_eq!((pics[0].1.index, pics[0].1.tiles.len()), (2, 2));
        assert_eq!((pics[0].1.tiles[1].left, pics[1].1.index), (512, 4));
        // A plain image item has no block: all its tiles are one picture.
        let mut one = Vec::new();
        add_tile(&mut one, &tile(0, None, 0, 0), png()).unwrap();
        add_tile(&mut one, &tile(1, None, 0, 512), png()).unwrap();
        assert_eq!(one.len(), 1);
    }

    /// Bytes that aren't a PNG, or a tile without a size, are refused.
    #[test]
    fn a_tile_must_be_a_png_with_a_position() {
        let mut pics = Vec::new();
        assert!(add_tile(&mut pics, &tile(0, None, 0, 0), b"<svg/>".to_vec()).is_err());
        let mut t = tile(0, None, 0, 0);
        t.width = None;
        assert!(add_tile(&mut pics, &t, vec![0x89, b'P', b'N', b'G']).is_err());
        assert!(pics.is_empty());
    }

    /// The epoch, a date with milliseconds and one without, on the day after a leap day.
    #[test]
    fn parses_json_dates() {
        assert_eq!(parse_rfc3339_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_rfc3339_ms("2026-12-08T18:22:35.330Z"), Some(1_796_754_155_330));
        assert_eq!(parse_rfc3339_ms("2000-03-01T00:00:00Z"), Some(951_868_800_000));
    }

    /// One paragraph, several paragraphs, and offsets that are out of range.
    #[test]
    fn apply_trim_keeps_only_the_selection() {
        let ps = |v: &[(u32, &str)]| {
            v.iter().map(|(i, t)| Paragraph { index: *i, text: t.to_string(), kind: "p".into(), marks: Vec::new(), notes: Vec::new(), ..Default::default() }).collect::<Vec<_>>()
        };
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

    /// Formatting stays on the same words after the cut.
    #[test]
    fn apply_trim_moves_the_marks_with_the_text() {
        // "Revenue rose 12% this quarter." with bold on "rose 12%" (8..16) and italic on
        // "quarter" (22..29), then cut to "rose 12% this" (8..21).
        let mut v = vec![Paragraph {
            index: 2,
            text: "Revenue rose 12% this quarter.".into(),
            kind: "h2".into(),
            marks: vec![(8, 16, "b".into()), (22, 29, "i".into())],
            notes: Vec::new(),
            ..Default::default()
        }];
        apply_trim(&mut v, Trim { start_index: 2, start_offset: 8, end_index: 2, end_offset: 21 });
        assert_eq!(v[0].text, "rose 12% this");
        assert_eq!(v[0].kind, "h2");
        assert_eq!(v[0].marks, [(0, 8, "b".to_string())]); // italic fell outside the cut
        // A mark crossing the cut is clipped; offsets past the end clamp.
        let mut w = vec![Paragraph { index: 0, text: "abcdef".into(), kind: "p".into(), marks: vec![(1, 5, "u".into())], notes: Vec::new(), ..Default::default() }];
        apply_trim(&mut w, Trim { start_index: 0, start_offset: 3, end_index: 0, end_offset: 99 });
        assert_eq!((w[0].text.as_str(), w[0].marks.clone()), ("def", vec![(0, 2, "u".to_string())]));
        // Marks are UTF-16 offsets: after an emoji (2 units) the next mark starts at 2.
        let mut e = vec![Paragraph { index: 0, text: "😀bc".into(), kind: "p".into(), marks: vec![(2, 4, "b".into())], notes: Vec::new(), ..Default::default() }];
        apply_trim(&mut e, Trim { start_index: 0, start_offset: 2, end_index: 0, end_offset: 99 });
        assert_eq!((e[0].text.as_str(), e[0].marks.clone()), ("bc", vec![(0, 2, "b".to_string())]));
    }
}
