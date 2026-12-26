//! The device service enrolls itself (site/history/fleet-enrollment-design.md).
//!
//! On a managed machine the service makes the device key (enroll.rs), asks the
//! server to enroll its public halves (POST /api/enroll, server/utils/enrollment.ts),
//! and then keeps asking now and then: an approved machine appears when an
//! administrator decides, and a machine admitted by a company certificate has
//! to show it again within the server's limit. The state is written to
//! `ProgramData\RUDRM\enrollment.json` for the tray to show.
//!
//! Nothing here needs a person to run a command.

use crate::attestation::{boot_log, quoted_digest, Attestor, Challenge, AK_KEY};
use crate::config::AgentConfig;
use crate::device_api::DeviceApi;
use crate::signer::{self, DeviceSigner, Quote};
use sha2::{Digest, Sha256};
use crate::device_api::{purpose_digest, signing_input};
use crate::device_service::{log_to, read_device_id, SharedSigner, EnrolledSigner, SIGN_KEY};
use crate::enroll::MachineKeys;
use crate::tpm::{tpm_state, TpmState};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// As many as the server takes beside the TPM's own certificate (MAX_CHAIN in utils/attestation.ts).
///
/// Called by: attestation(), as the limit for the certificates it sends.
const MAX_INTERMEDIATES: usize = 9;
/// How old the last verification may get before the service asks again. A machine-certificate
/// enrollment lasts 90 days on the server; asking every 30 leaves two missed tries of slack.
const REVERIFY_AFTER: Duration = Duration::from_secs(30 * 86_400);
/// The state file's name, in `ProgramData\RUDRM`.
const STATE_FILE: &str = "enrollment.json";

/// What the server answered. The JSON is the server's: `{"status":"enrolled","deviceId":".."}`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase", rename_all_fields = "camelCase")]
// The serde line below reads the case from the JSON's "status" field.
pub enum Outcome {
    /// The machine is a known device and may sign.
    Enrolled {
        /// The id the server gave this machine.
        device_id: String,
        /// Whether the server accepted the machine certificate this time. Absent: not a machine-certificate device.
        #[serde(default)]
        verified: Option<bool>,
        /// The server recorded this request's TPM evidence.
        #[serde(default)]
        attested: bool,
    },
    /// An administrator has to approve it. `code` is what they compare, `reason` why it wasn't
    /// automatic.
    Pending { code: String, reason: String },
    /// An administrator rejected this machine, or retired its device.
    Rejected,
}

/// What a boot report is signed for (server/server/api/attest/boot.post.ts).
///
/// Called by: report_boot().
pub fn boot_purpose(log: &[u8]) -> String {
    let hex: String = Sha256::digest(log).iter().map(|b| format!("{b:02x}")).collect();
    format!("boot\n{hex}")
}

/// The quoted PCR digest, if it is not the one the server last accepted.
///
/// `None` means there is nothing to report: no quote, or no change.
///
/// Called by: report_boot().
pub fn to_report(quote: Option<&Quote>, reported: Option<[u8; 32]>) -> Option<[u8; 32]> {
    let attest = base64::engine::general_purpose::STANDARD.decode(&quote?.attest).ok()?;
    quoted_digest(&attest).ok().filter(|d| reported != Some(*d))
}

/// How often the service looks whether its boot PCRs moved.
const BOOT_CHECK: Duration = Duration::from_secs(60);

/// Sends the server this boot's log if the boot state changed since the last accepted report.
/// `reported` remembers the digest that was accepted.
///
/// Called by: boot_loop(), every minute.
///
/// # Errors
/// `Err` if signing, reading the log or the request fails; the next round tries again.
async fn report_boot(cfg: &AgentConfig, signer: Arc<dyn DeviceSigner>, reported: &mut Option<[u8; 32]>) -> Result<(), String> {
    // Signing anything yields a quote; this signature is never sent.
    let probe = signer::sign(signer.clone(), "boot-state-probe-only".into(), String::new()).await?;
    let Some(digest) = to_report(probe.quote.as_ref(), *reported) else {
        return Ok(());
    };
    // The first `?` is for a crashed worker thread, the second for boot_log()'s own error.
    let log = tokio::task::spawn_blocking(boot_log).await.map_err(|e| e.to_string())??;
    let api = DeviceApi::new(&cfg.server, &cfg.ca_bundle, signer, None)?;
    let mut fields = serde_json::Map::new();
    fields.insert("log".into(), base64::engine::general_purpose::STANDARD.encode(&log).into());
    let reply: Value = api.signed_post("/api/attest/boot", &boot_purpose(&log), fields).await?;
    // Only after the server took it. A boot it judged bad counts too: it was received.
    *reported = Some(digest);
    if let Some(reasons) = reply["reasons"].as_array().filter(|r| !r.is_empty()) {
        log_to(&crate::device_service::data_dir(), &format!("the server rejected this boot: {}", Value::Array(reasons.clone())));
    }
    Ok(())
}

/// Tells the server how this machine booted, once per boot state. It fails until
/// the server has this machine's attestation key, so a repeat is logged once.
///
/// Called by: service_body() in device_service.rs, as a background task on a managed machine.
pub async fn boot_loop(cfg: AgentConfig, signer: SharedSigner) {
    let (mut reported, mut last_error) = (None, String::new());
    loop {
        // Without a TPM there is no boot log the server could believe.
        let current = signer.read().ok().and_then(|s| s.clone().ok()).filter(|s| s.has_tpm());
        if let Some(current) = current {
            match report_boot(&cfg, current, &mut reported).await {
                Ok(()) => last_error.clear(),
                Err(e) if e != last_error => {
                    log_to(&crate::device_service::data_dir(), &format!("boot report: {e}"));
                    last_error = e;
                }
                Err(_) => {}
            }
        }
        tokio::time::sleep(BOOT_CHECK).await;
    }
}

/// The text both keys sign after the nonce. `server/utils/enrollment.ts` `enrollPurpose` builds the same.
///
/// Called by: run_once().
pub fn request_purpose(mldsa_spki_b64: &str, tpm_spki_b64: &str, name: &str, leaf_sha256_hex: &str) -> String {
    format!("enroll\n{}", purpose_digest(&format!("{mldsa_spki_b64}\n{tpm_spki_b64}\n{name}\n{leaf_sha256_hex}")))
}

/// How often a not-yet-enrolled machine asks again. Approval is pull-based — the
/// server cannot reach the machine — so this is also the longest wait between an
/// administrator approving and this PC collecting its device ID and signing.
pub const PENDING_RECHECK: Duration = Duration::from_secs(5 * 60);

/// Pending or failed: soon. Rejected: an administrator has to change their mind, so hourly.
/// Enrolled: the check for a due verification is cheap, so daily.
///
/// Called by: step(), to say when run_loop() asks again.
pub fn next_delay(last: &Result<Outcome, String>) -> Duration {
    match last {
        Ok(Outcome::Enrolled { .. }) => Duration::from_secs(24 * 60 * 60),
        Ok(Outcome::Rejected) => Duration::from_secs(60 * 60),
        Ok(Outcome::Pending { .. }) | Err(_) => PENDING_RECHECK,
    }
}

/// When the machine certificate was last accepted. A server that says it was not
/// (lapsed certificate, renamed PC) leaves the old time, so the check comes
/// round again instead of waiting another 30 days.
///
/// Called by: step().
pub fn verified_stamp(outcome: &Result<Outcome, String>, prior: Option<u64>, now: Option<u64>) -> Option<u64> {
    match outcome {
        Ok(Outcome::Enrolled { verified: Some(false), .. }) => prior,
        _ => now,
    }
}

/// Whether the last good verification is old enough to repeat. A clock that
/// went backwards is not "due".
///
/// Called by: settled().
pub fn due(verified_at: SystemTime, now: SystemTime) -> bool {
    now.duration_since(verified_at).is_ok_and(|age| age >= REVERIFY_AFTER)
}

/// The machine's name as the server accepts it: 1-64 of letters, digits, '.', '_' and '-',
/// starting with a letter or digit.
///
/// Called by: run_loop(), with the computer's name.
pub fn sanitize_name(raw: &str) -> String {
    let mapped: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '-' })
        .collect();
    let trimmed = mapped.trim_start_matches(|c: char| !c.is_ascii_alphanumeric());
    let name: String = trimmed.chars().take(64).collect();
    if name.is_empty() { "windows-pc".to_string() } else { name }
}

/// `enrollment.json`: what the tray shows. Plain JSON, no secrets.
///
/// Written by step() and mark_checking(), read by read_state().
#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// `checking` (the service just started and has no answer yet), `enrolled`, `pending`,
    /// `rejected` or `error`. The installer's last page reads this too (agent/setup-page).
    pub status: String,
    /// Pending-enrollment code to quote to an administrator.
    pub code: Option<String>,
    /// Why pending/rejected, when the server gave one.
    pub reason: Option<String>,
    /// Unix seconds of the last time the server enrolled or re-verified this machine.
    pub verified_at: Option<u64>,
    /// The server has this machine's TPM evidence; until then each day asks again.
    #[serde(default)]
    pub attested: bool,
}

/// Nothing to ask the server until re-verification is due, unless it still lacks the TPM evidence.
///
/// Called by: step() and checking().
pub fn settled(state: &State, now: SystemTime) -> bool {
    state.attested && state.verified_at.is_some_and(|v| !due(UNIX_EPOCH + Duration::from_secs(v), now))
}

/// Making the state from an answer.
impl State {
    /// `verified_at` is only kept for an `Enrolled` outcome.
    ///
    /// Called by: step().
    pub fn from(outcome: &Result<Outcome, String>, verified_at: Option<u64>) -> Self {
        let (status, code, reason) = match outcome {
            Ok(Outcome::Enrolled { .. }) => ("enrolled", None, None),
            Ok(Outcome::Pending { code, reason }) => ("pending", Some(code.clone()), Some(reason.clone())),
            Ok(Outcome::Rejected) => ("rejected", None, None),
            Err(e) => ("error", None, Some(e.clone())),
        };
        let verified_at = if status == "enrolled" { verified_at } else { None };
        let attested = matches!(outcome, Ok(Outcome::Enrolled { attested: true, .. }));
        State { status: status.into(), code, reason, verified_at, attested }
    }
}

/// What the file says from the service's start until the first answer, or `None` to leave
/// it alone (nothing will be asked). Without this, an answer from before a reinstall
/// would pass for the new one.
///
/// Called by: mark_checking().
pub fn checking(prior: Option<State>, now: SystemTime) -> Option<State> {
    if prior.as_ref().is_some_and(|s| settled(s, now)) {
        return None;
    }
    let (verified_at, attested) = prior.map_or((None, false), |s| (s.verified_at, s.attested));
    Some(State { status: "checking".into(), code: None, reason: None, verified_at, attested })
}

/// Writes `checking` over the last run's answer. The service calls it before it reports
/// itself running, because the installer reads the file as soon as it does.
///
/// Called by: service_body() in device_service.rs.
pub fn mark_checking(dir: &Path) {
    let Some(parent) = dir.parent() else { return };
    // As in `step`: only while nobody else could have redirected the file.
    if crate::enroll::system_owned(parent).is_err() {
        return;
    }
    let file = parent.join(STATE_FILE);
    if let Some(Err(e)) = checking(read_state(&file), SystemTime::now()).map(|s| write_state(&file, &s)) {
        log_to(dir, &e);
    }
}

/// Adds what only this PC knows to the server's reason for not admitting it: the server
/// sees that no certificate came, not why.
///
/// Called by: run_once(), for a pending answer.
pub fn explain(reason: &str, no_certificate: Option<&str>) -> String {
    match no_certificate {
        Some(why) => reason.replacen("no machine certificate", &format!("no machine certificate ({why})"), 1),
        None => reason.to_string(),
    }
}

/// Replaces the file whole: the tray never reads half of it.
///
/// Called by: step() and mark_checking().
///
/// # Errors
/// `Err` if the file can't be written or renamed into place.
pub fn write_state(file: &Path, state: &State) -> Result<(), String> {
    // Written beside the real file and then renamed over it, which happens in one step.
    let tmp = file.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(state).map_err(|e| e.to_string())?)
        .and_then(|()| std::fs::rename(&tmp, file))
        .map_err(|e| format!("writing {}: {e}", file.display()))
}

/// The one line the tray shows about enrollment.
///
/// Called by: read_state_text().
pub fn status_text(state: Option<&State>) -> String {
    let Some(s) = state else { return "Not enrolled".into() };
    match s.status.as_str() {
        "checking" => "Checking with the server".into(),
        "enrolled" => "Enrolled".into(),
        "pending" => {
            let mins = PENDING_RECHECK.as_secs() / 60;
            format!(
                "Waiting for approval. Code: {}. This PC checks with the server every {mins} minutes and starts signing once approved, up to {mins} minutes after approval.",
                s.code.as_deref().unwrap_or("?")
            )
        }
        "rejected" => "Rejected by an administrator".into(),
        _ => format!("Not enrolled yet: {}", s.reason.as_deref().unwrap_or("unknown error")),
    }
}

/// The state file the service wrote, for the tray (a user process: the file is world-readable).
///
/// Called by: show_menu() in tray.rs, not_enrolled_message() in device_service.rs, and the native
/// host's `device-status` message (main.rs).
pub fn read_state_text() -> String {
    let dir = crate::device_service::data_dir();
    status_text(dir.parent().and_then(|p| read_state(&p.join(STATE_FILE))).as_ref())
}

/// The state in `file`; None if it is missing or isn't valid JSON.
///
/// Called by: read_state_text(), step() and mark_checking().
fn read_state(file: &Path) -> Option<State> {
    serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()
}

/// The `attestation` object for this request: a challenge only this TPM can open,
/// and its statement that the signing key is its own. Any failure only means the
/// request goes without, which the server records as not verified.
///
/// Called by: run_once(), when the machine has a TPM key.
///
/// # Errors
/// `Err` with the reason, which run_once() sends along for the administrator to see.
async fn attestation(client: &reqwest::Client, base: &str, signed: &[u8]) -> Result<Value, String> {
    // TPM calls block, so they run on a worker thread and not on the event loop.
    let (attestor, ek_chain, ak_public) = tokio::task::spawn_blocking(|| {
        let attestor = Attestor::open(AK_KEY, SIGN_KEY, true)?;
        let mut ek_chain = vec![attestor.ek_cert()?];
        ek_chain.extend(attestor.ek_intermediates().into_iter().take(MAX_INTERMEDIATES));
        let ak_public = attestor.ak_public()?;
        Ok::<_, String>((attestor, ek_chain, ak_public))
    })
    .await
    .map_err(|e| e.to_string())??;
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let reply: Value = client
        .post(format!("{base}/api/enroll/challenge"))
        .json(&json!({ "ekChain": ek_chain.iter().map(|c| b64(c)).collect::<Vec<_>>(), "akPublic": b64(&ak_public) }))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| format!("challenge request failed: {e}"))?
        .json()
        .await
        .map_err(|e| format!("parsing the challenge: {e}"))?;
    // Instead of a challenge the server may say why it won't make one.
    if let Some(reason) = reply["reason"].as_str() {
        return Err(reason.to_string());
    }
    let challenge: Challenge = serde_json::from_value(reply).map_err(|e| format!("parsing the challenge: {e}"))?;
    let signed = signed.to_vec();
    tokio::task::spawn_blocking(move || attestor.answer(&challenge, &signed)).await.map_err(|e| e.to_string())?
}

/// One exchange: nonce, both signatures, the server's answer. HTTPS trusts only
/// `cfg.ca_bundle`, the way every other agent call without a user does.
///
/// Called by: step().
///
/// # Errors
/// `Err` if the CA bundle can't be read, a signature fails, or the server can't be reached or
/// refuses.
pub async fn run_once(cfg: &AgentConfig, keys: &MachineKeys, name: &str) -> Result<Outcome, String> {
    let ca_pem = std::fs::read(&cfg.ca_bundle).map_err(|e| format!("reading CA bundle: {e}"))?;
    crate::attest::install_tls_provider();
    let client = crate::device_api::trusting(&ca_pem)?
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("building HTTP client: {e}"))?;
    let base = cfg.server.trim_end_matches('/');
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let mldsa = b64(&keys.0.public_spki_der());
    // Without a TPM key the empty string is signed for, and the request says what this PC has instead.
    let tpm = keys.1.as_ref().map(|k| k.public_spki_der().map(|d| b64(&d))).transpose()?;

    let nonce: Value = client
        .post(format!("{base}/api/enroll/nonce"))
        .json(&json!({ "mlDsaSpki": mldsa }))
        .send()
        .await
        .map_err(|e| format!("nonce request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("nonce request returned an error status: {e}"))?
        .json()
        .await
        .map_err(|e| format!("parsing nonce response: {e}"))?;
    let nonce = nonce["nonce"].as_str().ok_or("the server's nonce reply had no nonce")?.to_string();

    // The company machine certificate, if one is configured and usable. Without it the
    // request simply waits for approval; the reason is logged, never fatal.
    let (machine, no_certificate) = match cfg.machine_cert_issuer.as_deref().map(crate::machine_cert::find) {
        Some(Ok(m)) => (Some(m), None),
        Some(Err(e)) => {
            log_to(&crate::device_service::data_dir(), &format!("enrollment without a machine certificate: {e}"));
            (None, Some(e))
        }
        None => (None, Some("no company CA name is set on this PC".to_string())),
    };
    // The certificate's hash is part of what is signed, so the certificate can't be swapped.
    let leaf = machine.as_ref().map(|m| m.leaf_sha256_hex.as_str()).unwrap_or("");
    let input = signing_input(&nonce, &request_purpose(&mldsa, tpm.as_deref().unwrap_or(""), name, leaf));
    let signature = keys.0.sign(input.as_bytes());
    let mut body = json!({ "mlDsaSpki": mldsa, "name": name, "nonce": nonce, "signature": b64(&signature) });
    if let Some(key) = &keys.1 {
        body["tpmSpki"] = json!(tpm);
        body["tpmSignature"] = json!(b64(&key.sign_sha256_p1363(input.as_bytes())?));
        match attestation(&client, base, input.as_bytes()).await {
            Ok(evidence) => body["attestation"] = evidence,
            Err(e) => {
                log_to(&crate::device_service::data_dir(), &format!("enrollment without TPM attestation: {e}"));
                // The administrator sees it beside the request.
                body["attestationError"] = json!(e);
            }
        }
    } else {
        body["noTpm"] = json!(if tpm_state() == Ok(TpmState::V12) { "1.2" } else { "none" });
    }
    if let Some(m) = &machine {
        body["machine"] = json!({
            "chain": m.chain.iter().map(|c| b64(c)).collect::<Vec<_>>(),
            "signature": b64(&m.sign(input.as_bytes())?),
        });
    }
    let outcome = client
        .post(format!("{base}/api/enroll"))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("enroll request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("enroll request returned an error status: {e}"))?
        .json::<Outcome>()
        .await
        .map_err(|e| format!("parsing the enroll reply: {e}"))?;
    Ok(match outcome {
        Outcome::Pending { code, reason } => {
            Outcome::Pending { code, reason: explain(&reason, no_certificate.as_deref()) }
        }
        other => other,
    })
}

/// Runs for as long as the service does.
///
/// Asks to be enrolled, waits as long as the answer calls for, and asks again.
///
/// Called by: service_body() in device_service.rs, as a background task on a managed machine.
pub async fn run_loop(cfg: AgentConfig, dir: PathBuf, signer: SharedSigner) {
    let name = sanitize_name(&std::env::var("COMPUTERNAME").unwrap_or_default());
    let state_file = dir.parent().map(|p| p.join(STATE_FILE));
    let mut keys: Option<Arc<MachineKeys>> = None;
    loop {
        let delay = step(&cfg, &dir, &signer, &mut keys, &name, state_file.as_deref()).await;
        tokio::time::sleep(delay).await;
    }
}

/// One round of run_loop(): make or load the keys if needed, ask the server, write the state
/// file, and start signing once enrolled. Returns how long to wait before the next round.
///
/// Called by: run_loop().
async fn step(
    cfg: &AgentConfig,
    dir: &Path,
    signer: &SharedSigner,
    keys: &mut Option<Arc<MachineKeys>>,
    name: &str,
    state_file: Option<&Path>,
) -> Duration {
    // A poisoned lock (a writer panicked) still holds a whole value, so use it.
    let have_signer = signer.read().unwrap_or_else(|e| e.into_inner()).is_ok();
    // Already enrolled and verified recently: nothing to ask until it is due.
    if have_signer {
        if state_file.and_then(read_state).is_some_and(|s| settled(&s, SystemTime::now())) {
            return next_delay(&Ok(Outcome::Enrolled { device_id: String::new(), verified: None, attested: true }));
        }
    }
    // Files under ProgramData\RUDRM are only written while nobody else could have redirected them.
    // Writes the state file, if that is safe.
    let say = |state: &State| {
        if let Some(file) = state_file {
            if file.parent().is_some_and(|p| crate::enroll::system_owned(p).is_ok()) {
                if let Err(e) = write_state(file, state) {
                    log_to(dir, &e);
                }
            }
        }
    };

    if keys.is_none() {
        let d = dir.to_path_buf();
        // Making TPM keys can take half a minute, so it runs on a worker thread. The last
        // and_then merges "the thread crashed" with "making the keys failed".
        let made = tokio::task::spawn_blocking(move || crate::enroll::load_or_create_keys(&d))
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
        match made {
            Ok(k) => *keys = Some(Arc::new(k)),
            Err(e) => {
                log_to(dir, &format!("making the device key: {e}"));
                let failed: Result<Outcome, String> = Err(e);
                say(&State::from(&failed, None));
                return next_delay(&failed);
            }
        }
    }
    let Some(k) = keys.clone() else { return next_delay(&Err(String::new())) };

    let outcome = run_once(cfg, &k, name).await;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok().map(|d| d.as_secs());
    // The earlier verification time, read before the file is overwritten.
    let prior = state_file.and_then(read_state).and_then(|s| s.verified_at);
    say(&State::from(&outcome, verified_stamp(&outcome, prior, now)));
    match &outcome {
        Err(e) => log_to(dir, &format!("enrollment: {e}")),
        Ok(Outcome::Enrolled { device_id, .. }) => {
            if let Err(e) = adopt(dir, signer, device_id).await {
                log_to(dir, &format!("enrollment: {e}"));
            }
        }
        Ok(Outcome::Pending { code, .. }) => log_to(dir, &format!("enrollment: waiting for approval, code {code}")),
        Ok(Outcome::Rejected) => log_to(dir, "enrollment: an administrator rejected this machine"),
    }
    next_delay(&outcome)
}

/// Records the id the server gave this machine and starts signing with the key.
///
/// Called by: step(), after each answer that says "enrolled".
///
/// # Errors
/// `Err` if the id can't be stored or the key can't be loaded.
async fn adopt(dir: &Path, signer: &SharedSigner, device_id: &str) -> Result<(), String> {
    let d = dir.to_path_buf();
    let (id, signer) = (device_id.to_string(), signer.clone());
    tokio::task::spawn_blocking(move || {
        if read_device_id(&d).ok().as_deref() != Some(id.as_str()) {
            crate::enroll::set_device_id(&d, &id)?;
        }
        let mut current = signer.write().unwrap_or_else(|e| e.into_inner());
        // Only when there is no signer yet: a working one is never replaced.
        if current.is_err() {
            *current = Ok(Arc::new(EnrolledSigner::load(&d)?));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Pure functions and one temporary file; no server and no TPM.
#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    /// Only a refused machine certificate keeps the old time.
    #[test]
    fn refused_certificate_keeps_the_old_verification_time() {
        let said = |v| Ok(Outcome::Enrolled { device_id: "d".into(), verified: v, attested: false });
        assert_eq!(verified_stamp(&said(Some(true)), Some(5), Some(100)), Some(100));
        assert_eq!(verified_stamp(&said(None), Some(5), Some(100)), Some(100));
        assert_eq!(verified_stamp(&said(Some(false)), Some(5), Some(100)), Some(5));
        assert_eq!(verified_stamp(&said(Some(false)), None, Some(100)), None);
        let parsed: Outcome = serde_json::from_str(r#"{"status":"enrolled","deviceId":"d","verified":false}"#).unwrap();
        assert_eq!(parsed, Outcome::Enrolled { device_id: "d".into(), verified: Some(false), attested: false });
    }

    /// Built the same way as on the server.
    #[test]
    fn request_purpose_matches_server() {
        // server/utils/enrollment.ts enrollPurpose(): "enroll\n" + purposeDigest(spki\ntpm\nname\nleaf)
        assert_eq!(
            request_purpose("a", "b", "pc-1", ""),
            format!("enroll\n{}", crate::device_api::purpose_digest("a\nb\npc-1\n"))
        );
    }

    /// The wait after each kind of answer.
    #[test]
    fn next_delay_by_outcome() {
        let min = |m: u64| Duration::from_secs(m * 60);
        assert_eq!(next_delay(&Ok(Outcome::Pending { code: "c".into(), reason: "r".into() })), min(5));
        assert_eq!(next_delay(&Err("offline".into())), min(5));
        assert_eq!(next_delay(&Ok(Outcome::Rejected)), min(60));
        assert_eq!(next_delay(&Ok(Outcome::Enrolled { device_id: "d".into(), verified: None, attested: false })), min(24 * 60));
    }

    /// Due from day 30 on.
    #[test]
    fn reverify_due() {
        let now = SystemTime::now();
        let ago = |days: u64| now - Duration::from_secs(days * 86_400);
        assert!(!due(ago(29), now));
        assert!(due(ago(30), now));
        // A clock that went backwards is not "due".
        assert!(!due(now + Duration::from_secs(3600), now));
    }

    /// Bad characters, a bad start, an empty name and a long one.
    #[test]
    fn machine_name_is_made_safe_for_the_server() {
        // The server accepts 1-64 of letters, digits, '.', '_', '-', starting with a letter or digit.
        assert_eq!(sanitize_name("PC-042"), "PC-042");
        assert_eq!(sanitize_name("PC 042!"), "PC-042-");
        assert_eq!(sanitize_name("__x"), "x");
        assert_eq!(sanitize_name(""), "windows-pc");
        assert_eq!(sanitize_name(&"a".repeat(100)).len(), 64);
    }

    /// The exact line the tray shows for every state.
    #[test]
    fn status_text_says_what_is_happening() {
        let pending = State::from(&Ok(Outcome::Pending { code: "AB12-CD34-EF56".into(), reason: "no machine certificate".into() }), None);
        assert_eq!(
            status_text(Some(&pending)),
            "Waiting for approval. Code: AB12-CD34-EF56. This PC checks with the server every 5 minutes and starts signing once approved, up to 5 minutes after approval."
        );
        let enrolled = State::from(&Ok(Outcome::Enrolled { device_id: "d".into(), verified: None, attested: false }), Some(1));
        assert_eq!(status_text(Some(&enrolled)), "Enrolled");
        assert_eq!(status_text(Some(&State::from(&Ok(Outcome::Rejected), None))), "Rejected by an administrator");
        assert_eq!(status_text(Some(&State::from(&Err("offline".into()), None))), "Not enrolled yet: offline");
        assert_eq!(status_text(None), "Not enrolled");
    }

    /// The old code and reason go, the verification time stays.
    #[test]
    fn a_restart_marks_an_old_answer_as_being_checked() {
        let now = UNIX_EPOCH + Duration::from_secs(100 * 86_400);
        let old = |status: &str, attested, verified_at| State { status: status.into(), code: Some("A".into()), reason: Some("r".into()), verified_at, attested };
        let c = checking(Some(old("pending", false, None)), now).unwrap();
        assert_eq!((c.status.as_str(), c.code, c.reason), ("checking", None, None));
        // The last verification is kept: the server may not repeat it.
        assert_eq!(checking(Some(old("enrolled", false, Some(5))), now).unwrap().verified_at, Some(5));
        assert_eq!(checking(None, now).unwrap().status, "checking");
        assert!(checking(Some(old("enrolled", true, Some(99 * 86_400))), now).is_none(), "nothing will be asked");
    }

    /// The local reason is added only where the server says no certificate came.
    #[test]
    fn the_reason_says_what_only_this_pc_knows() {
        assert_eq!(explain("TPM attestation: bad; no machine certificate", Some("none found")), "TPM attestation: bad; no machine certificate (none found)");
        // Not asked for, or refused for a reason the server gives.
        assert_eq!(explain("this PC has no TPM 2.0", Some("none found")), "this PC has no TPM 2.0");
        assert_eq!(explain("machine certificate: revoked", None), "machine certificate: revoked");
    }

    /// The file's field names are what the tray and the installer page read.
    #[test]
    fn state_file_is_plain_json_for_the_tray() {
        let dir = std::env::temp_dir().join(format!("rudrm-enroll-state-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("enrollment.json");
        write_state(&file, &State::from(&Ok(Outcome::Pending { code: "AAAA-BBBB-CCCC".into(), reason: "no machine certificate".into() }), None)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(v["status"], "pending");
        assert_eq!(v["code"], "AAAA-BBBB-CCCC");
        assert_eq!(v["reason"], "no machine certificate");
        assert!(v["verifiedAt"].is_null());
        write_state(&file, &State::from(&Ok(Outcome::Enrolled { device_id: "d".into(), verified: None, attested: false }), Some(1_700_000_000))).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(v["status"], "enrolled");
        assert_eq!(v["verifiedAt"], 1_700_000_000u64);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A reply without the field counts as "not recorded".
    #[test]
    fn a_reply_says_whether_the_attestation_was_recorded() {
        let parse = |t: &str| serde_json::from_str::<Outcome>(t).unwrap();
        let with = parse(r#"{"status":"enrolled","deviceId":"d","attested":true}"#);
        assert!(matches!(with, Outcome::Enrolled { attested: true, .. }));
        assert!(matches!(parse(r#"{"status":"enrolled","deviceId":"d"}"#), Outcome::Enrolled { attested: false, .. }));
        assert!(State::from(&Ok(with), Some(1)).attested);
    }

    /// All three conditions are needed.
    #[test]
    fn an_enrolled_machine_is_left_alone_only_when_attested_and_recently_verified() {
        let now = UNIX_EPOCH + Duration::from_secs(100 * 86_400);
        let state = |attested, verified_at| State { status: "enrolled".into(), code: None, reason: None, verified_at, attested };
        assert!(settled(&state(true, Some(99 * 86_400)), now));
        assert!(!settled(&state(false, Some(99 * 86_400)), now), "not attested yet");
        assert!(!settled(&state(true, Some(10 * 86_400)), now), "verification is old");
        assert!(!settled(&state(true, None), now));
        // A file written before this field existed reads as not attested.
        let old: State = serde_json::from_str(r#"{"status":"enrolled","code":null,"reason":null,"verifiedAt":1}"#).unwrap();
        assert!(!old.attested);
    }

    /// The hash is SHA-256 of the log, in lower-case hex.
    #[test]
    fn the_boot_report_is_signed_as_the_server_expects() {
        assert_eq!(boot_purpose(b"hello"), "boot\n2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    }

    /// The quotes here are only a tail with a digest, which is all to_report() reads.
    #[test]
    fn a_boot_is_reported_only_when_it_differs_from_the_last_one_accepted() {
        let quote = |digest: u8| crate::signer::Quote {
            attest: base64::engine::general_purpose::STANDARD.encode([&[0u8; 8][..], &[0, 32], &[digest; 32]].concat()),
            signature: String::new(),
        };
        assert_eq!(to_report(Some(&quote(1)), None), Some([1; 32]));
        assert_eq!(to_report(Some(&quote(1)), Some([1; 32])), None);
        assert_eq!(to_report(Some(&quote(2)), Some([1; 32])), Some([2; 32]));
        assert_eq!(to_report(None, None), None, "no quote, nothing the server could check");
    }
}
