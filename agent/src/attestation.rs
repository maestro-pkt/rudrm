//! Proving the device signing key is in this machine's TPM
//! (site/history/tpm-attestation-design.md).
//!
//! Used by the device service: enroll_client.rs sends the evidence when the machine enrolls and
//! after each boot, and device_service.rs attaches a quote to every signature.

// TERMS
//   EK        endorsement key: made with the TPM; its maker issues a certificate for it, which
//             shows the chip is genuine. It can only decrypt.
//   AK        attestation key: a key we make that signs only statements the TPM itself wrote.
//   PCR       a register that holds a running hash of what the PC loaded while booting.
//   certify   the AK signs "this other key lives in the same TPM as me".
//   quote     the AK signs the current PCR values.
//   activate  the server encrypts a secret so that only the TPM holding both the EK and the AK
//             can open it, which ties the two keys together.
//   qualifying data   32 bytes of ours that the TPM includes in what it signs. We pass a hash of
//             the request, so a statement can't be reused for another request.
//   TPM2B_X / TPMT_X  names from the TPM 2.0 specification: a value with a 2-byte length in front
//             of it, and the same value without one. TPM numbers are big-endian.
//
// Raw TPM 2.0 commands over the TBS context of the Platform Crypto Provider, so
// the key handles CNG holds are the ones the commands name. Keys have no password.

use crate::signer::Quote;
use crate::tpm::{TpmAlg, TpmKey};
use base64::Engine;
use sha2::{Digest, Sha256};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Security::Cryptography::*;
use windows::Win32::Security::OBJECT_SECURITY_INFORMATION;
use windows::Win32::System::TpmBaseServices::{Tbsi_Get_TCG_Log_Ex, Tbsip_Submit_Command, TBS_COMMAND_LOCALITY_ZERO, TBS_COMMAND_PRIORITY_NORMAL};

/// Name of the TPM attestation key (AK) in the platform crypto provider.
pub const AK_KEY: &str = "RUDRM-Device-AK";
/// Command code of TPM2_Certify. Each TPM command is named by such a number.
const CC_CERTIFY: u32 = 0x148;
/// Command code of TPM2_Quote.
const CC_QUOTE: u32 = 0x158;
/// SHA-256 PCRs 0,2,4,7,11,12,13,14 (the server takes exactly these, device-auth.ts).
///
/// One bit per register, lowest first: 0x95 is registers 0, 2, 4 and 7; 0x78 is 11 to 14.
const BOOT_PCR_MASK: [u8; 3] = [0x95, 0x78, 0];
/// Command code of TPM2_ReadPublic.
const CC_READ_PUBLIC: u32 = 0x173;

/// Puts the 10-byte TPM command header in front of `body`: tag (2 bytes), total length (4),
/// command code (4). Tag 0x8001 means "no authorization in the body", 0x8002 means there is.
///
/// Called by: certify_command(), quote_command() and Attestor::public_of().
fn command(tag: u16, cc: u32, body: &[u8]) -> Vec<u8> {
    let mut c = tag.to_be_bytes().to_vec();
    c.extend((10 + body.len() as u32).to_be_bytes());
    c.extend(cc.to_be_bytes());
    c.extend(body);
    c
}

/// TPM2_Certify of `object` by `signer`: an empty password for each, the signer's own scheme.
///
/// Called by: Attestor::certify().
pub fn certify_command(object: u32, signer: u32, qualifying: &[u8; 32]) -> Vec<u8> {
    // Password authorization: handle 0x40000009 (TPM_RS_PW), an empty nonce, attributes (1 =
    // continue the session), an empty password.
    /// One empty password, in the TPM's wire form.
    const EMPTY_PASSWORD: [u8; 9] = [0x40, 0, 0, 9, 0, 0, 1, 0, 0];
    let mut body = [object.to_be_bytes(), signer.to_be_bytes()].concat();
    // The length of the authorization area: two passwords of 9 bytes, one per key.
    body.extend(18u32.to_be_bytes());
    body.extend(EMPTY_PASSWORD);
    body.extend(EMPTY_PASSWORD);
    // The length of the qualifying data, then the data.
    body.extend([0, 32]);
    body.extend(qualifying);
    // 0x0010 is TPM_ALG_NULL: "no scheme named here", so the key's own is used.
    body.extend([0, 0x10]);
    command(0x8002, CC_CERTIFY, &body)
}

/// `len` bytes of `b` from offset `at`, or an error when the reply is too short. Plain indexing
/// would panic instead.
///
/// Called by: the parsers below.
fn take(b: &[u8], at: usize, len: usize) -> Result<&[u8], String> {
    b.get(at..at + len).ok_or_else(|| "the TPM's reply is cut short".to_string())
}

/// A big-endian 16-bit number at offset `at`, widened to `usize` because every use is a length.
///
/// Called by: parse_public() and parse_certify().
fn u16_at(b: &[u8], at: usize) -> Result<usize, String> {
    take(b, at, 2).map(|v| usize::from(u16::from_be_bytes([v[0], v[1]])))
}

/// What follows the 10-byte header of a reply whose response code is zero.
///
/// Called by: parse_public() and parse_certify().
///
/// # Errors
/// `Err` if the reply has no whole header, or the TPM answered with an error code.
fn body(reply: &[u8]) -> Result<&[u8], String> {
    let rc = take(reply, 6, 4)?;
    let rc = u32::from_be_bytes([rc[0], rc[1], rc[2], rc[3]]);
    if rc != 0 {
        return Err(format!("the TPM refused the command (0x{rc:08X})"));
    }
    Ok(&reply[10..])
}

/// TPM2_ReadPublic: the TPMT_PUBLIC, without its size prefix.
///
/// Called by: Attestor::public_of().
///
/// # Errors
/// `Err` if the TPM refused the command or its reply is cut short.
pub fn parse_public(reply: &[u8]) -> Result<Vec<u8>, String> {
    let b = body(reply)?;
    take(b, 2, u16_at(b, 0)?).map(<[u8]>::to_vec)
}

/// TPM2_Quote by `signer` of the boot PCRs, with the key's own scheme.
///
/// Called by: Attestor::quote().
pub fn quote_command(signer: u32, qualifying: &[u8; 32]) -> Vec<u8> {
    let mut body = signer.to_be_bytes().to_vec();
    // The length of the authorization area: one password.
    body.extend(9u32.to_be_bytes());
    body.extend([0x40, 0, 0, 9, 0, 0, 1, 0, 0]); // empty password
    body.extend([0, 32]);
    body.extend(qualifying);
    body.extend([0, 0x10]); // the key's own scheme
    body.extend([0, 0, 0, 1, 0, 0x0b, 3]); // one selection: SHA-256, 3 bytes
    body.extend(BOOT_PCR_MASK);
    command(0x8002, CC_QUOTE, &body)
}

/// The PCR digest a quote's TPMS_ATTEST ends with.
///
/// A TPMS_ATTEST is the TPM's statement. In a quote its last field is a length (0, 32) and one
/// SHA-256 hash over all the selected PCRs, so the last 34 bytes are enough.
///
/// Called by: to_report() in enroll_client.rs, to see whether the boot state changed.
///
/// # Errors
/// `Err` if the statement is too short or doesn't end in a 32-byte digest.
pub fn quoted_digest(attest: &[u8]) -> Result<[u8; 32], String> {
    let tail = attest.len().checked_sub(34).map(|at| &attest[at..]).ok_or("the quote is cut short")?;
    // A slice pattern: matches a tail starting 0, 32 and binds the rest to `digest`.
    match tail {
        [0, 32, digest @ ..] => digest.try_into().map_err(|_| "the quote is cut short".to_string()),
        _ => Err("the quote does not end in a SHA-256 digest".into()),
    }
}

/// TPM2_Certify: the TPMS_ATTEST and the TPMT_SIGNATURE (RSASSA) over it.
///
/// Called by: Attestor::certify() and Attestor::quote().
///
/// # Errors
/// `Err` if the TPM refused the command or its reply is cut short.
pub fn parse_certify(reply: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let b = body(reply)?;
    // parameterSize (4), then TPM2B_ATTEST, then sigAlg, hash and a sized signature.
    let attest = take(b, 6, u16_at(b, 4)?)?;
    let start = 6 + attest.len();
    // The 6 bytes are the two algorithm ids and the signature's length, which sits at start + 4.
    let signature = take(b, start, 6 + u16_at(b, start + 4)?)?;
    Ok((attest.to_vec(), signature.to_vec()))
}

/// Reads a named property of a CNG object (CNG is Windows' crypto API; a handle is its reference
/// to an open key or provider). Called twice: first for the size, then for the value.
///
/// Called by: the `Attestor` methods submit(), handle(), ek_cert(), ek_intermediates() and
/// activate().
fn property(handle: NCRYPT_HANDLE, name: PCWSTR) -> Result<Vec<u8>, String> {
    let failed = |e: windows::core::Error| format!("reading a TPM property: {}", crate::tpm::tpm_error_message(e.code().0));
    let mut len = 0u32;
    // SAFETY: with no buffer this only writes the size into `len`.
    unsafe { NCryptGetProperty(handle, name, None, &mut len, OBJECT_SECURITY_INFORMATION(0)) }.map_err(failed)?;
    let mut out = vec![0u8; len as usize];
    // SAFETY: `out` is a live buffer whose length is passed with it, and `len` is a local.
    unsafe { NCryptGetProperty(handle, name, Some(&mut out), &mut len, OBJECT_SECURITY_INFORMATION(0)) }.map_err(failed)?;
    out.truncate(len as usize);
    Ok(out)
}

/// The certificates in a TPM property: the value is one certificate, or (pointer-sized)
/// a certificate store holding them, which this closes.
///
/// Called by: Attestor::ek_cert() and Attestor::ek_intermediates().
fn certificates(value: Vec<u8>) -> Result<Vec<Vec<u8>>, String> {
    if value.len() != std::mem::size_of::<usize>() {
        return Ok(vec![value]);
    }
    // The 8 bytes are a pointer (a store handle) that Windows wrote; turn them back into one.
    let store = HCERTSTORE(usize::from_le_bytes(value.try_into().map_err(|_| "bad certificate store")?) as *mut _);
    let mut found = Vec::new();
    // SAFETY: `store` is the handle Windows just gave us and is closed once, at the end. Each
    // `cert` is checked for null, and its bytes are copied before the next call frees it.
    unsafe {
        // Each call frees the certificate passed to it; the last one returns null.
        let mut cert = CertEnumCertificatesInStore(store, None);
        while !cert.is_null() {
            found.push(std::slice::from_raw_parts((*cert).pbCertEncoded, (*cert).cbCertEncoded as usize).to_vec());
            cert = CertEnumCertificatesInStore(store, Some(cert));
        }
        let _ = CertCloseStore(Some(store), 0);
    }
    Ok(found)
}

/// The attestation key and the key it vouches for, both open under one provider:
/// a TPM handle only means something inside the context that loaded it.
pub struct Attestor {
    /// The open TPM provider, whose TPM context the two keys are loaded in.
    provider: NCRYPT_PROV_HANDLE,
    /// The attestation key.
    ak: NCRYPT_KEY_HANDLE,
    /// The device's signing key, which the attestation key vouches for.
    key: NCRYPT_KEY_HANDLE,
}

// CNG handles may be used from any thread.
// SAFETY: CNG lets any thread use a handle, and nothing here changes the handles after open().
// `Send` = may move to another thread, `Sync` = may be shared between threads.
unsafe impl Send for Attestor {}
// SAFETY: as above.
unsafe impl Sync for Attestor {}

/// Closes the three handles.
impl Drop for Attestor {
    /// Called by: Rust, when an `Attestor` goes out of scope, also when open() fails halfway.
    fn drop(&mut self) {
        for handle in [NCRYPT_HANDLE::from(self.ak), NCRYPT_HANDLE::from(self.key), NCRYPT_HANDLE::from(self.provider)] {
            // 0 = never opened.
            if handle.0 != 0 {
                // SAFETY: the handle is open, is owned by this object and is freed only here.
                let _ = unsafe { NCryptFreeObject(handle) };
            }
        }
    }
}

impl Attestor {
    /// Makes the attestation key `ak_name` if there is none, and opens it with `key_name`.
    ///
    /// `machine`: use the machine's keys (the service) rather than the user's (the tests).
    ///
    /// Called by: EnrolledSigner::load() (device_service.rs) and attestation()
    /// (enroll_client.rs).
    ///
    /// # Errors
    /// `Err` if the TPM can't make an attestation key, or `key_name` doesn't exist.
    pub fn open(ak_name: &str, key_name: &str, machine: bool) -> Result<Self, String> {
        TpmKey::open_or_create(ak_name, TpmAlg::Attestation, machine)?;
        let failed = |e: windows::core::Error| format!("opening the TPM: {}", crate::tpm::tpm_error_message(e.code().0));
        let mut this = Self { provider: Default::default(), ak: Default::default(), key: Default::default() };
        // SAFETY: the call writes a handle into our own field.
        unsafe { NCryptOpenStorageProvider(&mut this.provider, MS_PLATFORM_CRYPTO_PROVIDER, 0) }.map_err(failed)?;
        // Silent: fail rather than show a Windows dialog.
        let mut flags = NCRYPT_SILENT_FLAG;
        if machine {
            flags |= NCRYPT_MACHINE_KEY_FLAG;
        }
        for (slot, name) in [(&mut this.ak, ak_name), (&mut this.key, key_name)] {
            let name = HSTRING::from(name);
            // SAFETY: `name` is a NUL-terminated wide string that outlives the call; `slot`
            // points to our own field.
            unsafe { NCryptOpenKey(this.provider, slot, PCWSTR(name.as_ptr()), CERT_KEY_SPEC(0), flags) }.map_err(failed)?;
        }
        Ok(this)
    }

    /// Sends one raw command to the TPM and returns its raw reply.
    ///
    /// Called by: public_of(), certify() and quote().
    fn submit(&self, command: &[u8]) -> Result<Vec<u8>, String> {
        let context = property(self.provider.into(), NCRYPT_PCP_PLATFORMHANDLE_PROPERTY)?;
        // The property's value is the provider's TBS context, as pointer-sized bytes.
        let context = usize::from_le_bytes(context.try_into().map_err(|_| "no TPM context")?) as *const core::ffi::c_void;
        let mut out = vec![0u8; 4096];
        let mut len = out.len() as u32;
        // SAFETY: `context` belongs to the open provider; the command and the reply buffer are
        // live slices, and `len` holds the buffer's size.
        let rc = unsafe {
            Tbsip_Submit_Command(context, TBS_COMMAND_LOCALITY_ZERO, TBS_COMMAND_PRIORITY_NORMAL, command, out.as_mut_ptr(), &mut len)
        };
        if rc != 0 {
            return Err(format!("TPM Base Services refused the command (0x{rc:08X})"));
        }
        out.truncate(len as usize);
        Ok(out)
    }

    /// The number the TPM itself knows `key` by, as used inside raw commands. CNG gives it as 4
    /// little-endian bytes.
    ///
    /// Called by: public_of(), certify() and quote().
    fn handle(&self, key: NCRYPT_KEY_HANDLE) -> Result<u32, String> {
        let handle = property(key.into(), NCRYPT_PCP_PLATFORMHANDLE_PROPERTY)?;
        handle.get(..4).and_then(|h| h.try_into().ok()).map(u32::from_le_bytes).ok_or_else(|| "no TPM handle".to_string())
    }

    /// Asks the TPM for a key's public half.
    ///
    /// Called by: ak_public() and certify().
    fn public_of(&self, key: NCRYPT_KEY_HANDLE) -> Result<Vec<u8>, String> {
        let command = command(0x8001, CC_READ_PUBLIC, &self.handle(key)?.to_be_bytes());
        parse_public(&self.submit(&command)?)
    }

    /// The AK's public area, as `parse_public` returns it: a TPMT_PUBLIC, without its size
    /// prefix.
    ///
    /// Called by: attestation() in enroll_client.rs.
    ///
    /// # Errors
    /// `Err` if the TPM handle or the ReadPublic reply cannot be obtained or parsed.
    pub fn ak_public(&self) -> Result<Vec<u8>, String> {
        self.public_of(self.ak)
    }

    /// The TPM maker's certificate for this TPM's RSA endorsement key (DER).
    ///
    /// Called by: attestation() in enroll_client.rs.
    ///
    /// # Errors
    /// `Err` if neither property holds a certificate. Some TPMs come without one.
    pub fn ek_cert(&self) -> Result<Vec<u8>, String> {
        let value = [NCRYPT_PCP_RSA_EKNVCERT_PROPERTY, NCRYPT_PCP_EKCERT_PROPERTY]
            .into_iter()
            // The first property that can be read wins.
            .find_map(|name| property(self.provider.into(), name).ok())
            .ok_or("this TPM has no endorsement certificate")?;
        certificates(value)?.into_iter().next().ok_or_else(|| "this TPM has no endorsement certificate".to_string())
    }

    /// Certificates the TPM keeps between its own and its maker's root (DER), if any.
    /// Newer Intel chips have some that are made per chip, so no published list has them.
    ///
    /// Called by: attestation() in enroll_client.rs, which sends them after the EK certificate.
    pub fn ek_intermediates(&self) -> Vec<Vec<u8>> {
        property(self.provider.into(), NCRYPT_PCP_INTERMEDIATE_CA_EKCERT_PROPERTY).and_then(certificates).unwrap_or_default()
    }

    /// TPM2_ActivateCredential: returns the secret only if this TPM holds both the
    /// endorsement key and the attestation key. Needs elevation (the service has it).
    ///
    /// Called by: answer().
    ///
    /// # Errors
    /// `Err` if the challenge was made for another TPM or key, or the caller isn't elevated.
    pub fn activate(&self, credential: &[u8], encrypted_secret: &[u8]) -> Result<Vec<u8>, String> {
        let failed = |e: windows::core::Error| format!("activating the challenge: {}", crate::tpm::tpm_error_message(e.code().0));
        let blob = [credential, encrypted_secret].concat();
        // SAFETY: the blob is a live slice. (The property's name says TPM 1.2; the provider uses
        // it for 2.0 too. Writing it hands in the challenge, reading it returns the opened
        // secret.)
        unsafe { NCryptSetProperty(self.ak.into(), NCRYPT_PCP_TPM12_IDACTIVATION_PROPERTY, &blob, NCRYPT_FLAGS(0)) }.map_err(failed)?;
        property(self.ak.into(), NCRYPT_PCP_TPM12_IDACTIVATION_PROPERTY)
    }

    /// The device key's public area, and the attestation key's signed statement
    /// that it certifies it, bound to `signed` (the enrollment request's signing input).
    ///
    /// Called by: answer().
    ///
    /// # Errors
    /// `Err` if the TPM refuses or its reply can't be parsed.
    pub fn certify(&self, signed: &[u8]) -> Result<Certified, String> {
        let qualifying: [u8; 32] = Sha256::digest(signed).into();
        let command = certify_command(self.handle(self.key)?, self.handle(self.ak)?, &qualifying);
        let (attest, signature) = parse_certify(&self.submit(&command)?)?;
        Ok(Certified { key_public: self.public_of(self.key)?, attest, signature })
    }

    /// The boot PCRs, signed over `signed` (a device proof's signing input).
    ///
    /// Called by: EnrolledSigner::sign() in device_service.rs.
    ///
    /// # Errors
    /// `Err` if the TPM refuses or its reply can't be parsed.
    pub fn quote(&self, signed: &[u8]) -> Result<Quote, String> {
        let qualifying: [u8; 32] = Sha256::digest(signed).into();
        // TPM2_Quote's reply is laid out like TPM2_Certify's.
        let (attest, signature) = parse_certify(&self.submit(&quote_command(self.handle(self.ak)?, &qualifying))?)?;
        let engine = base64::engine::general_purpose::STANDARD;
        Ok(Quote { attest: engine.encode(attest), signature: engine.encode(signature) })
    }

    /// The `attestation` object of POST /api/enroll (server/utils/attestation.ts).
    ///
    /// Called by: attestation() in enroll_client.rs.
    ///
    /// # Errors
    /// `Err` if the challenge is not base64, or the TPM refuses either step.
    pub fn answer(&self, challenge: &Challenge, signed: &[u8]) -> Result<serde_json::Value, String> {
        let engine = base64::engine::general_purpose::STANDARD;
        let decode = |s: &str| engine.decode(s).map_err(|_| "the challenge is not base64".to_string());
        let secret = self.activate(&decode(&challenge.credential)?, &decode(&challenge.encrypted_secret)?)?;
        let certified = self.certify(signed)?;
        Ok(serde_json::json!({
            "challengeId": challenge.challenge_id,
            "secret": engine.encode(secret),
            "keyPublic": engine.encode(certified.key_public),
            "certifyInfo": engine.encode(certified.attest),
            "signature": engine.encode(certified.signature),
        }))
    }
}

/// What `certify` returns: the certified key's public half, the TPM's signed statement about it
/// (TPMS_ATTEST), and the AK's signature over that.
pub struct Certified {
    /// The certified key's public area (TPMT_PUBLIC, without its size prefix).
    pub key_public: Vec<u8>,
    /// The TPM's TPMS_ATTEST statement about that key.
    pub attest: Vec<u8>,
    /// The AK's signature over `attest`.
    pub signature: Vec<u8>,
}

/// The TCG log of this boot, which replays to the quoted PCRs.
///
/// The firmware and Windows append an entry to this log for everything they measure into a PCR.
/// Replaying it must give the quoted values, so a changed log is noticed.
///
/// Called by: report_boot() in enroll_client.rs.
///
/// # Errors
/// `Err` if Windows has no log to give.
pub fn boot_log() -> Result<Vec<u8>, String> {
    let mut len = 0u32;
    // SAFETY: `out` is either None or a buffer of at least `len` bytes, and `len` is a local.
    let read = |out: Option<*mut u8>, len: &mut u32| match unsafe { Tbsi_Get_TCG_Log_Ex(0, out, len) } {
        0 => Ok(()),
        rc => Err(format!("reading the boot log (0x{rc:08X})")),
    };
    // Asking for the size may itself report "too small"; only the second call counts.
    let _ = read(None, &mut len);
    let mut log = vec![0u8; len as usize];
    read(Some(log.as_mut_ptr()), &mut len)?;
    log.truncate(len as usize);
    Ok(log)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
/// A server challenge to answer: the session id, the credential blob to activate,
/// and the encrypted secret that only this TPM's EK can unwrap.
///
/// attestation() in enroll_client.rs parses the reply of `POST /api/enroll/challenge`
/// into this.
pub struct Challenge {
    /// Server-issued challenge id; echoed back in the answer.
    pub challenge_id: String,
    /// ActivateCredential credential blob (base64), from the server.
    pub credential: String,
    /// Secret encrypted to this TPM's EK (base64); only this TPM can open it.
    pub encrypted_secret: String,
}

/// `cargo test` runs the byte-layout tests anywhere on Windows. The ignored ones need a real TPM.
#[cfg(test)]
mod tests {
    use super::*;

    /// A TPM reply: the 10-byte header with response code `rc`, then `body`.
    ///
    /// Called by: the tests below.
    fn response(rc: u32, body: &[u8]) -> Vec<u8> {
        let mut r = vec![0x80, 0x01];
        r.extend((10 + body.len() as u32).to_be_bytes());
        r.extend(rc.to_be_bytes());
        r.extend(body);
        r
    }

    /// Checks the whole command byte by byte against the TPM 2.0 layout.
    #[test]
    fn certify_command_has_two_empty_passwords_and_the_keys_own_scheme() {
        let cmd = certify_command(0x8000_0001, 0x8000_0002, &[0xab; 32]);
        assert_eq!(&cmd[..10], &[0x80, 0x02, 0, 0, 0, 76, 0, 0, 0x01, 0x48]);
        assert_eq!(&cmd[10..18], &[0x80, 0, 0, 1, 0x80, 0, 0, 2]);
        assert_eq!(&cmd[18..22], &[0, 0, 0, 18]);
        assert_eq!(&cmd[22..40], &[0x40, 0, 0, 9, 0, 0, 1, 0, 0, 0x40, 0, 0, 9, 0, 0, 1, 0, 0]);
        assert_eq!(&cmd[40..42], &[0, 32]);
        assert_eq!(&cmd[42..74], &[0xab; 32]);
        assert_eq!(&cmd[74..], &[0, 0x10]);
    }

    /// Trailing bytes after the sized value are ignored.
    #[test]
    fn public_area_is_read_without_its_size_prefix() {
        assert_eq!(parse_public(&response(0, &[0, 3, 1, 2, 3, 0, 0])).unwrap(), [1, 2, 3]);
    }

    /// Statement and signature come out whole, without the session bytes that follow.
    #[test]
    fn certify_reply_splits_into_statement_and_signature() {
        // parameterSize, TPM2B_ATTEST, TPMT_SIGNATURE (RSASSA, SHA-256, 2 bytes), sessions.
        let body = [0, 0, 0, 13, 0, 3, 7, 8, 9, 0, 0x14, 0, 0x0b, 0, 2, 5, 6, 0xee, 0xee];
        let (attest, signature) = parse_certify(&response(0, &body)).unwrap();
        assert_eq!(attest, [7, 8, 9]);
        assert_eq!(signature, [0, 0x14, 0, 0x0b, 0, 2, 5, 6]);
    }

    /// Neither an error code nor a short reply may panic.
    #[test]
    fn refused_and_cut_off_replies_are_errors() {
        assert!(parse_public(&response(0x9a2, &[])).unwrap_err().contains("0x000009A2"));
        assert!(parse_public(&response(0, &[0, 9, 1])).is_err());
        assert!(parse_certify(&response(0, &[0, 0, 0, 1, 0, 40])).is_err());
        assert!(parse_public(&[0x80]).is_err());
    }

    /// Needs a physical TPM, an elevated prompt and Node: the server's own
    /// makeCredential (server/server/utils/tpm.ts), opened by this TPM.
    #[test]
    #[ignore = "needs a TPM and elevation"]
    fn opens_the_servers_challenge_on_real_hardware() {
        use crate::tpm::{TpmAlg, TpmKey};
        let (ak, key) = ("RUDRM-Test-Activate-AK", "RUDRM-Test-Activate");
        let made = TpmKey::open_or_create(key, TpmAlg::EcdsaP256, false).unwrap();
        let attestor = Attestor::open(ak, key, false).unwrap();
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        let unhex = |s: &str| (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect::<Vec<u8>>();
        let script = "const [ek, ak, module] = process.argv.slice(1);\
            const { makeCredential, parseAk } = await import(module);\
            const { X509Certificate } = await import('node:crypto');\
            const c = makeCredential(new X509Certificate(Buffer.from(ek, 'hex')).publicKey, parseAk(Buffer.from(ak, 'hex')).name, Buffer.alloc(32, 7));\
            console.log(c.credential.toString('hex') + ' ' + c.encryptedSecret.toString('hex'));";
        let module = format!("file:///{}/../server/server/utils/tpm.ts", env!("CARGO_MANIFEST_DIR").replace('\\', "/"));
        let out = std::process::Command::new("node")
            .args(["--input-type=module", "-e", script, "--", &hex(&attestor.ek_cert().unwrap()), &hex(&attestor.ak_public().unwrap()), &module])
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let text = String::from_utf8(out.stdout).unwrap();
        let (credential, secret) = text.trim().split_once(' ').unwrap();
        let opened = attestor.activate(&unhex(credential), &unhex(secret));
        drop(attestor);
        TpmKey::open_or_create(ak, TpmAlg::Attestation, false).unwrap().delete().unwrap();
        made.delete().unwrap();
        assert_eq!(opened.expect("run this from an elevated prompt"), vec![7u8; 32]);
    }

    /// Needs a physical TPM. Writes what the server would check to
    /// RUDRM_ATTEST_OUT (it identifies the machine: keep it out of git).
    #[test]
    #[ignore = "needs a TPM"]
    fn certifies_a_key_on_real_hardware() {
        use crate::tpm::{TpmAlg, TpmKey};
        let (ak, key) = ("RUDRM-Test-AK", "RUDRM-Test-Certified");
        let made = TpmKey::open_or_create(key, TpmAlg::EcdsaP256, false).unwrap();
        let attestor = Attestor::open(ak, key, false).unwrap();
        let certified = attestor.certify(b"signed request").unwrap();
        let ak_public = attestor.ak_public().unwrap();
        let ek = attestor.ek_cert();
        let quote = attestor.quote(b"signed request").unwrap();
        let log = boot_log().unwrap();
        if let Ok(out) = std::env::var("RUDRM_ATTEST_OUT") {
            let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
            let text = format!(
                "akPublic={}\nkeyPublic={}\ncertifyInfo={}\nsignature={}\nspki={}\nekCert={}\n",
                hex(&ak_public), hex(&certified.key_public), hex(&certified.attest), hex(&certified.signature),
                hex(&made.public_spki_der().unwrap()), ek.as_ref().map(|c| hex(c)).unwrap_or_default(),
            );
            let text = format!("{text}quoteAttest={}\nquoteSignature={}\ntcgLog={}\n", quote.attest, quote.signature, hex(&log));
            std::fs::write(out, text).unwrap();
        }
        drop(attestor);
        TpmKey::open_or_create(ak, TpmAlg::Attestation, false).unwrap().delete().unwrap();
        made.delete().unwrap();
        assert_eq!(&certified.attest[..6], &[0xff, b'T', b'C', b'G', 0x80, 0x17]);
        assert!(ek.is_ok(), "{ek:?}");
    }

    /// Checks the layout, including the bit mask of the PCRs the server demands.
    #[test]
    fn quote_command_selects_the_boot_pcrs() {
        let c = quote_command(0x80000002, &[9; 32]);
        assert_eq!(&c[..2], &[0x80, 0x02]);
        assert_eq!(u32::from_be_bytes(c[2..6].try_into().unwrap()) as usize, c.len());
        assert_eq!(&c[6..10], &[0, 0, 1, 0x58]);
        assert_eq!(&c[10..14], &[0x80, 0, 0, 2]);
        assert_eq!(&c[27..29], &[0, 32]);
        // No scheme override; one SHA-256 bank; PCRs 0,2,4,7,11,12,13,14.
        assert_eq!(&c[61..], &[0, 0x10, 0, 0, 0, 1, 0, 0x0b, 3, 0x95, 0x78, 0]);
    }

    /// The digest is found at the end, and a short statement is an error.
    #[test]
    fn the_quoted_digest_is_the_end_of_the_statement() {
        let attest = [&[0xff, b'T', b'C', b'G', 0x80, 0x18][..], &[0; 40], &[0, 32], &[7; 32]].concat();
        assert_eq!(quoted_digest(&attest).unwrap(), [7; 32]);
        assert!(quoted_digest(&[1, 2, 3]).is_err());
    }
}
