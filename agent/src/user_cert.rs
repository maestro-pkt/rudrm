//! The person's RUDRM client certificate, from the Windows certificate store
//! (2026-12-10). The clip routes the Office add-ins use need two identities:
//! the *person* (this certificate, over mTLS) and the *machine* (the device
//! key, signing - see device_api.rs). So Word and PowerPoint act as whoever
//! is signed in to Windows, not as the device's owner.
//!
//! The certificate is the same one Edge and the protected viewer's WebView2
//! sign in with: `CurrentUser\My`, issued by this deployment's classical
//! intermediate - whoever that is in the configured CA bundle, not one fixed
//! name (a deployment may rename its CA) - ECDSA P-384. Its key is not
//! exportable, so it never leaves Windows: rustls-cng has CNG sign the TLS
//! handshake. (rustls can't present an ML-DSA certificate - the device's -
//! but ECDSA is fine.)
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

/// Issuer CN of the test PKI's user certificates (pki/user-pki.sh defaults).
/// Kept as a fallback for machines with no readable CA bundle configured;
/// a deployment's own CA (whatever it is named) comes from its bundle.
pub const USER_CA_CN: &str = "RUDRM Classical Intermediate CA";

/// The issuer CNs whose certificates count as RUDRM user certificates: the
/// subjects of the configured CA bundle's certificates (its root and
/// intermediate), plus the legacy test-PKI name above. Deriving them from
/// the bundle is what makes a renamed deployment CA work at all: with a
/// fixed name, such a machine's store searches come back empty and the
/// agent reports that no certificate is imported.
pub fn trusted_issuer_cns(ca_bundle: Option<&std::path::Path>) -> Vec<String> {
    let mut cns = vec![USER_CA_CN.to_string()];
    if let Some(path) = ca_bundle {
        if let Ok(bytes) = std::fs::read(path) {
            if let Ok(blocks) = pem::parse_many(&bytes) {
                for block in blocks {
                    if let Ok(cert) = Certificate::from_der(block.contents()) {
                        if let Some(cn) = common_name(cert.tbs_certificate().subject()) {
                            if !cns.contains(&cn) {
                                cns.push(cn);
                            }
                        }
                    }
                }
            }
        }
    }
    cns
}

// What the TLS client needs, plus who it is.
/// The person's certificate plus what TLS needs to sign with it: email,
/// SHA-256 fingerprint (what the server enrolls), and the CNG credentials.
pub struct UserCert {
    /// Certificate subject email (CN).
    pub email: String,
    /// SHA-256 of the certificate, uppercase hex - what the server enrolls.
    pub fingerprint: String,
    /// CNG credentials: Windows signs with the non-exportable key.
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
fn candidate_from_der(der: &[u8], issuers: &[String]) -> Option<Candidate> {
    let cert = Certificate::from_der(der).ok()?;
    let tbs = cert.tbs_certificate();
    let issuer_cn = common_name(tbs.issuer())?;
    if !issuers.iter().any(|cn| cn == &issuer_cn) {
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
pub fn list(issuers: &[String]) -> Result<Vec<String>, String> {
    let mut v: Vec<String> = usable_contexts(issuers)?.into_iter().map(|(e, _, _)| e).collect();
    v.sort();
    v.dedup();
    Ok(v)
}

// `type` is a typedef / using alias: (email, certificate, private key handle).
type Usable = (String, rustls_cng::cert::CertContext, rustls_cng::key::NCryptKey);

fn usable_contexts(issuers: &[String]) -> Result<Vec<Usable>, String> {
    let store = CertStore::open(CertStoreType::CurrentUser, "my").map_err(|e| format!("opening CurrentUser\\My: {e}"))?;
    // Every certificate, filtered in `candidate_from_der`: searching the store
    // by issuer name would need one search per trusted CN and would miss
    // issuers whose DN spelling differs from the search string.
    let contexts = store.find_all().map_err(|e| format!("searching CurrentUser\\My: {e}"))?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);

    let mut usable = Vec::new();
    // Keep certificates that parse, are within their validity dates, and whose key
    // can actually be opened.
    for ctx in contexts {
        let Some(c) = candidate_from_der(ctx.as_der(), issuers) else { continue };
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
pub fn find(wanted: Option<&str>, issuers: &[String]) -> Result<UserCert, String> {
    let usable = usable_contexts(issuers)?;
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
        // Issuers from this checkout's own CA bundle: a PKI built with a
        // renamed CA ("Acme Corp …") must still be recognized.
        let bundle = concat!(env!("CARGO_MANIFEST_DIR"), "/../pki/out/classical/ca-bundle.pem");
        let issuers = trusted_issuer_cns(Some(std::path::Path::new(bundle)));
        let c = candidate_from_der(&der, &issuers).expect("a RUDRM user cert");
        assert!(c.email.contains('@'), "subject CN is a person's email: {}", c.email);
        assert!(c.not_after > c.not_before);
        // An issuer that is not trusted rejects the same certificate.
        assert_eq!(candidate_from_der(&der, &["No Such CA".to_string()]), None);
        // The device cert has a different issuer: not a user certificate.
        let dev = concat!(env!("CARGO_MANIFEST_DIR"), "/../pki/out/pq/devices/device-01.crt");
        if let Ok(pem) = std::fs::read(dev) {
            assert_eq!(candidate_from_der(&pem::parse(pem).unwrap().into_contents(), &issuers), None);
        }
    }
}
