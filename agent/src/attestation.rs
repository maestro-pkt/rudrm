//! Proving the device signing key is in this machine's TPM
//! (site/history/tpm-attestation-design.md).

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
const CC_CERTIFY: u32 = 0x148;
const CC_QUOTE: u32 = 0x158;
/// SHA-256 PCRs 0,2,4,7,11,12,13,14 (the server takes exactly these, device-auth.ts).
const BOOT_PCR_MASK: [u8; 3] = [0x95, 0x78, 0];
const CC_READ_PUBLIC: u32 = 0x173;

fn command(tag: u16, cc: u32, body: &[u8]) -> Vec<u8> {
    let mut c = tag.to_be_bytes().to_vec();
    c.extend((10 + body.len() as u32).to_be_bytes());
    c.extend(cc.to_be_bytes());
    c.extend(body);
    c
}

/// TPM2_Certify of `object` by `signer`: an empty password for each, the signer's own scheme.
pub fn certify_command(object: u32, signer: u32, qualifying: &[u8; 32]) -> Vec<u8> {
    const EMPTY_PASSWORD: [u8; 9] = [0x40, 0, 0, 9, 0, 0, 1, 0, 0];
    let mut body = [object.to_be_bytes(), signer.to_be_bytes()].concat();
    body.extend(18u32.to_be_bytes());
    body.extend(EMPTY_PASSWORD);
    body.extend(EMPTY_PASSWORD);
    body.extend([0, 32]);
    body.extend(qualifying);
    body.extend([0, 0x10]);
    command(0x8002, CC_CERTIFY, &body)
}

fn take(b: &[u8], at: usize, len: usize) -> Result<&[u8], String> {
    b.get(at..at + len).ok_or_else(|| "the TPM's reply is cut short".to_string())
}

fn u16_at(b: &[u8], at: usize) -> Result<usize, String> {
    take(b, at, 2).map(|v| usize::from(u16::from_be_bytes([v[0], v[1]])))
}

/// What follows the 10-byte header of a reply whose response code is zero.
fn body(reply: &[u8]) -> Result<&[u8], String> {
    let rc = take(reply, 6, 4)?;
    let rc = u32::from_be_bytes([rc[0], rc[1], rc[2], rc[3]]);
    if rc != 0 {
        return Err(format!("the TPM refused the command (0x{rc:08X})"));
    }
    Ok(&reply[10..])
}

/// TPM2_ReadPublic: the TPMT_PUBLIC, without its size prefix.
pub fn parse_public(reply: &[u8]) -> Result<Vec<u8>, String> {
    let b = body(reply)?;
    take(b, 2, u16_at(b, 0)?).map(<[u8]>::to_vec)
}

/// TPM2_Quote by `signer` of the boot PCRs, with the key's own scheme.
pub fn quote_command(signer: u32, qualifying: &[u8; 32]) -> Vec<u8> {
    let mut body = signer.to_be_bytes().to_vec();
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
pub fn quoted_digest(attest: &[u8]) -> Result<[u8; 32], String> {
    let tail = attest.len().checked_sub(34).map(|at| &attest[at..]).ok_or("the quote is cut short")?;
    match tail {
        [0, 32, digest @ ..] => digest.try_into().map_err(|_| "the quote is cut short".to_string()),
        _ => Err("the quote does not end in a SHA-256 digest".into()),
    }
}

/// TPM2_Certify: the TPMS_ATTEST and the TPMT_SIGNATURE (RSASSA) over it.
pub fn parse_certify(reply: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let b = body(reply)?;
    // parameterSize (4), then TPM2B_ATTEST, then sigAlg, hash and a sized signature.
    let attest = take(b, 6, u16_at(b, 4)?)?;
    let start = 6 + attest.len();
    let signature = take(b, start, 6 + u16_at(b, start + 4)?)?;
    Ok((attest.to_vec(), signature.to_vec()))
}

fn property(handle: NCRYPT_HANDLE, name: PCWSTR) -> Result<Vec<u8>, String> {
    let failed = |e: windows::core::Error| format!("reading a TPM property: {}", crate::tpm::tpm_error_message(e.code().0));
    let mut len = 0u32;
    unsafe { NCryptGetProperty(handle, name, None, &mut len, OBJECT_SECURITY_INFORMATION(0)) }.map_err(failed)?;
    let mut out = vec![0u8; len as usize];
    unsafe { NCryptGetProperty(handle, name, Some(&mut out), &mut len, OBJECT_SECURITY_INFORMATION(0)) }.map_err(failed)?;
    out.truncate(len as usize);
    Ok(out)
}

/// The certificates in a TPM property: the value is one certificate, or (pointer-sized)
/// a certificate store holding them, which this closes.
fn certificates(value: Vec<u8>) -> Result<Vec<Vec<u8>>, String> {
    if value.len() != std::mem::size_of::<usize>() {
        return Ok(vec![value]);
    }
    let store = HCERTSTORE(usize::from_le_bytes(value.try_into().map_err(|_| "bad certificate store")?) as *mut _);
    let mut found = Vec::new();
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
    provider: NCRYPT_PROV_HANDLE,
    ak: NCRYPT_KEY_HANDLE,
    key: NCRYPT_KEY_HANDLE,
}

// CNG handles may be used from any thread.
unsafe impl Send for Attestor {}
unsafe impl Sync for Attestor {}

impl Drop for Attestor {
    fn drop(&mut self) {
        for handle in [NCRYPT_HANDLE::from(self.ak), NCRYPT_HANDLE::from(self.key), NCRYPT_HANDLE::from(self.provider)] {
            if handle.0 != 0 {
                let _ = unsafe { NCryptFreeObject(handle) };
            }
        }
    }
}

impl Attestor {
    /// Makes the attestation key `ak_name` if there is none, and opens it with `key_name`.
    pub fn open(ak_name: &str, key_name: &str, machine: bool) -> Result<Self, String> {
        TpmKey::open_or_create(ak_name, TpmAlg::Attestation, machine)?;
        let failed = |e: windows::core::Error| format!("opening the TPM: {}", crate::tpm::tpm_error_message(e.code().0));
        let mut this = Self { provider: Default::default(), ak: Default::default(), key: Default::default() };
        unsafe { NCryptOpenStorageProvider(&mut this.provider, MS_PLATFORM_CRYPTO_PROVIDER, 0) }.map_err(failed)?;
        let mut flags = NCRYPT_SILENT_FLAG;
        if machine {
            flags |= NCRYPT_MACHINE_KEY_FLAG;
        }
        for (slot, name) in [(&mut this.ak, ak_name), (&mut this.key, key_name)] {
            let name = HSTRING::from(name);
            unsafe { NCryptOpenKey(this.provider, slot, PCWSTR(name.as_ptr()), CERT_KEY_SPEC(0), flags) }.map_err(failed)?;
        }
        Ok(this)
    }

    fn submit(&self, command: &[u8]) -> Result<Vec<u8>, String> {
        let context = property(self.provider.into(), NCRYPT_PCP_PLATFORMHANDLE_PROPERTY)?;
        let context = usize::from_le_bytes(context.try_into().map_err(|_| "no TPM context")?) as *const core::ffi::c_void;
        let mut out = vec![0u8; 4096];
        let mut len = out.len() as u32;
        let rc = unsafe {
            Tbsip_Submit_Command(context, TBS_COMMAND_LOCALITY_ZERO, TBS_COMMAND_PRIORITY_NORMAL, command, out.as_mut_ptr(), &mut len)
        };
        if rc != 0 {
            return Err(format!("TPM Base Services refused the command (0x{rc:08X})"));
        }
        out.truncate(len as usize);
        Ok(out)
    }

    fn handle(&self, key: NCRYPT_KEY_HANDLE) -> Result<u32, String> {
        let handle = property(key.into(), NCRYPT_PCP_PLATFORMHANDLE_PROPERTY)?;
        handle.get(..4).and_then(|h| h.try_into().ok()).map(u32::from_le_bytes).ok_or_else(|| "no TPM handle".to_string())
    }

    fn public_of(&self, key: NCRYPT_KEY_HANDLE) -> Result<Vec<u8>, String> {
        let command = command(0x8001, CC_READ_PUBLIC, &self.handle(key)?.to_be_bytes());
        parse_public(&self.submit(&command)?)
    }

/// The AK's public key in TPM2B_PUBLIC form (the `parse_public` encoding).
///
/// # Errors
/// `Err` if the TPM handle or the ReadPublic reply cannot be obtained or parsed.
    pub fn ak_public(&self) -> Result<Vec<u8>, String> {
        self.public_of(self.ak)
    }

    /// The TPM maker's certificate for this TPM's RSA endorsement key (DER).
    pub fn ek_cert(&self) -> Result<Vec<u8>, String> {
        let value = [NCRYPT_PCP_RSA_EKNVCERT_PROPERTY, NCRYPT_PCP_EKCERT_PROPERTY]
            .into_iter()
            .find_map(|name| property(self.provider.into(), name).ok())
            .ok_or("this TPM has no endorsement certificate")?;
        certificates(value)?.into_iter().next().ok_or_else(|| "this TPM has no endorsement certificate".to_string())
    }

    /// Certificates the TPM keeps between its own and its maker's root (DER), if any.
    /// Newer Intel chips have some that are made per chip, so no published list has them.
    pub fn ek_intermediates(&self) -> Vec<Vec<u8>> {
        property(self.provider.into(), NCRYPT_PCP_INTERMEDIATE_CA_EKCERT_PROPERTY).and_then(certificates).unwrap_or_default()
    }

    /// TPM2_ActivateCredential: returns the secret only if this TPM holds both the
    /// endorsement key and the attestation key. Needs elevation (the service has it).
    pub fn activate(&self, credential: &[u8], encrypted_secret: &[u8]) -> Result<Vec<u8>, String> {
        let failed = |e: windows::core::Error| format!("activating the challenge: {}", crate::tpm::tpm_error_message(e.code().0));
        let blob = [credential, encrypted_secret].concat();
        unsafe { NCryptSetProperty(self.ak.into(), NCRYPT_PCP_TPM12_IDACTIVATION_PROPERTY, &blob, NCRYPT_FLAGS(0)) }.map_err(failed)?;
        property(self.ak.into(), NCRYPT_PCP_TPM12_IDACTIVATION_PROPERTY)
    }

    /// The device key's public area, and the attestation key's signed statement
    /// that it certifies it, bound to `signed` (the enrollment request's signing input).
    pub fn certify(&self, signed: &[u8]) -> Result<Certified, String> {
        let qualifying: [u8; 32] = Sha256::digest(signed).into();
        let command = certify_command(self.handle(self.key)?, self.handle(self.ak)?, &qualifying);
        let (attest, signature) = parse_certify(&self.submit(&command)?)?;
        Ok(Certified { key_public: self.public_of(self.key)?, attest, signature })
    }

    /// The boot PCRs, signed over `signed` (a device proof's signing input).
    pub fn quote(&self, signed: &[u8]) -> Result<Quote, String> {
        let qualifying: [u8; 32] = Sha256::digest(signed).into();
        // TPM2_Quote's reply is laid out like TPM2_Certify's.
        let (attest, signature) = parse_certify(&self.submit(&quote_command(self.handle(self.ak)?, &qualifying))?)?;
        let engine = base64::engine::general_purpose::STANDARD;
        Ok(Quote { attest: engine.encode(attest), signature: engine.encode(signature) })
    }

    /// The `attestation` object of POST /api/enroll (server/utils/attestation.ts).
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

/// What `certify` returns: the certified key's public half (TPM2B_PUBLIC), the
/// TPM's signed statement about it (TPMS_ATTEST), and the AK's signature over it.
pub struct Certified {
    /// The certified key's public half, TPM2B_PUBLIC form.
    pub key_public: Vec<u8>,
    /// The TPM's TPMS_ATTEST statement about that key.
    pub attest: Vec<u8>,
    /// The AK's signature over `attest`.
    pub signature: Vec<u8>,
}

/// The TCG log of this boot, which replays to the quoted PCRs.
pub fn boot_log() -> Result<Vec<u8>, String> {
    let mut len = 0u32;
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
pub struct Challenge {
    /// Server-issued challenge id; echoed back in the answer.
    pub challenge_id: String,
    /// ActivateCredential credential blob (base64), from the server.
    pub credential: String,
    /// Secret encrypted to this TPM's EK (base64); only this TPM can open it.
    pub encrypted_secret: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response(rc: u32, body: &[u8]) -> Vec<u8> {
        let mut r = vec![0x80, 0x01];
        r.extend((10 + body.len() as u32).to_be_bytes());
        r.extend(rc.to_be_bytes());
        r.extend(body);
        r
    }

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

    #[test]
    fn public_area_is_read_without_its_size_prefix() {
        assert_eq!(parse_public(&response(0, &[0, 3, 1, 2, 3, 0, 0])).unwrap(), [1, 2, 3]);
    }

    #[test]
    fn certify_reply_splits_into_statement_and_signature() {
        // parameterSize, TPM2B_ATTEST, TPMT_SIGNATURE (RSASSA, SHA-256, 2 bytes), sessions.
        let body = [0, 0, 0, 13, 0, 3, 7, 8, 9, 0, 0x14, 0, 0x0b, 0, 2, 5, 6, 0xee, 0xee];
        let (attest, signature) = parse_certify(&response(0, &body)).unwrap();
        assert_eq!(attest, [7, 8, 9]);
        assert_eq!(signature, [0, 0x14, 0, 0x0b, 0, 2, 5, 6]);
    }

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

    #[test]
    fn the_quoted_digest_is_the_end_of_the_statement() {
        let attest = [&[0xff, b'T', b'C', b'G', 0x80, 0x18][..], &[0; 40], &[0, 32], &[7; 32]].concat();
        assert_eq!(quoted_digest(&attest).unwrap(), [7; 32]);
        assert!(quoted_digest(&[1, 2, 3]).is_err());
    }
}
