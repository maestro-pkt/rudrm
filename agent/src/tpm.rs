//! Keys held in the machine's TPM, through CNG's Platform Crypto Provider.
//! The private halves can't be exported. The device key uses two: ECDSA P-256
//! to sign beside ML-DSA-65, and RSA-2048 to seal the ML-DSA seed (a TPM can't
//! hold an ML-DSA key itself).

// The TPM is a security chip that can use a private key without ever revealing
// it. CNG's "Platform Crypto Provider" is the Windows API to it; keys are found
// by name. (BCRYPT_*/NCRYPT_* names are CNG's, unrelated to the bcrypt password
// hash.)
use sha2::{Digest, Sha256};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::TBS_E_TPM_NOT_FOUND;
use windows::Win32::Security::Cryptography::*;
use windows::Win32::System::TpmBaseServices::{Tbsi_GetDeviceInfo, TPM_DEVICE_INFO, TPM_VERSION_12, TPM_VERSION_20};
use zeroize::Zeroizing;

/// SubjectPublicKeyInfo header for an uncompressed P-256 point; X and Y follow.
const P256_SPKI_PREFIX: [u8; 27] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03,
    0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
];

// A plain C-style enum: copyable and comparable.
#[derive(Clone, Copy, PartialEq)]
/// Which kind of TPM key a `TpmKey` holds.
pub enum TpmAlg {
    /// ECDSA P-256: signs beside ML-DSA-65 (the TPM half of device auth).
    EcdsaP256,
    /// RSA-2048: seals (OAEP) the ML-DSA seed at rest.
    Rsa2048,
    /// A restricted RSA-2048 signing key: signs only what the TPM itself states (attestation.rs).
    Attestation,
}

// Owns a CNG key handle; `Drop` frees it.
/// A non-exportable key inside the TPM, reached through CNG's platform
/// crypto provider. Owns the CNG handle; `Drop` frees it.
pub struct TpmKey {
    key: NCRYPT_KEY_HANDLE,
}

// CNG key handles may be used from any thread.
unsafe impl Send for TpmKey {}
unsafe impl Sync for TpmKey {}

impl Drop for TpmKey {
    fn drop(&mut self) {
        if !self.key.is_invalid() {
            unsafe {
                let _ = NCryptFreeObject(self.key.into());
            }
        }
    }
}

/// Plain words for the errors a person can do something about.
// Translate common error codes. `match` works on numbers like `switch`, and here
// produces a value.
/// Plain words for the TPM errors a person can act on (lockout, no TPM, not
/// ready), with the raw code appended for support.
pub fn tpm_error_message(hr: i32) -> String {
    let what = match hr as u32 {
        0x8028_0921 => "the TPM is in dictionary-attack lockout; wait, or reset it in Windows Security",
        0x8028_400F => "this machine has no TPM (or it's disabled in firmware)",
        0x8009_0030 => "the TPM is not ready (check tpm.msc)",
        _ => "the TPM operation failed",
    };
    format!("{what} (0x{:08X})", hr as u32)
}

// Returns a LAMBDA that formats an error, for use as `.map_err(failed("..."))`.
// `'_`: the lambda borrows `doing`.
fn failed(doing: &str) -> impl Fn(windows::core::Error) -> String + '_ {
    move |e| format!("{doing}: {}", tpm_error_message(e.code().0))
}

/// What Windows says about this machine's TPM.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TpmState {
    /// A TPM 2.0, turned on: the only kind that can hold the device key.
    V20,
    /// A TPM 1.x, which Windows reports as 1.2.
    V12,
    /// None, or turned off in the firmware.
    None,
}

/// Which TPM this machine has.
///
/// # Errors
/// `Err` when Windows can't say (its TPM service isn't up yet, for example).
/// That is not "none": a machine must not get a key outside its TPM because of it.
pub fn tpm_state() -> Result<TpmState, String> {
    let mut info = TPM_DEVICE_INFO::default();
    let rc = unsafe { Tbsi_GetDeviceInfo(std::mem::size_of::<TPM_DEVICE_INFO>() as u32, std::ptr::addr_of_mut!(info).cast()) };
    state_of(rc, info.tpmVersion)
}

fn state_of(rc: u32, version: u32) -> Result<TpmState, String> {
    match (rc, version) {
        (0, TPM_VERSION_20) => Ok(TpmState::V20),
        (0, TPM_VERSION_12) => Ok(TpmState::V12),
        (0, v) => Err(format!("this machine's TPM is of an unknown version ({v})")),
        (rc, _) if rc as i32 == TBS_E_TPM_NOT_FOUND.0 => Ok(TpmState::None),
        (rc, _) => Err(format!("asking about the TPM: {}", tpm_error_message(rc as i32))),
    }
}

/// A TPM 2.0 is there and enabled.
pub fn tpm_present() -> bool {
    tpm_state() == Ok(TpmState::V20)
}

impl TpmKey {
    // Open provider, open key, free provider.
    /// The key called `name`, which must exist.
    pub fn open(name: &str, machine: bool) -> Result<Self, String> {
        let name_w = HSTRING::from(name);
        let mut flags = NCRYPT_SILENT_FLAG;
        if machine {
            flags |= NCRYPT_MACHINE_KEY_FLAG;
        }
        let mut provider = NCRYPT_PROV_HANDLE::default();
        unsafe { NCryptOpenStorageProvider(&mut provider, MS_PLATFORM_CRYPTO_PROVIDER, 0) }.map_err(failed("opening the TPM"))?;
        let mut key = NCRYPT_KEY_HANDLE::default();
        let opened = unsafe { NCryptOpenKey(provider, &mut key, PCWSTR(name_w.as_ptr()), CERT_KEY_SPEC(0), flags) };
        unsafe {
            let _ = NCryptFreeObject(provider.into());
        }
        opened.map_err(failed("opening a TPM key"))?;
        Ok(Self { key })
    }

    /// The key called `name`, created if it isn't there. `machine` keys belong
    /// to the machine (SYSTEM and Administrators) and need elevation to make.
    pub fn open_or_create(name: &str, alg: TpmAlg, machine: bool) -> Result<Self, String> {
        let name_w = HSTRING::from(name);
        let mut flags = NCRYPT_SILENT_FLAG;
        if machine {
            flags |= NCRYPT_MACHINE_KEY_FLAG;
        }
        let mut provider = NCRYPT_PROV_HANDLE::default();
        unsafe { NCryptOpenStorageProvider(&mut provider, MS_PLATFORM_CRYPTO_PROVIDER, 0) }.map_err(failed("opening the TPM"))?;
        // A lambda that is called immediately (note the `()` at the end). It lets `?` and
        // `return` leave just the lambda, so the provider below is always freed.
        let result = (|| {
            let mut key = NCRYPT_KEY_HANDLE::default();
            match unsafe { NCryptOpenKey(provider, &mut key, PCWSTR(name_w.as_ptr()), CERT_KEY_SPEC(0), flags) } {
                Ok(()) => return Ok(Self { key }),
                // "No such key" is the one error that means "go on and create it".
                Err(e) if e.code() == windows::Win32::Foundation::NTE_BAD_KEYSET => {}
                Err(e) => return Err(failed("opening a TPM key")(e)),
            }
            let algorithm = match alg {
                TpmAlg::EcdsaP256 => NCRYPT_ECDSA_P256_ALGORITHM,
                TpmAlg::Rsa2048 | TpmAlg::Attestation => NCRYPT_RSA_ALGORITHM,
            };
            let create_flags = if machine { NCRYPT_MACHINE_KEY_FLAG } else { NCRYPT_FLAGS(0) };
            unsafe { NCryptCreatePersistedKey(provider, &mut key, algorithm, PCWSTR(name_w.as_ptr()), CERT_KEY_SPEC(0), create_flags) }
                .map_err(failed("creating a TPM key"))?;
            // Dropped (and so freed) if it can't be finished.
            let created = Self { key };
            // The RSA key is for decryption only (sealing), 2048 bits.
            if alg == TpmAlg::Rsa2048 {
                let set = |property: PCWSTR, value: u32| {
                    unsafe { NCryptSetProperty(created.key.into(), property, &value.to_le_bytes(), NCRYPT_SILENT_FLAG) }
                        .map_err(failed("setting up a TPM key"))
                };
                set(NCRYPT_LENGTH_PROPERTY, 2048)?;
                set(NCRYPT_KEY_USAGE_PROPERTY, NCRYPT_ALLOW_DECRYPT_FLAG)?;
            }
            if alg == TpmAlg::Attestation {
                // The provider signs SHA-1 unless told both of these (RSASSA, SHA-256).
                for (property, value) in [
                    (NCRYPT_LENGTH_PROPERTY, 2048),
                    (NCRYPT_PCP_KEY_USAGE_POLICY_PROPERTY, NCRYPT_PCP_IDENTITY_KEY),
                    (NCRYPT_PCP_RSA_SCHEME_PROPERTY, 0x14),
                    (NCRYPT_PCP_RSA_SCHEME_HASH_ALG_PROPERTY, 0x0b),
                ] {
                    unsafe { NCryptSetProperty(created.key.into(), property, &value.to_le_bytes(), NCRYPT_SILENT_FLAG) }
                        .map_err(failed("setting up a TPM key"))?;
                }
            }
            unsafe { NCryptFinalizeKey(created.key, NCRYPT_SILENT_FLAG) }.map_err(failed("creating a TPM key"))?;
            Ok(created)
        })();
        unsafe {
            let _ = NCryptFreeObject(provider.into());
        }
        result
    }

    /// The P-256 public key.
    pub fn public_spki_der(&self) -> Result<Vec<u8>, String> {
        // BCRYPT_ECCKEY_BLOB: magic, key length (32), X, Y.
        let mut blob = [0u8; 8 + 64];
        let mut len = 0u32;
        unsafe { NCryptExportKey(self.key, None, BCRYPT_ECCPUBLIC_BLOB, None, Some(&mut blob), &mut len, NCRYPT_SILENT_FLAG) }
            .map_err(failed("reading the TPM public key"))?;
        if len as usize != blob.len() || blob[4..8] != 32u32.to_le_bytes() {
            return Err("the TPM key is not a P-256 key".into());
        }
        Ok([&P256_SPKI_PREFIX[..], &blob[8..]].concat())
    }

    /// ECDSA over SHA-256(data), r||s.
    // "p1363" is the fixed 64-byte r||s signature layout (not DER).
/// ECDSA P-256 signature over SHA-256(`data`), in P1363 `r || s` form
/// (64 bytes, not DER) — the encoding the server verifies for the TPM half.
///
/// # Errors
/// `Err` if the key is not P-256 or the TPM refuses to sign.
    pub fn sign_sha256_p1363(&self, data: &[u8]) -> Result<[u8; 64], String> {
        let digest = Sha256::digest(data);
        let mut signature = [0u8; 64];
        let mut len = 0u32;
        unsafe { NCryptSignHash(self.key, None, digest.as_slice(), Some(&mut signature), &mut len, NCRYPT_SILENT_FLAG) }
            .map_err(failed("signing with the TPM"))?;
        if len != 64 {
            return Err("the TPM signature is not a P-256 signature".into());
        }
        Ok(signature)
    }

    // "Seal": encrypt so that only this TPM can decrypt. OAEP is the RSA padding.
/// Seals `plain` so only this TPM can open it (RSA-OAEP with SHA-256).
///
/// This is how the ML-DSA seed rests on disk: sealed here at enrollment,
/// unsealed by the device service on each start.
///
/// # Errors
/// `Err` if the key cannot encrypt or the plaintext is too long.
    pub fn encrypt_oaep_sha256(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        let padding = oaep_sha256();
        let mut out = vec![0u8; 512];
        let mut len = 0u32;
        unsafe {
            NCryptEncrypt(
                self.key,
                Some(plain),
                Some(std::ptr::addr_of!(padding).cast()),
                Some(&mut out),
                &mut len,
                NCRYPT_PAD_OAEP_FLAG | NCRYPT_SILENT_FLAG,
            )
        }
        .map_err(failed("sealing with the TPM"))?;
        out.truncate(len as usize);
        Ok(out)
    }

    // "Unseal". The output buffer is wiped when destroyed.
/// Unseals `sealed` with this TPM; the plaintext is wiped on drop.
///
/// # Errors
/// `Err` if the blob was not sealed for this TPM/key or decryption fails.
    pub fn decrypt_oaep_sha256(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
        let padding = oaep_sha256();
        let mut out = Zeroizing::new(vec![0u8; 512]);
        let mut len = 0u32;
        unsafe {
            NCryptDecrypt(
                self.key,
                Some(sealed),
                Some(std::ptr::addr_of!(padding).cast()),
                Some(&mut out),
                &mut len,
                NCRYPT_PAD_OAEP_FLAG | NCRYPT_SILENT_FLAG,
            )
        }
        .map_err(failed("unsealing with the TPM"))?;
        out.truncate(len as usize);
        Ok(out)
    }

    /// Removes the key from the TPM's store.
    // `self` by value: this consumes the object, so the compiler forbids using the
    // key afterwards.
/// Removes the key from the TPM's store. Consumes `self`.
///
/// # Errors
/// `Err` if the TPM refuses to delete the key.
    pub fn delete(mut self) -> Result<(), String> {
        // NCryptDeleteKey frees the handle when it succeeds. The TPM provider
        // refuses the silent flag here (NTE_BAD_FLAGS).
        unsafe { NCryptDeleteKey(self.key, 0) }.map_err(failed("deleting a TPM key"))?;
        self.key = NCRYPT_KEY_HANDLE::default();
        Ok(())
    }
}

// The C padding-parameters struct.
fn oaep_sha256() -> BCRYPT_OAEP_PADDING_INFO {
    BCRYPT_OAEP_PADDING_INFO { pszAlgId: BCRYPT_SHA256_ALGORITHM, pbLabel: std::ptr::null_mut(), cbLabel: 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_missing_or_old_tpm_counts_as_none() {
        assert_eq!(state_of(0, 2), Ok(TpmState::V20));
        assert_eq!(state_of(0, 1), Ok(TpmState::V12));
        assert_eq!(state_of(0x8028_400F, 0), Ok(TpmState::None));
        // The TPM service isn't running (yet): not a reason to do without the TPM.
        assert!(state_of(0x8028_4008, 0).is_err());
        assert!(state_of(0, 0).is_err());
    }

    #[test]
    fn tpm_error_message_names_lockout() {
        let m = tpm_error_message(0x8028_0921u32 as i32);
        assert!(m.contains("lockout") && m.contains("0x80280921"), "{m}");
        assert!(tpm_error_message(0x8028_400Fu32 as i32).contains("no TPM"));
        assert!(tpm_error_message(0x8009_0030u32 as i32).contains("not ready"));
        assert!(tpm_error_message(0x8009_000Fu32 as i32).contains("0x8009000F"));
    }

    // These need a TPM (the test VM): `cargo test -- --ignored tpm_`. They
    // create user-scope keys named RUDRM-Test-* and delete them.
    #[test]
    #[ignore = "needs a TPM"]
    fn tpm_sign_verifies() {
        use p256::ecdsa::signature::Verifier;
        use p256::pkcs8::DecodePublicKey;
        assert!(tpm_present());
        let key = TpmKey::open_or_create("RUDRM-Test-Sign", TpmAlg::EcdsaP256, false).unwrap();
        let spki = key.public_spki_der().unwrap();
        let sig = key.sign_sha256_p1363(b"nonce\npurpose").unwrap();
        // The same key is found again by name.
        let again = TpmKey::open_or_create("RUDRM-Test-Sign", TpmAlg::EcdsaP256, false).unwrap();
        assert_eq!(again.public_spki_der().unwrap(), spki);
        drop(again);
        key.delete().unwrap();
        let verifier = p256::ecdsa::VerifyingKey::from_public_key_der(&spki).unwrap();
        verifier.verify(b"nonce\npurpose", &p256::ecdsa::Signature::from_slice(&sig).unwrap()).unwrap();
    }

    #[test]
    #[ignore = "needs a TPM"]
    fn tpm_seal_round_trip() {
        let key = TpmKey::open_or_create("RUDRM-Test-Seal", TpmAlg::Rsa2048, false).unwrap();
        let sealed = key.encrypt_oaep_sha256(&[7u8; 32]).unwrap();
        assert_eq!(sealed.len(), 256);
        let opened = key.decrypt_oaep_sha256(&sealed).unwrap();
        let mut bad = sealed.clone();
        bad[0] ^= 1;
        let refused = key.decrypt_oaep_sha256(&bad).is_err();
        key.delete().unwrap();
        assert_eq!(opened.as_slice(), [7u8; 32]);
        assert!(refused);
    }
}
