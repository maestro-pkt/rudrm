//! `rudrm-agent enroll`: makes this machine's device key. Run elevated, once
//! per machine (docs/user-management.md):
//!
//! 1. two machine keys in the TPM, neither exportable: `RUDRM-Device-Sign`
//!    (ECDSA P-256) and `RUDRM-Device-Seal` (RSA-2048);
//! 2. an ML-DSA-65 seed, sealed to the second, in `seed.sealed`;
//! 3. `<out>\enroll.json`, the two public keys, for the administrator.
//!
//! The administrator issues the certificate and enrols the device
//! (pki/device-pki.sh, POST /api/admin/devices); `enroll --set-device-id`
//! records the id, and the device service uses the key from its next start.

use crate::device_key::DeviceKey;
use crate::device_service::{ID_FILE, SEAL_KEY, SEED_FILE, SIGN_KEY};
use crate::tpm::{tpm_error_message, tpm_present, TpmAlg, TpmKey};
use base64::Engine;
use serde_json::json;
use std::path::Path;

pub fn enroll(data_dir: &Path, out_dir: &Path) -> Result<(), String> {
    let seed_file = data_dir.join(SEED_FILE);
    // A second enrolment would orphan the certificate the first one got.
    if seed_file.exists() {
        return Err(format!(
            "this machine is already enrolled ({}). To enrol it again, delete that file and {ID_FILE} beside it",
            seed_file.display()
        ));
    }
    if !tpm_present() {
        return Err(tpm_error_message(windows::Win32::Foundation::TBS_E_TPM_NOT_FOUND.0));
    }
    let created_dir = !data_dir.exists();
    let result = make_keys(data_dir, out_dir, &seed_file);
    if result.is_err() {
        // Nothing half-enrolled stays behind.
        let _ = std::fs::remove_file(&seed_file);
        for (name, alg) in [(SIGN_KEY, TpmAlg::EcdsaP256), (SEAL_KEY, TpmAlg::Rsa2048)] {
            if TpmKey::open(name, true).is_ok() {
                let _ = TpmKey::open_or_create(name, alg, true).and_then(TpmKey::delete);
            }
        }
        if created_dir {
            let _ = std::fs::remove_dir(data_dir);
        }
    }
    result
}

fn make_keys(data_dir: &Path, out_dir: &Path, seed_file: &Path) -> Result<(), String> {
    let elevated = |e: String| format!("{e}. enroll must run in an elevated (administrator) prompt");
    protect_dir(data_dir).map_err(elevated)?;
    let sign = TpmKey::open_or_create(SIGN_KEY, TpmAlg::EcdsaP256, true).map_err(elevated)?;
    let seal = TpmKey::open_or_create(SEAL_KEY, TpmAlg::Rsa2048, true).map_err(elevated)?;
    let (key, seed) = DeviceKey::generate()?;
    let sealed = seal.encrypt_oaep_sha256(seed.as_slice())?;
    // Prove it opens again before the public key goes anywhere.
    if seal.decrypt_oaep_sha256(&sealed)?.as_slice() != seed.as_slice() {
        return Err("the TPM could not unseal what it sealed".into());
    }
    std::fs::write(seed_file, sealed).map_err(|e| format!("writing {}: {e}", seed_file.display()))?;

    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let request = json!({
        "mlDsaSpki": b64(&key.public_spki_der()),
        "tpmSpki": b64(&sign.public_spki_der()?),
        "machine": std::env::var("COMPUTERNAME").unwrap_or_default(),
    });
    std::fs::create_dir_all(out_dir).map_err(|e| format!("creating {}: {e}", out_dir.display()))?;
    let out = out_dir.join("enroll.json");
    std::fs::write(&out, serde_json::to_string_pretty(&request).unwrap()).map_err(|e| format!("writing {}: {e}", out.display()))
}

pub fn set_device_id(data_dir: &Path, id: &str) -> Result<(), String> {
    if !crate::viewer::valid_content_id(id) {
        return Err("the device id is the UUID the server gave at enrolment".into());
    }
    let file = data_dir.join(ID_FILE);
    std::fs::write(&file, json!({ "deviceId": id }).to_string()).map_err(|e| format!("writing {}: {e}", file.display()))
}

/// The key folder: SYSTEM and Administrators only, owned by Administrators.
/// ProgramData lets any user create folders, so an existing one is taken over.
fn protect_dir(dir: &Path) -> Result<(), String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{
        GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    };
    std::fs::create_dir_all(dir).map_err(|e| format!("creating {}: {e}", dir.display()))?;
    let failed = |e: windows::core::Error| format!("protecting {}: {}", dir.display(), e.message());
    let sddl = HSTRING::from("O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)");
    unsafe {
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(sddl.as_ptr()), SDDL_REVISION_1, &mut sd, None).map_err(failed)?;
        let mut owner = PSID::default();
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let (mut present, mut defaulted) = Default::default();
        let set = GetSecurityDescriptorOwner(sd, &mut owner, &mut defaulted)
            .and_then(|()| GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted))
            .and_then(|()| {
                SetNamedSecurityInfoW(
                    &HSTRING::from(dir.as_os_str()),
                    SE_FILE_OBJECT,
                    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                    Some(owner),
                    None,
                    Some(dacl),
                    None,
                )
                .ok()
            });
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        set.map_err(failed)
    }
}
