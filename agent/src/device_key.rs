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

use ml_dsa::{Keypair, MlDsa65, SigningKey, VerifyingKey};
use signature::Signer;
use std::fs;
use std::path::Path;

pub struct DeviceKey {
    signing_key: SigningKey<MlDsa65>,
}

/// Minimal DER TLV reader (definite-length form only, which is all
/// OpenSSL emits for these structures). Returns (tag, value, bytes_consumed).
fn read_tlv(buf: &[u8]) -> (u8, &[u8], usize) {
    let tag = buf[0];
    let mut i = 1usize;
    let len: usize;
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

impl DeviceKey {
    pub fn load_from_pkcs8_pem(path: &Path) -> Result<Self, String> {
        let pem_str = fs::read_to_string(path).map_err(|e| format!("reading {path:?}: {e}"))?;
        let parsed = pem::parse(&pem_str).map_err(|e| format!("parsing PEM: {e}"))?;
        let der_bytes = parsed.contents();

        // PKCS8 PrivateKeyInfo ::= SEQUENCE { version INTEGER,
        //   algorithm AlgorithmIdentifier, privateKey OCTET STRING }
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

        let seed: ml_dsa::B32 = seed_bytes
            .try_into()
            .map_err(|_| "seed is not 32 bytes".to_string())?;
        Ok(DeviceKey {
            signing_key: SigningKey::<MlDsa65>::from_seed(&seed),
        })
    }

    pub fn sign(&self, message: &[u8]) -> Vec<u8> {
        self.signing_key.sign(message).encode().to_vec()
    }

    pub fn verifying_key(&self) -> VerifyingKey<MlDsa65> {
        self.signing_key.verifying_key()
    }
}
