//! The person's RUDRM client certificate, from the Windows certificate store
//! (2026-12-10). The clip routes the Office add-ins use need two identities:
//! the *person* (this certificate, over mTLS) and the *machine* (the device
//! key, signing - see device_api.rs). So Word and PowerPoint act as whoever
//! is signed in to Windows, not as the device's owner.
//!
//! The certificate is the same one Edge and the protected viewer's WebView2
//! sign in with: `CurrentUser\My`, issued by a user CA in the configured CA
//! bundle - whatever it is named - ECDSA P-384. A bundle may hold several (an
//! old and a new one while a deployment moves), and one person may then have a
//! certificate from each: the newest the server accepts is used. Its key is not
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

/// The issuer CNs whose certificates count as RUDRM user certificates: the
/// subjects of the certificates in the configured CA bundle, without the
/// Services CA, which certifies servers. With no readable bundle, none.
///
/// Called by: follow_identity() in pipe.rs, and the `user` command in main.rs.
pub fn trusted_issuer_cns(ca_bundle: Option<&std::path::Path>) -> Vec<String> {
    let mut cns = Vec::new();
    // `ca_bundle.map(read)` is "maybe a path" turned into "maybe a read result"; anything but a
    // successful read ends here with the empty list.
    let Some(Ok(bytes)) = ca_bundle.map(std::fs::read) else { return cns };
    for block in pem::parse_many(&bytes).unwrap_or_default() {
        let Ok(cert) = Certificate::from_der(block.contents()) else { continue };
        let Some(cn) = common_name(cert.tbs_certificate().subject()) else { continue };
        // The RUDRM PKI puts an issuing CA's role in its name, after "RUDRM" or a test PKI's organization.
        if !cn.contains(" Services CA (") && !cns.contains(&cn) {
            cns.push(cn);
        }
    }
    cns
}

/// Puts the certificate that was issued last first.
///
/// `T` is whatever travels along with each candidate.
///
/// Called by: usable_contexts(), and a test.
fn newest_first<T>(found: &mut [(Candidate, T)]) {
    found.sort_by_key(|(c, _)| std::cmp::Reverse(c.not_before));
}

/// The emails, sorted and each once.
///
/// Called by: list() and find_all(), and a test.
fn people(emails: impl Iterator<Item = String>) -> Vec<String> {
    let mut v: Vec<String> = emails.collect();
    v.sort();
    v.dedup();
    v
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
    /// The certificate's common name: whose it is.
    email: String,
    /// Start of its validity, in Unix seconds.
    not_before: u64,
    /// End of its validity, in Unix seconds.
    not_after: u64,
}

/// Reads a certificate, and returns None for anything that isn't a RUDRM user certificate,
/// meaning one whose issuer isn't in `issuers`. (`?` works on Option too: "if None, return
/// None".)
///
/// Called by: usable_contexts(), and a test.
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

/// The CN (common name) of a certificate's subject or issuer, if it has one.
///
/// Called by: trusted_issuer_cns() and candidate_from_der().
fn common_name(name: &x509_cert::name::Name) -> Option<String> {
    // RFC 4514 string, e.g. "CN=alice@rudrm.test,O=RUDRM Test".
    let s = name.to_string();
    s.split(',').find_map(|part| part.trim().strip_prefix("CN=").map(|v| v.to_string()))
}

/// Picks one certificate from the usable ones (already filtered for issuer,
/// dates and a private key).
///
/// Called by: resolve_choice() and find_all().
///
/// # Errors
/// `Err`, worded for the person, if `wanted` isn't there, or nobody was named and there isn't
/// exactly one.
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
///
/// `pinned` comes from the command line or the environment, `registered` from the registry.
///
/// Called by: follow_identity() in pipe.rs, and `user list` in main.rs.
///
/// # Errors
/// `Err` if the chosen person has no usable certificate, or a choice is needed.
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
///
/// Called by: follow_identity() in pipe.rs, and `user list` and `user set` in main.rs.
///
/// # Errors
/// `Err` if the certificate store can't be read.
pub fn list(issuers: &[String]) -> Result<Vec<String>, String> {
    Ok(people(usable_contexts(issuers)?.into_iter().map(|(c, _)| c.email)))
}

/// One usable certificate: what is known about it, then the certificate and the handle to its
/// private key. (`type` is a typedef / using alias.)
type Usable = (Candidate, (rustls_cng::cert::CertContext, rustls_cng::key::NCryptKey));

/// The usable certificates, newest first.
///
/// Called by: list(), newest() and find_all().
///
/// # Errors
/// `Err` if the certificate store can't be read.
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
        usable.push((c, (ctx, key)));
    }
    newest_first(&mut usable);
    Ok(usable)
}

/// SHA-256 of a certificate as upper-case hex.
///
/// Called by: newest() and find_all().
fn fingerprint(der: &[u8]) -> String {
    // Each hash byte as two hex digits, joined.
    Sha256::digest(der).iter().map(|b| format!("{b:02X}")).collect()
}

/// The fingerprint of the person's newest usable certificate, to notice a new one.
///
/// Called by: follow_identity() in pipe.rs, on every look.
pub fn newest(email: &str, issuers: &[String]) -> Option<String> {
    let found = usable_contexts(issuers).ok()?;
    found.iter().find(|(c, _)| c.email.eq_ignore_ascii_case(email)).map(|(_, (ctx, _))| fingerprint(ctx.as_der()))
}

/// The person's certificates and their CNG keys, newest first. At least one.
///
/// Called by: follow_identity() in pipe.rs, when the person or their newest certificate changed.
///
/// # Errors
/// `Err` if the store can't be read, or choose() finds nobody.
pub fn find_all(wanted: Option<&str>, issuers: &[String]) -> Result<Vec<UserCert>, String> {
    let usable = usable_contexts(issuers)?;
    let emails = people(usable.iter().map(|(c, _)| c.email.clone()));
    let chosen = choose(&emails, wanted)?.clone();
    // `into_iter` moves the items out of the list (the key handle can't be copied).
    Ok(usable
        .into_iter()
        .filter(|(c, _)| c.email == chosen)
        .map(|(c, (ctx, key))| {
            let leaf = ctx.as_der().to_vec();
            let fingerprint = fingerprint(&leaf);
            // The server only needs the leaf: it trusts the intermediate itself.
            let chain = vec![CertificateDer::from(leaf)];
            UserCert { email: c.email, fingerprint, credentials: CngCredentials { key, chain } }
        })
        .collect())
}

/// No certificate store needed: the certificates are files in tests-fixtures.
#[cfg(test)]
mod tests {
    use super::*;

    /// Owned strings from literals.
    ///
    /// Called by: the tests below.
    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    /// None, one and several certificates, with and without a name.
    #[test]
    fn choose_rules() {
        assert_eq!(choose(&s(&["a@x.test"]), None).unwrap(), "a@x.test");
        assert!(choose(&s(&[]), None).unwrap_err().contains("Import your .p12"));
        let many = s(&["a@x.test", "b@x.test"]);
        assert!(choose(&many, None).unwrap_err().contains("--user"));
        assert_eq!(choose(&many, Some("B@x.test")).unwrap(), "b@x.test");
        assert!(choose(&many, Some("c@x.test")).unwrap_err().contains("found: a@x.test, b@x.test"));
    }

    /// Pinned beats registered beats "the only one".
    #[test]
    fn resolve_choice_order() {
        let many = s(&["a@x.test", "b@x.test"]);
        assert_eq!(resolve_choice(Some("a@x.test"), Some("b@x.test"), &many).unwrap(), "a@x.test");
        assert_eq!(resolve_choice(None, Some("b@x.test"), &many).unwrap(), "b@x.test");
        assert!(resolve_choice(None, Some("c@x.test"), &many).unwrap_err().contains("registered user c@x.test"));
        assert!(resolve_choice(None, None, &many).unwrap_err().contains("several"));
        assert_eq!(resolve_choice(None, None, &s(&["a@x.test"])).unwrap(), "a@x.test");
    }

    // tests-fixtures/: a bundle holding the old PKI (intermediate and root) and the new one (Users
    // CA, Services CA and root), and certificates for one person from each issuer.
    /// The bundle's path.
    const BUNDLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests-fixtures/ca-bundle.pem");

    /// A PEM file's text as the binary certificate.
    ///
    /// Called by: a_bundle_with_old_and_new_roots().
    fn der(pem: &str) -> Vec<u8> {
        pem::parse(pem).unwrap().into_contents()
    }

    /// Both of one person's certificates count, whichever CA issued them.
    #[test]
    fn a_bundle_with_old_and_new_roots() {
        let issuers = trusted_issuer_cns(Some(std::path::Path::new(BUNDLE)));
        for cert in [include_str!("../tests-fixtures/alice-old.crt"), include_str!("../tests-fixtures/alice-new.crt")] {
            let c = candidate_from_der(&der(cert), &issuers).expect("a user certificate");
            assert_eq!(c.email, "alice@rudrm.test");
        }
        // A service certificate is never a person's, whatever name it carries.
        assert_eq!(candidate_from_der(&der(include_str!("../tests-fixtures/alice-services.crt")), &issuers), None);
    }

    /// Without a bundle nobody is trusted.
    #[test]
    fn only_the_bundle_says_who_issues() {
        assert!(trusted_issuer_cns(None).is_empty());
    }

    /// Newest first, and still one person.
    #[test]
    fn old_and_new_certificate_for_one_person() {
        let c = |email: &str, not_before| Candidate { email: email.into(), not_before, not_after: u64::MAX };
        let mut found = vec![(c("a@x.test", 100), "old"), (c("b@x.test", 200), "b"), (c("a@x.test", 300), "new")];
        newest_first(&mut found);
        assert_eq!(found.iter().map(|f| f.1).collect::<Vec<_>>(), ["new", "b", "old"]);
        // One person, however many certificates: no choice to make.
        assert_eq!(people(["a@x.test", "a@x.test"].map(String::from).into_iter()), ["a@x.test"]);
    }
}
