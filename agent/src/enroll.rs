//! The device key of this machine, made by the device service the first time it
//! runs (and found again on every later start):
//!
//! 1. two machine keys in the TPM, neither exportable: `RUDRM-Device-Sign`
//!    (ECDSA P-256) and `RUDRM-Device-Seal` (RSA-2048);
//! 2. an ML-DSA-65 seed, sealed to the second, in `seed.sealed`.
//!
//! A machine without a TPM 2.0 gets only the seed, encrypted by Windows for SYSTEM
//! (DPAPI), in `seed.dpapi`. An administrator of the machine can copy that key, so
//! the server never admits such a machine without an administrator's approval.
//!
//! The service then asks the server to enroll the public halves
//! (enroll_client.rs). This file only makes and loads the keys, and protects
//! the folders they live in.

// This runs as SYSTEM, in the device service (enroll_client.rs and device_service.rs call it).
// Much of this file is about not being tricked:
// the key folder lives under ProgramData, where ordinary users can create things
// (folders, links) before we get there.
use crate::device_key::DeviceKey;
use crate::device_service::{ID_FILE, SEAL_KEY, SEED_FILE, SIGN_KEY, SOFTWARE_SEED_FILE};
use crate::tpm::{tpm_state, TpmAlg, TpmKey, TpmState};
use serde_json::json;
use std::path::Path;

/// Permissions of the key folder: SYSTEM and Administrators only, owned by Administrators, and
/// inherited by what is made inside it.
// SDDL: O: = owner, D:P = a protected (non-inherited) permission list, OICI = files and folders
// inside inherit it, BA = Administrators, SY = SYSTEM, BU = Users, FA = full access.
pub const KEY_DIR_SDDL: &str = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
/// `ProgramData\RUDRM` above it (the MSI sets the same): whoever controls it
/// could swap the key folder or the CA bundle. Users may read.
// 0x1200a9 = read and execute.
const PARENT_DIR_SDDL: &str = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)";

/// Both halves of the device key; no TPM half on a machine without a TPM 2.0.
pub type MachineKeys = (DeviceKey, Option<TpmKey>);

/// Access right: read an object's owner and permissions.
const READ_CONTROL: u32 = 0x0002_0000;
/// Access right: change its permissions.
const WRITE_DAC: u32 = 0x0004_0000;
/// Access right: change its owner.
const WRITE_OWNER: u32 = 0x0008_0000;

/// Opens a file or folder itself, never what a link points to.
///
/// Called by: system_owned() and protect_dir().
///
/// # Errors
/// `Err` if it can't be opened, or is a link.
fn open_no_follow(path: &Path, access: u32) -> Result<std::fs::File, String> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    // A "reparse point" is a symlink or junction. These flags open the link itself,
    // so we can see it is one and refuse.
    /// FILE_FLAG_BACKUP_SEMANTICS (needed to open a folder) | FILE_FLAG_OPEN_REPARSE_POINT.
    const BACKUP_SEMANTICS_OPEN_REPARSE_POINT: u32 = 0x0200_0000 | 0x0020_0000;
    /// Set in the attributes of every link.
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    let file = std::fs::OpenOptions::new()
        .access_mode(access)
        .custom_flags(BACKUP_SEMANTICS_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| format!("opening {}: {e}", path.display()))?;
    let attributes = file.metadata().map_err(|e| format!("reading {}: {e}", path.display()))?.file_attributes();
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(format!("{} is a link; remove it and enroll again", path.display()));
    }
    Ok(file)
}

/// Refuses anything a user could have put there or could change.
///
/// Called by: load_keys() and set_device_id(); EnrolledSigner::load() and log_to()
/// (device_service.rs); mark_checking() and step() (enroll_client.rs).
///
/// # Errors
/// `Err` if the path can't be opened, is a link, or belongs to anyone but SYSTEM or
/// Administrators.
pub fn system_owned(path: &Path) -> Result<(), String> {
    if !crate::service_signer::owned_by_the_system(&open_no_follow(path, READ_CONTROL)?) {
        return Err(format!("{} is not owned by SYSTEM or Administrators; remove it and enroll again", path.display()));
    }
    Ok(())
}

/// A file with one name only: not a hard link to something else.
///
/// Called by: log_to() in device_service.rs.
pub fn single_link(file: &std::fs::File) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle is open while `file` is borrowed, and `info` is a local the call writes
    // to.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }.is_ok() && info.nNumberOfLinks == 1
}

/// Writes a file that wasn't there: never through one someone else left.
///
/// Called by: make_keys(), make_software_key() and set_device_id().
///
/// # Errors
/// `Err` if the file already exists or can't be written.
fn write_new(file: &Path, contents: &[u8]) -> Result<(), String> {
    use std::io::Write;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file)
        .and_then(|mut f| f.write_all(contents))
        .map_err(|e| format!("writing {}: {e}", file.display()))
}

/// This machine's device keys: loaded if already made, made if not.
///
/// With a TPM 2.0, creation makes the two TPM keys, seals a fresh ML-DSA seed under the RSA
/// sealing key, proves it unseals, and only then writes it. Without one, the seed is encrypted by
/// Windows instead. A failure leaves nothing behind.
///
/// Called by: step() in enroll_client.rs.
///
/// # Errors
/// `Err` if the files fail ownership/link checks, or key creation/sealing fails. A TPM that is
/// there but doesn't work is an error, never a reason to do without it.
pub fn load_or_create_keys(data_dir: &Path) -> Result<MachineKeys, String> {
    if data_dir.join(SEED_FILE).exists() || data_dir.join(SOFTWARE_SEED_FILE).exists() {
        return load_keys(data_dir);
    }
    let with_tpm = tpm_state()? == TpmState::V20;
    let seed_file = data_dir.join(if with_tpm { SEED_FILE } else { SOFTWARE_SEED_FILE });
    let created_dir = !data_dir.exists();
    let result = if with_tpm { make_keys(data_dir, &seed_file) } else { make_software_key(data_dir, &seed_file) };
    if result.is_err() {
        // Nothing half-made stays behind.
        let _ = std::fs::remove_file(&seed_file);
        // Delete any TPM key that got created.
        for (name, alg) in [(SIGN_KEY, TpmAlg::EcdsaP256), (SEAL_KEY, TpmAlg::Rsa2048)] {
            if with_tpm && TpmKey::open(name, true).is_ok() {
                let _ = TpmKey::open_or_create(name, alg, true).and_then(TpmKey::delete);
            }
        }
        if created_dir {
            let _ = std::fs::remove_dir(data_dir);
        }
    }
    result
}

/// The keys made earlier. A TPM-sealed seed wins: with one there, nothing else is used.
///
/// Called by: load_or_create_keys(), and EnrolledSigner::load() in device_service.rs.
///
/// # Errors
/// `Err` if a user could have planted the files, or the seed can't be opened.
pub fn load_keys(data_dir: &Path) -> Result<MachineKeys, String> {
    let sealed_file = data_dir.join(SEED_FILE);
    let in_tpm = sealed_file.exists();
    let seed_file = &if in_tpm { sealed_file } else { data_dir.join(SOFTWARE_SEED_FILE) };
    // Nothing a user could have planted or could change.
    system_owned(data_dir)?;
    if let Some(parent) = data_dir.parent() {
        system_owned(parent)?;
    }
    system_owned(seed_file)?;
    let sealed = std::fs::read(seed_file).map_err(|e| format!("reading {}: {e}", seed_file.display()))?;
    let seed = if in_tpm { TpmKey::open(SEAL_KEY, true)?.decrypt_oaep_sha256(&sealed)? } else { dpapi(&sealed, false)? };
    let seed: zeroize::Zeroizing<[u8; 32]> =
        zeroize::Zeroizing::new(seed.as_slice().try_into().map_err(|_| "the sealed seed is not 32 bytes")?);
    Ok((DeviceKey::from_seed(&seed), if in_tpm { Some(TpmKey::open(SIGN_KEY, true)?) } else { None }))
}

/// Windows' own encryption for the calling account (SYSTEM, in the service).
///
/// `protect`: true encrypts, false decrypts. DPAPI is Windows' data protection API: Windows keeps
/// the key, one per account.
///
/// Called by: make_software_key() and load_keys().
///
/// # Errors
/// `Err` if Windows refuses, for example because another account encrypted the data.
fn dpapi(data: &[u8], protect: bool) -> Result<zeroize::Zeroizing<Vec<u8>>, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
    use zeroize::Zeroize;
    // The C struct wants a mutable pointer, but the call only reads through it.
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr().cast_mut() };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // SAFETY: `input` points into `data`, which outlives the calls. On success `output` is a
    // buffer Windows allocated; it is copied, wiped and freed exactly once.
    unsafe {
        if protect {
            CryptProtectData(&input, PCWSTR::null(), None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
        .map_err(|e| format!("{} the device key: {}", if protect { "encrypting" } else { "decrypting" }, e.message()))?;
        let bytes = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let result = zeroize::Zeroizing::new(bytes.to_vec());
        bytes.zeroize();
        LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(result)
    }
}

/// The two folders the keys live in, taken over from whoever made them.
///
/// Called by: make_keys() and make_software_key().
///
/// # Errors
/// `Err` if either folder is a link or can't be taken over.
fn protect_dirs(data_dir: &Path) -> Result<(), String> {
    // Parent first: once it's protected, the folder under it can't be swapped.
    if let Some(parent) = data_dir.parent() {
        protect_dir(parent, PARENT_DIR_SDDL).map_err(elevated)?;
    }
    protect_dir(data_dir, KEY_DIR_SDDL).map_err(elevated)
}

/// Adds a hint to permission errors.
///
/// Called by: protect_dirs() and make_keys().
fn elevated(e: String) -> String {
    format!("{e}. The device service has to run as SYSTEM")
}

/// Makes the key of a machine without a TPM 2.0: the ML-DSA seed only, encrypted by Windows.
///
/// Called by: load_or_create_keys().
fn make_software_key(data_dir: &Path, seed_file: &Path) -> Result<MachineKeys, String> {
    protect_dirs(data_dir)?;
    let (key, seed) = DeviceKey::generate()?;
    write_new(seed_file, &dpapi(seed.as_slice(), true)?)?;
    Ok((key, None))
}

// Folders, then the two TPM keys, then the ML-DSA seed sealed to the TPM.
/// Makes the keys of a machine with a TPM 2.0.
///
/// Called by: load_or_create_keys(), which cleans up if this fails halfway.
fn make_keys(data_dir: &Path, seed_file: &Path) -> Result<MachineKeys, String> {
    protect_dirs(data_dir)?;
    let sign = TpmKey::open_or_create(SIGN_KEY, TpmAlg::EcdsaP256, true).map_err(elevated)?;
    let seal = TpmKey::open_or_create(SEAL_KEY, TpmAlg::Rsa2048, true).map_err(elevated)?;
    let (key, seed) = DeviceKey::generate()?;
    let sealed = seal.encrypt_oaep_sha256(seed.as_slice())?;
    // Prove it opens again before the public key goes anywhere.
    if seal.decrypt_oaep_sha256(&sealed)?.as_slice() != seed.as_slice() {
        return Err("the TPM could not unseal what it sealed".into());
    }
    write_new(seed_file, &sealed)?;
    Ok((key, Some(sign)))
}

/// Records the device id the server assigned at enrollment in `device.json`.
///
/// Called by: adopt() in enroll_client.rs, once the server has enrolled this machine.
///
/// # Errors
/// `Err` if `id` is not a UUID, the directory is not SYSTEM-owned, or the
/// file cannot be replaced.
pub fn set_device_id(data_dir: &Path, id: &str) -> Result<(), String> {
    if !crate::viewer::valid_content_id(id) {
        return Err("the device id is the UUID the server gave at enrollment".into());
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

/// Takes the folder over, creating it if needed: sets its owner and DACL (permission list)
/// through a handle opened on the folder itself, not its path, so the folder cannot be swapped
/// between checking and changing it.
///
/// Called by: protect_dirs(), and a test in device_service.rs.
///
/// # Errors
/// `Err` if the folder cannot be opened or its security cannot be set.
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
    // SAFETY: `sddl` outlives the conversion. `owner` and `dacl` point into `sd`, which is freed
    // once, after their last use.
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

/// They run unelevated: the folders they make are not trusted, which is what they check.
#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A new empty folder for one test.
    ///
    /// Called by: the tests below.
    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rudrm-enroll-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The id is checked before any file is touched.
    #[test]
    fn set_device_id_refuses_non_uuid_before_touching_disk() {
        let dir = temp_dir("badid");
        for bad in ["", "not-a-uuid", "../evil", "123e4567-e89b-42d3-a456-42661417400", "123e4567-e89b-42d3-a456-4266141740000"] {
            assert!(set_device_id(&dir, bad).is_err(), "{bad}");
        }
        assert!(!dir.join(crate::device_service::ID_FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// No id file is written into a folder a user controls.
    #[test]
    fn set_device_id_refuses_a_folder_nobody_protected() {
        // A user-owned temp folder is not SYSTEM/Administrators-owned (we are
        // not running elevated), so the write must be refused and no id file
        // left behind - the whole point of system_owned().
        let dir = temp_dir("unprotected");
        let err = set_device_id(&dir, "123e4567-e89b-42d3-a456-426614174000").unwrap_err();
        assert!(err.contains("not owned by SYSTEM"), "{err}");
        assert!(!dir.join(crate::device_service::ID_FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The stored bytes hide the seed, open again, and don't open when changed.
    #[test]
    fn a_software_seed_is_stored_encrypted_and_opens_again() {
        let seed = [7u8; 32];
        let stored = dpapi(&seed, true).unwrap();
        assert!(!stored.windows(8).any(|w| w == [7u8; 8]), "the seed is readable in the file");
        assert_eq!(dpapi(&stored, false).unwrap().as_slice(), seed);
        let mut changed = stored.to_vec();
        *changed.last_mut().unwrap() ^= 1;
        assert!(dpapi(&changed, false).is_err());
    }

    /// The first content stays.
    #[test]
    fn write_new_refuses_to_overwrite() {
        let dir = temp_dir("writenew");
        let file = dir.join("x.txt");
        write_new(&file, b"one").unwrap();
        assert!(write_new(&file, b"two").is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"one");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The other half, a hard-linked file, is tested in device_service.rs.
    #[test]
    fn single_link_distinguishes_plain_file() {
        let dir = temp_dir("linkcheck");
        let file = dir.join("plain.txt");
        std::fs::write(&file, b"x").unwrap();
        let f = std::fs::File::open(&file).unwrap();
        assert!(single_link(&f));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
