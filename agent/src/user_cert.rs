//! The person's RUDRM client certificate, from the Windows certificate store
//! (2026-12-10). The clip routes the Office add-ins use need two identities:
//! the *person* (this certificate, over mTLS) and the *machine* (the device
//! key, signing - see device_api.rs). So Word and PowerPoint act as whoever
//! is signed in to Windows, not as the device's owner.
//!
//! The certificate is the same one Edge and the protected viewer's WebView2
//! sign in with: `CurrentUser\My`, issued by the RUDRM classical
//! intermediate, ECDSA P-384. Its key is not exportable, so it never leaves
//! Windows: rustls-cng has CNG sign the TLS handshake. (rustls can't present
//! an ML-DSA certificate - the device's - but ECDSA is fine.)
//!
//! Which certificate, first match (`resolve_choice`):
//! 1. `--user <email>` or the `RUDRM_AGENT_USER` environment variable: pinned
//!    for this run (tests, scripts);
//! 2. the *registered user*, `HKCU\Software\RUDRM\Agent\User` - what the
//!    tray icon's menu and `rudrm-agent user set` write, per Windows account;
//! 3. the only usable certificate.
//! Several usable certificates and no choice is an error that lists them,
//! rather than a guess.

// "CNG" is Windows' crypto API. We never see the private key: we hold a handle
// and ask Windows to sign with it. "DER" is a certificate's binary form.
use rustls::pki_types::CertificateDer;
use rustls_cng::config::CngCredentials;
use rustls_cng::store::{CertStore, CertStoreType};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use x509_cert::der::Decode;
use x509_cert::Certificate;

/// Issuer CN of every RUDRM user certificate (pki/user-pki.sh).
pub const USER_CA_CN: &str = "RUDRM Classical Intermediate CA";

// What the TLS client needs, plus who it is.
pub struct UserCert {
    pub email: String,
    /// SHA-256 of the certificate, uppercase hex - what the server enrols.
    pub fingerprint: String,
    pub credentials: CngCredentials,
}

/// What a store entry tells us before we try its key.
#[derive(Debug, PartialEq)]
struct Candidate {
    email: String,
    not_before: u64,
    not_after: u64,
}

// Returns None for anything that isn't a RUDRM user certificate; `?` works on
// Option too ("if None, return None").
fn candidate_from_der(der: &[u8]) -> Option<Candidate> {
    let cert = Certificate::from_der(der).ok()?;
    let tbs = cert.tbs_certificate();
    let issuer_cn = common_name(tbs.issuer())?;
    if issuer_cn != USER_CA_CN {
        return None;
    }
    let email = common_name(tbs.subject())?;
    let v = tbs.validity();
    Some(Candidate {
        email,
        not_before: v.not_before.to_unix_duration().as_secs(),
        not_after: v.not_after.to_unix_duration().as_secs(),
    })
}

fn common_name(name: &x509_cert::name::Name) -> Option<String> {
    // RFC 4514 string, e.g. "CN=alice@rudrm.test,O=RUDRM Test".
    let s = name.to_string();
    s.split(',').find_map(|part| part.trim().strip_prefix("CN=").map(|v| v.to_string()))
}

/// Picks one certificate from the usable ones (already filtered for issuer,
/// dates and a private key).
// `'a`: the returned reference points into `usable`, not into `wanted`. The
// `match` on a slice has cases for empty, exactly one, and several.
fn choose<'a>(usable: &'a [String], wanted: Option<&str>) -> Result<&'a String, String> {
    match wanted {
        Some(w) => usable
            .iter()
            .find(|e| e.eq_ignore_ascii_case(w))
            .ok_or_else(|| {
                format!(
                    "no usable RUDRM certificate for {w} in your Windows certificate store (found: {})",
                    if usable.is_empty() { "none".to_string() } else { usable.join(", ") }
                )
            }),
        None => match usable {
            [] => Err("no RUDRM user certificate in your Windows certificate store (CurrentUser\\My). Import your .p12 first".into()),
            [one] => Ok(one),
            many => Err(format!(
                "several RUDRM certificates in your Windows certificate store ({}); choose one with --user <email> or RUDRM_AGENT_USER",
                many.join(", ")
            )),
        },
    }
}

/// Which person to act for, given the usable certificates (`list`).
pub fn resolve_choice(pinned: Option<&str>, registered: Option<&str>, usable: &[String]) -> Result<String, String> {
    if let Some(p) = pinned {
        return choose(usable, Some(p)).cloned();
    }
    if let Some(r) = registered {
        return choose(usable, Some(r)).cloned().map_err(|_| {
            format!("the registered user {r} has no usable RUDRM certificate here; choose another in the tray menu or with rudrm-agent user set")
        });
    }
    choose(usable, None).cloned()
}

/// Emails of the usable RUDRM certificates in CurrentUser\My, sorted and
/// without duplicates.
pub fn list() -> Result<Vec<String>, String> {
    let mut v: Vec<String> = usable_contexts()?.into_iter().map(|(e, _, _)| e).collect();
    v.sort();
    v.dedup();
    Ok(v)
}

// `type` is a typedef / using alias: (email, certificate, private key handle).
type Usable = (String, rustls_cng::cert::CertContext, rustls_cng::key::NCryptKey);

fn usable_contexts() -> Result<Vec<Usable>, String> {
    let store = CertStore::open(CertStoreType::CurrentUser, "my").map_err(|e| format!("opening CurrentUser\\My: {e}"))?;
    let contexts = store.find_by_issuer_str(USER_CA_CN).map_err(|e| format!("searching CurrentUser\\My: {e}"))?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);

    let mut usable = Vec::new();
    // Keep certificates that parse, are within their validity dates, and whose key
    // can actually be opened.
    for ctx in contexts {
        let Some(c) = candidate_from_der(ctx.as_der()) else { continue };
        if now < c.not_before || now > c.not_after {
            continue;
        }
        // Silent: never pop a Windows dialog from a background agent.
        let Ok(key) = ctx.acquire_key(true) else { continue };
        usable.push((c.email, ctx, key));
    }
    Ok(usable)
}

/// Finds the person's certificate and its CNG key.
pub fn find(wanted: Option<&str>) -> Result<UserCert, String> {
    let usable = usable_contexts()?;
    let emails: Vec<String> = usable.iter().map(|(e, _, _)| e.clone()).collect();
    let chosen = choose(&emails, wanted)?.clone();
    // `into_iter` moves the items out of the list (the key handle can't be copied).
    let (email, ctx, key) = usable.into_iter().find(|(e, _, _)| *e == chosen).expect("chosen from this list");

    let leaf = ctx.as_der().to_vec();
    // Each hash byte as two hex digits, joined.
    let fingerprint = Sha256::digest(&leaf).iter().map(|b| format!("{b:02X}")).collect();
    // The server only needs the leaf: it trusts the intermediate itself.
    let chain = vec![CertificateDer::from(leaf)];
    Ok(UserCert { email, fingerprint, credentials: CngCredentials { key, chain } })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn choose_rules() {
        assert_eq!(choose(&s(&["a@x.test"]), None).unwrap(), "a@x.test");
        assert!(choose(&s(&[]), None).unwrap_err().contains("Import your .p12"));
        let many = s(&["a@x.test", "b@x.test"]);
        assert!(choose(&many, None).unwrap_err().contains("--user"));
        assert_eq!(choose(&many, Some("B@x.test")).unwrap(), "b@x.test");
        assert!(choose(&many, Some("c@x.test")).unwrap_err().contains("found: a@x.test, b@x.test"));
    }

    #[test]
    fn resolve_choice_order() {
        let many = s(&["a@x.test", "b@x.test"]);
        assert_eq!(resolve_choice(Some("a@x.test"), Some("b@x.test"), &many).unwrap(), "a@x.test");
        assert_eq!(resolve_choice(None, Some("b@x.test"), &many).unwrap(), "b@x.test");
        assert!(resolve_choice(None, Some("c@x.test"), &many).unwrap_err().contains("registered user c@x.test"));
        assert!(resolve_choice(None, None, &many).unwrap_err().contains("several"));
        assert_eq!(resolve_choice(None, None, &s(&["a@x.test"])).unwrap(), "a@x.test");
    }

    #[test]
    fn reads_a_real_rudrm_user_cert() {
        // The test PKI's alice certificate, if this checkout has one.
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../pki/out/classical/users/alice.crt");
        let Ok(pem) = std::fs::read(path) else { return };
        let der = pem::parse(pem).unwrap().into_contents();
        let c = candidate_from_der(&der).expect("a RUDRM user cert");
        assert_eq!(c.email, "alice@rudrm.test");
        assert!(c.not_after > c.not_before);
        // The device cert has a different issuer: not a user certificate.
        let dev = concat!(env!("CARGO_MANIFEST_DIR"), "/../pki/out/pq/devices/device-01.crt");
        if let Ok(pem) = std::fs::read(dev) {
            assert_eq!(candidate_from_der(&pem::parse(pem).unwrap().into_contents()), None);
        }
    }
}
