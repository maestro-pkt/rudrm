//! The device's ML-DSA-65 key: made new or from its seed (enroll.rs, on a managed machine), or
//! loaded from the PEM files `pki/make-pki.sh` produces (signer.rs, on a developer machine).
//!
//! OpenSSL encodes the ML-DSA PKCS8 private key using the "both" CHOICE
//! variant (`SEQUENCE { seed OCTET STRING(32), expandedKey OCTET STRING }`
//! inside the PrivateKeyInfo's privateKey field) - the `ml-dsa` crate's
//! `from_pkcs8_der` does not parse that variant (confirmed directly: it
//! returns `KeyMalformed`). This hand-parses the two nested DER TLVs to
//! pull out just the 32-byte seed, then builds the key via
//! `SigningKey::from_seed` - the expanded key is fully derivable from the
//! seed anyway, so nothing is lost by ignoring OpenSSL's cached copy of it.
//! This was verified cross-implementation before relying on it: the
//! pubkey this derives matches the one embedded in the real device
//! certificate byte-for-byte, and a signature produced this way verifies
//! correctly against that certificate using Node's `node:crypto`.

// ML-DSA is the post-quantum signature algorithm. A "TLV" (tag, length, value)
// is the building block of DER, the binary format inside a PEM file.
// `Zeroizing<T>` is a wrapper that overwrites its contents when destroyed.
use ml_dsa::{Keypair, MlDsa65, SigningKey, VerifyingKey};
use signature::Signer;
use std::fs;
use std::path::Path;
use zeroize::Zeroizing;

// `SigningKey<MlDsa65>` is a template instance: the parameter set ML-DSA-65.
/// The device's ML-DSA-65 signing key, held in memory only.
///
/// On a managed machine this exists only inside the SYSTEM device service, whose seed file is
/// opened once at start (by the TPM, or by Windows on a machine without one); on developer
/// machines `FileSigner` loads it from a PEM file instead. This type never writes it out.
pub struct DeviceKey {
    /// The private key; it wipes itself when dropped.
    signing_key: SigningKey<MlDsa65>,
}

/// Minimal DER TLV reader (definite-length form only, which is all
/// OpenSSL emits for these structures). Returns (tag, value, bytes_consumed).
///
/// Called by: load_from_pkcs8_pem().
///
/// # Panics
/// If `buf` is shorter than its own length bytes say. Only used on the key file the
/// settings name.
// Returns a tuple. The middle item is a slice pointing INTO `buf` (no copy); the
// compiler makes sure it can't outlive `buf`. Out-of-range indexing panics
// rather than reading stray memory.
fn read_tlv(buf: &[u8]) -> Result<(u8, &[u8], usize), String> {
    // `get` returns None for anything past the end, where indexing would panic.
    let cut_off = || "the key file is cut off or damaged".to_string();
    let tag = *buf.first().ok_or_else(cut_off)?;
    let first = *buf.get(1).ok_or_else(cut_off)?;
    let mut i = 2usize;
    let len: usize;
    // Short form: the byte is the length. Long form: its low 7 bits say how many
    // big-endian length bytes follow.
    if first < 0x80 {
        len = first as usize;
    } else {
        let n = (first & 0x7f) as usize;
        // Four length bytes are far more than any key needs, and can't overflow.
        if n > 4 {
            return Err(cut_off());
        }
        let bytes = buf.get(i..i + n).ok_or_else(cut_off)?;
        len = bytes.iter().fold(0usize, |l, &b| (l << 8) | b as usize);
        i += n;
    }
    let end = i.checked_add(len).ok_or_else(cut_off)?;
    Ok((tag, buf.get(i..end).ok_or_else(cut_off)?, end))
}

/// SubjectPublicKeyInfo header for an ML-DSA-65 key; the 1952-byte public key
/// follows.
const ML_DSA_65_SPKI_PREFIX: [u8; 22] = [
    0x30, 0x82, 0x07, 0xb2, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12, 0x03, 0x82, 0x07, 0xa1, 0x00,
];

impl DeviceKey {
    // The whole private key is derived from 32 random bytes (the "seed").
    /// Builds the key from its 32-byte seed; the whole key pair is derivable from it.
    ///
    /// Both shapes of secret here zeroize on drop; the seed must not outlive its
    /// `Zeroizing` wrapper at the call site.
    ///
    /// Called by: generate(), and load_keys() in enroll.rs.
    pub fn from_seed(seed: &[u8; 32]) -> Self {
        // The key zeroizes itself on drop (ml-dsa's `zeroize` feature).
        DeviceKey { signing_key: SigningKey::<MlDsa65>::from_seed(&ml_dsa::B32::from(*seed)) }
    }

    /// A new key and the seed to seal: the seed is all there is to it.
    ///
    /// Called by: make_keys() and make_software_key() in enroll.rs.
    ///
    /// # Errors
    /// `Err` if the operating system can't give random bytes.
    pub fn generate() -> Result<(Self, Zeroizing<[u8; 32]>), String> {
        let mut seed = Zeroizing::new([0u8; 32]);
        getrandom::fill(seed.as_mut_slice()).map_err(|e| format!("getrandom: {e}"))?;
        Ok((Self::from_seed(&seed), seed))
    }

    /// The public key in certificate (SPKI DER) encoding: fixed header plus key bytes. This is
    /// the form the server enrolls and verifies against.
    ///
    /// Called by: run_once() in enroll_client.rs.
    pub fn public_spki_der(&self) -> Vec<u8> {
        let mut der = ML_DSA_65_SPKI_PREFIX.to_vec();
        der.extend_from_slice(self.verifying_key().encode().as_slice());
        der
    }

    // Parse the PEM file by hand down to the 32-byte seed (why: top of file).
    // `pem_str` is Zeroizing, so the text of the private key is wiped on return.
    /// Loads the device key from an OpenSSL PKCS#8 PEM file, extracting the seed
    /// by hand (see the module docs for why `ml-dsa`'s own parser cannot).
    ///
    /// Called by: FileSigner::load() in signer.rs, and tests.
    ///
    /// # Errors
    /// `Err` if the file cannot be read, is not the expected PKCS#8 shape (cut off
    /// included), or the seed is not 32 bytes.
    pub fn load_from_pkcs8_pem(path: &Path) -> Result<Self, String> {
        let pem_str = Zeroizing::new(fs::read_to_string(path).map_err(|e| format!("reading {path:?}: {e}"))?);
        let parsed = pem::parse(pem_str.as_str()).map_err(|e| format!("parsing PEM: {e}"))?;
        let der_bytes = parsed.contents();

        // PKCS8 PrivateKeyInfo ::= SEQUENCE { version INTEGER,
        //   algorithm AlgorithmIdentifier, privateKey OCTET STRING }
        // 0x30 = SEQUENCE, 0x04 = OCTET STRING. `_` discards a tuple element.
        let (tag0, pki_body, _) = read_tlv(der_bytes)?;
        if tag0 != 0x30 {
            return Err("expected outer SEQUENCE".into());
        }
        let (_, _version, used1) = read_tlv(pki_body)?;
        let rest1 = &pki_body[used1..];
        let (_, _alg_id, used2) = read_tlv(rest1)?;
        let rest2 = &rest1[used2..];
        let (tag_pk, private_key_octets, _) = read_tlv(rest2)?;
        if tag_pk != 0x04 {
            return Err("expected privateKey OCTET STRING".into());
        }

        // privateKey content: SEQUENCE { seed OCTET STRING(32), expandedKey OCTET STRING }
        let (tag_seq, seq_body, _) = read_tlv(private_key_octets)?;
        if tag_seq != 0x30 {
            return Err("expected inner SEQUENCE".into());
        }
        let (tag_seed, seed_bytes, _) = read_tlv(seq_body)?;
        if tag_seed != 0x04 {
            return Err("expected seed OCTET STRING".into());
        }

        // `try_into` converts a slice to a fixed 32-byte array, failing if the length is
        // wrong.
        let seed: ml_dsa::B32 = seed_bytes
            .try_into()
            .map_err(|_| "seed is not 32 bytes".to_string())?;
        Ok(DeviceKey {
            signing_key: SigningKey::<MlDsa65>::from_seed(&seed),
        })
    }

    /// ML-DSA-65 signature over `message` (about 3.3 KB).
    ///
    /// `message` is whatever the caller signs: for device auth it is exactly
    /// `signing_input(nonce, purpose)` in `device_api.rs`; do not sign raw user input through
    /// this.
    ///
    /// Called by: FileSigner (signer.rs), EnrolledSigner (device_service.rs) and run_once()
    /// (enroll_client.rs).
    pub fn sign(&self, message: &[u8]) -> Vec<u8> {
        self.signing_key.sign(message).encode().to_vec()
    }

    /// The verifying (public) half of this key.
    ///
    /// Called by: public_spki_der(), and tests that check a signature.
    pub fn verifying_key(&self) -> VerifyingKey<MlDsa65> {
        self.signing_key.verifying_key()
    }
}

// Checks against the test PKI's device certificate.
/// Needs the test PKI (pki/out, made by pki/make-pki.sh).
#[cfg(test)]
mod tests {
    use super::*;
    use x509_cert::der::{Decode, Encode};

    /// The PEM reader and the SPKI header agree with what OpenSSL put in the certificate.
    #[test]
    fn spki_matches_device_01_cert() {
        let pki = Path::new(env!("CARGO_MANIFEST_DIR")).join("../pki/out/pq/devices");
        let key = DeviceKey::load_from_pkcs8_pem(&pki.join("device-01.key")).unwrap();
        let text = fs::read_to_string(pki.join("device-01.crt")).unwrap();
        let der = pem::parse(&text[text.find("-----BEGIN").unwrap()..]).unwrap();
        let cert = x509_cert::Certificate::from_der(der.contents()).unwrap();
        assert_eq!(key.public_spki_der(), cert.tbs_certificate().subject_public_key_info().to_der().unwrap());
    }

    /// The seed alone gives the same key back, and two new keys differ.
    #[test]
    fn generated_key_round_trips_through_its_seed() {
        let (key, seed) = DeviceKey::generate().unwrap();
        assert_eq!(DeviceKey::from_seed(&seed).public_spki_der(), key.public_spki_der());
        assert_ne!(DeviceKey::generate().unwrap().0.public_spki_der(), key.public_spki_der());
    }

    /// A key file cut off at any point is an error, never a panic.
    #[test]
    fn truncated_der_is_refused() {
        let der = [0x30, 0x82, 0x00, 0x05, 0x02, 0x01, 0x00, 0x04, 0x00];
        assert!(read_tlv(&der).is_ok());
        for len in 0..der.len() {
            assert!(read_tlv(&der[..len]).is_err(), "{len} bytes");
        }
        assert!(read_tlv(&[0x30, 0x89, 1, 1, 1, 1, 1, 1, 1, 1, 1]).is_err());
    }
}
