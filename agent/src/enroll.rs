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

// Setup that runs as administrator. Much of this file is about not being tricked:
// the key folder lives under ProgramData, where ordinary users can create things
// (folders, links) before we get there.
use crate::device_key::DeviceKey;
use crate::device_service::{ID_FILE, SEAL_KEY, SEED_FILE, SIGN_KEY};
use crate::tpm::{tpm_error_message, tpm_present, TpmAlg, TpmKey};
use base64::Engine;
use serde_json::json;
use std::path::Path;

/// The key folder: SYSTEM and Administrators only, owned by Administrators.
// SDDL: O: = owner, D:P = a protected (non-inherited) permission list,
// BA = Administrators, SY = SYSTEM, BU = Users, FA = full access.
pub const KEY_DIR_SDDL: &str = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
/// `ProgramData\RUDRM` above it (the MSI sets the same): whoever controls it
/// could swap the key folder or the CA bundle. Users may read.
const PARENT_DIR_SDDL: &str = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)";

const READ_CONTROL: u32 = 0x0002_0000;
const WRITE_DAC: u32 = 0x0004_0000;
const WRITE_OWNER: u32 = 0x0008_0000;

/// Opens a file or folder itself, never what a link points to.
fn open_no_follow(path: &Path, access: u32) -> Result<std::fs::File, String> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    // A "reparse point" is a symlink or junction. These flags open the link itself,
    // so we can see it is one and refuse.
    const BACKUP_SEMANTICS_OPEN_REPARSE_POINT: u32 = 0x0200_0000 | 0x0020_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    let file = std::fs::OpenOptions::new()
        .access_mode(access)
        .custom_flags(BACKUP_SEMANTICS_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| format!("opening {}: {e}", path.display()))?;
    let attributes = file.metadata().map_err(|e| format!("reading {}: {e}", path.display()))?.file_attributes();
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(format!("{} is a link; remove it and enrol again", path.display()));
    }
    Ok(file)
}

/// Refuses anything a user could have put there or could change.
pub fn system_owned(path: &Path) -> Result<(), String> {
    if !crate::service_signer::owned_by_the_system(&open_no_follow(path, READ_CONTROL)?) {
        return Err(format!("{} is not owned by SYSTEM or Administrators; remove it and enrol again", path.display()));
    }
    Ok(())
}

/// A file with one name only: not a hard link to something else.
pub fn single_link(file: &std::fs::File) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }.is_ok() && info.nNumberOfLinks == 1
}

/// Writes a file that wasn't there: never through one someone else left.
fn write_new(file: &Path, contents: &[u8]) -> Result<(), String> {
    use std::io::Write;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file)
        .and_then(|mut f| f.write_all(contents))
        .map_err(|e| format!("writing {}: {e}", file.display()))
}

// Top level: refuse if already enrolled or there's no TPM, make the keys, and
// undo everything if that fails.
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
        // Delete any TPM key that got created.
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

// Folders, then the two TPM keys, then the ML-DSA seed sealed to the TPM, then
// enroll.json with the two public keys.
fn make_keys(data_dir: &Path, out_dir: &Path, seed_file: &Path) -> Result<(), String> {
    // A lambda that adds a hint to permission errors.
    let elevated = |e: String| format!("{e}. enroll must run in an elevated (administrator) prompt");
    // Parent first: once it's protected, the folder under it can't be swapped.
    if let Some(parent) = data_dir.parent() {
        protect_dir(parent, PARENT_DIR_SDDL).map_err(elevated)?;
    }
    protect_dir(data_dir, KEY_DIR_SDDL).map_err(elevated)?;
    let sign = TpmKey::open_or_create(SIGN_KEY, TpmAlg::EcdsaP256, true).map_err(elevated)?;
    let seal = TpmKey::open_or_create(SEAL_KEY, TpmAlg::Rsa2048, true).map_err(elevated)?;
    let (key, seed) = DeviceKey::generate()?;
    let sealed = seal.encrypt_oaep_sha256(seed.as_slice())?;
    // Prove it opens again before the public key goes anywhere.
    if seal.decrypt_oaep_sha256(&sealed)?.as_slice() != seed.as_slice() {
        return Err("the TPM could not unseal what it sealed".into());
    }
    write_new(seed_file, &sealed)?;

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

// Second step, after the administrator has registered the device: record the id
// the server assigned.
pub fn set_device_id(data_dir: &Path, id: &str) -> Result<(), String> {
    if !crate::viewer::valid_content_id(id) {
        return Err("the device id is the UUID the server gave at enrolment".into());
    }
    system_owned(data_dir)?;
    if let Some(parent) = data_dir.parent() {
        system_owned(parent)?;
    }
    // Removing drops only this name, whatever it was linked to.
    let file = data_dir.join(ID_FILE);
    if let Err(e) = std::fs::remove_file(&file) {
        if e.kind() != std::io::ErrorKind::NotFound {
            return Err(format!("replacing {}: {e}", file.display()));
        }
    }
    write_new(&file, json!({ "deviceId": id }).to_string().as_bytes())
}

/// Takes the folder over: owner and DACL, on a handle to the folder itself.
// Set owner and permissions through an open handle (not the path), so the folder
// can't be swapped between the check and the change.
pub fn protect_dir(dir: &Path, sddl: &str) -> Result<(), String> {
    use std::os::windows::io::AsRawHandle;
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{LocalFree, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SetSecurityInfo, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{
        GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    };
    std::fs::create_dir_all(dir).map_err(|e| format!("creating {}: {e}", dir.display()))?;
    // Links are refused before anything else, so that needs no rights.
    drop(open_no_follow(dir, READ_CONTROL)?);
    let handle = open_no_follow(dir, READ_CONTROL | WRITE_DAC | WRITE_OWNER)?;
    let failed = |e: windows::core::Error| format!("protecting {}: {}", dir.display(), e.message());
    let sddl = HSTRING::from(sddl);
    unsafe {
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(sddl.as_ptr()), SDDL_REVISION_1, &mut sd, None).map_err(failed)?;
        let mut owner = PSID::default();
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let (mut present, mut defaulted) = Default::default();
        // Three calls chained with `and_then`: each runs only if the previous one
        // succeeded, and `set` holds the first error.
        let set = GetSecurityDescriptorOwner(sd, &mut owner, &mut defaulted)
            .and_then(|()| GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted))
            .and_then(|()| {
                SetSecurityInfo(
                    HANDLE(handle.as_raw_handle()),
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
