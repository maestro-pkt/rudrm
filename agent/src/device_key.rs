//! Loads the enrolled device's ML-DSA-65 identity from the PEM files
//! `pki/make-pki.sh` produces, and signs with it.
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
pub struct DeviceKey {
    signing_key: SigningKey<MlDsa65>,
}

/// Minimal DER TLV reader (definite-length form only, which is all
/// OpenSSL emits for these structures). Returns (tag, value, bytes_consumed).
// Returns a tuple. The middle item is a slice pointing INTO `buf` (no copy); the
// compiler makes sure it can't outlive `buf`. Out-of-range indexing panics
// rather than reading stray memory.
fn read_tlv(buf: &[u8]) -> (u8, &[u8], usize) {
    let tag = buf[0];
    let mut i = 1usize;
    let len: usize;
    // Short form: the byte is the length. Long form: its low 7 bits say how many
    // big-endian length bytes follow.
    if buf[1] < 0x80 {
        len = buf[1] as usize;
        i += 1;
    } else {
        let n = (buf[1] & 0x7f) as usize;
        let mut l = 0usize;
        for k in 0..n {
            l = (l << 8) | buf[2 + k] as usize;
        }
        len = l;
        i += 1 + n;
    }
    (tag, &buf[i..i + len], i + len)
}

/// SubjectPublicKeyInfo header for an ML-DSA-65 key; the 1952-byte public key
/// follows.
const ML_DSA_65_SPKI_PREFIX: [u8; 22] = [
    0x30, 0x82, 0x07, 0xb2, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12, 0x03, 0x82, 0x07, 0xa1, 0x00,
];

impl DeviceKey {
    // The whole private key is derived from 32 random bytes (the "seed").
    pub fn from_seed(seed: &[u8; 32]) -> Self {
        // The key zeroizes itself on drop (ml-dsa's `zeroize` feature).
        DeviceKey { signing_key: SigningKey::<MlDsa65>::from_seed(&ml_dsa::B32::from(*seed)) }
    }

    /// A new key and the seed to seal: the seed is all there is to it.
    pub fn generate() -> Result<(Self, Zeroizing<[u8; 32]>), String> {
        let mut seed = Zeroizing::new([0u8; 32]);
        getrandom::fill(seed.as_mut_slice()).map_err(|e| format!("getrandom: {e}"))?;
        Ok((Self::from_seed(&seed), seed))
    }

    // The public key in the standard certificate encoding: fixed header + key bytes.
    pub fn public_spki_der(&self) -> Vec<u8> {
        let mut der = ML_DSA_65_SPKI_PREFIX.to_vec();
        der.extend_from_slice(self.verifying_key().encode().as_slice());
        der
    }

    // Parse the PEM file by hand down to the 32-byte seed (why: top of file).
    // `pem_str` is Zeroizing, so the text of the private key is wiped on return.
    pub fn load_from_pkcs8_pem(path: &Path) -> Result<Self, String> {
        let pem_str = Zeroizing::new(fs::read_to_string(path).map_err(|e| format!("reading {path:?}: {e}"))?);
        let parsed = pem::parse(pem_str.as_str()).map_err(|e| format!("parsing PEM: {e}"))?;
        let der_bytes = parsed.contents();

        // PKCS8 PrivateKeyInfo ::= SEQUENCE { version INTEGER,
        //   algorithm AlgorithmIdentifier, privateKey OCTET STRING }
        // 0x30 = SEQUENCE, 0x04 = OCTET STRING. `_` discards a tuple element.
        let (tag0, pki_body, _) = read_tlv(der_bytes);
        if tag0 != 0x30 {
            return Err("expected outer SEQUENCE".into());
        }
        let (_, _version, used1) = read_tlv(pki_body);
        let rest1 = &pki_body[used1..];
        let (_, _alg_id, used2) = read_tlv(rest1);
        let rest2 = &rest1[used2..];
        let (tag_pk, private_key_octets, _) = read_tlv(rest2);
        if tag_pk != 0x04 {
            return Err("expected privateKey OCTET STRING".into());
        }

        // privateKey content: SEQUENCE { seed OCTET STRING(32), expandedKey OCTET STRING }
        let (tag_seq, seq_body, _) = read_tlv(private_key_octets);
        if tag_seq != 0x30 {
            return Err("expected inner SEQUENCE".into());
        }
        let (tag_seed, seed_bytes, _) = read_tlv(seq_body);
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

    // Sign a message; returns the signature bytes (about 3.3 KB for ML-DSA-65).
    pub fn sign(&self, message: &[u8]) -> Vec<u8> {
        self.signing_key.sign(message).encode().to_vec()
    }

    pub fn verifying_key(&self) -> VerifyingKey<MlDsa65> {
        self.signing_key.verifying_key()
    }
}

// Checks against the test PKI's device certificate.
#[cfg(test)]
mod tests {
    use super::*;
    use x509_cert::der::{Decode, Encode};

    #[test]
    fn spki_matches_device_01_cert() {
        let pki = Path::new(env!("CARGO_MANIFEST_DIR")).join("../pki/out/pq/devices");
        let key = DeviceKey::load_from_pkcs8_pem(&pki.join("device-01.key")).unwrap();
        let text = fs::read_to_string(pki.join("device-01.crt")).unwrap();
        let der = pem::parse(&text[text.find("-----BEGIN").unwrap()..]).unwrap();
        let cert = x509_cert::Certificate::from_der(der.contents()).unwrap();
        assert_eq!(key.public_spki_der(), cert.tbs_certificate().subject_public_key_info().to_der().unwrap());
    }

    #[test]
    fn generated_key_round_trips_through_its_seed() {
        let (key, seed) = DeviceKey::generate().unwrap();
        assert_eq!(DeviceKey::from_seed(&seed).public_spki_der(), key.public_spki_der());
        assert_ne!(DeviceKey::generate().unwrap().0.public_spki_der(), key.public_spki_der());
    }
}
