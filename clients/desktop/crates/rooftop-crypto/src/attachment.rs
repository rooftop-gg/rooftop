//! Client-side AES-256-GCM attachment encryption with key-committing SHA-256 integrity verification.
//!
//! Callers prepare attachment bytes locally (including EXIF/metadata stripping on image uploads)
//! and pass them to [`encrypt_attachment`], which encrypts with a fresh random 256-bit AES-256-GCM
//! key + 96-bit IV and computes a key-committing digest `SHA-256("rooftop-att-commit-v1:" || key || iv || ct)`
//! so no insider sender can craft a ciphertext that decrypts validly under two distinct keys with
//! the same `sha256_hex`. Callers upload the ciphertext as an opaque `application/octet-stream` blob
//! and embed `{ key_b64, iv_b64, sha256_hex, plaintext_size }` inside the encrypted MLS message payload.

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::{
    CryptoError,
    vault::{ct_eq, random_bytes},
};

const ATTACHMENT_AAD: &[u8] = b"rooftop-attachment-v1";

/// Maximum attachment plaintext size accepted (100 MiB, matching server upload caps).
pub const MAX_ATTACHMENT_BYTES: usize = 100 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EncryptedAttachmentMeta {
    pub key_b64: String,
    pub iv_b64: String,
    pub sha256_hex: String,
    pub plaintext_size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptedAttachment {
    pub ciphertext: Vec<u8>,
    pub meta: EncryptedAttachmentMeta,
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn decode_hex_32(hex: &str) -> Result<[u8; 32], CryptoError> {
    let trimmed = hex.trim();
    if trimmed.len() != 64 {
        return Err(CryptoError::InvalidInput("sha256_hex must be 64 hex chars"));
    }
    let mut out = [0u8; 32];
    let bytes = trimmed.as_bytes();
    for i in 0..32 {
        let hi = hex_nibble(bytes[i * 2])?;
        let lo = hex_nibble(bytes[i * 2 + 1])?;
        out[i] = (hi << 4) | lo;
    }
    Ok(out)
}

fn hex_nibble(b: u8) -> Result<u8, CryptoError> {
    match b {
        b'0'..=b'9' => Ok(b - b'0'),
        b'a'..=b'f' => Ok(b - b'a' + 10),
        b'A'..=b'F' => Ok(b - b'A' + 10),
        _ => Err(CryptoError::InvalidInput("invalid hex character in sha256_hex")),
    }
}

fn attachment_commitment(key: &[u8; 32], iv: &[u8; 12], ciphertext: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"rooftop-att-commit-v1:");
    h.update(key);
    h.update(iv);
    h.update(ciphertext);
    h.finalize().into()
}

/// Encrypt attachment bytes locally using a fresh CSPRNG 256-bit key and 96-bit nonce (AES-256-GCM)
/// with a key-committing SHA-256 digest over `(key, iv, ciphertext)`.
pub fn encrypt_attachment(plaintext: &[u8]) -> Result<EncryptedAttachment, CryptoError> {
    if plaintext.is_empty() {
        return Err(CryptoError::InvalidInput("attachment plaintext cannot be empty"));
    }
    if plaintext.len() > MAX_ATTACHMENT_BYTES {
        return Err(CryptoError::PayloadTooLarge);
    }
    let key = Zeroizing::new(random_bytes::<32>()?);
    let iv = random_bytes::<12>()?;
    let cipher = Aes256Gcm::new_from_slice(&*key)
        .map_err(|_| CryptoError::Codec("aes-256-gcm key init failed".into()))?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: plaintext,
                aad: ATTACHMENT_AAD,
            },
        )
        .map_err(|_| CryptoError::Codec("attachment encryption failed".into()))?;
    let digest = attachment_commitment(&key, &iv, &ciphertext);
    Ok(EncryptedAttachment {
        ciphertext,
        meta: EncryptedAttachmentMeta {
            key_b64: B64.encode(&*key),
            iv_b64: B64.encode(iv),
            sha256_hex: hex_encode(&digest),
            plaintext_size: plaintext.len() as u64,
        },
    })
}

/// Verify key-committing SHA-256 integrity (`key || iv || ct`) of an opaque attachment blob and decrypt with AES-256-GCM.
pub fn decrypt_attachment(
    ciphertext: &[u8],
    key_b64: &str,
    iv_b64: &str,
    expected_sha256_hex: &str,
) -> Result<Vec<u8>, CryptoError> {
    if ciphertext.len() < 17 {
        return Err(CryptoError::DecryptionFailed);
    }
    if ciphertext.len() > MAX_ATTACHMENT_BYTES + 16 {
        return Err(CryptoError::PayloadTooLarge);
    }
    let expected_hash = decode_hex_32(expected_sha256_hex)?;
    let key_vec = Zeroizing::new(
        B64.decode(key_b64)
            .map_err(|e| CryptoError::Base64(e.to_string()))?,
    );
    let key: Zeroizing<[u8; 32]> = Zeroizing::new(
        key_vec
            .as_slice()
            .try_into()
            .map_err(|_| CryptoError::InvalidInput("attachment key must be 32 bytes"))?,
    );
    let iv_vec = B64
        .decode(iv_b64)
        .map_err(|e| CryptoError::Base64(e.to_string()))?;
    let iv: [u8; 12] = iv_vec
        .try_into()
        .map_err(|_| CryptoError::InvalidInput("attachment iv must be 12 bytes"))?;
    let actual_hash = attachment_commitment(&key, &iv, ciphertext);
    if !ct_eq(&actual_hash, &expected_hash) {
        return Err(CryptoError::DecryptionFailed);
    }
    let cipher = Aes256Gcm::new_from_slice(&*key)
        .map_err(|_| CryptoError::Codec("aes-256-gcm key init failed".into()))?;
    cipher
        .decrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: ciphertext,
                aad: ATTACHMENT_AAD,
            },
        )
        .map_err(|_| CryptoError::DecryptionFailed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_encrypt_decrypt_and_tamper_rejection() {
        let original = b"\x89PNG\r\n\x1a\nfake-image-payload-bytes-1234567890";
        let enc = encrypt_attachment(original).unwrap();
        assert_ne!(enc.ciphertext.as_slice(), original.as_slice());
        assert_eq!(enc.meta.plaintext_size, original.len() as u64);
        assert_eq!(enc.meta.sha256_hex.len(), 64);

        let dec = decrypt_attachment(
            &enc.ciphertext,
            &enc.meta.key_b64,
            &enc.meta.iv_b64,
            &enc.meta.sha256_hex,
        )
        .unwrap();
        assert_eq!(dec, original);

        // Flip 1 ciphertext bit -> SHA-256 integrity check rejects immediately
        let mut tampered = enc.ciphertext.clone();
        tampered[0] ^= 0x01;
        assert!(matches!(
            decrypt_attachment(
                &tampered,
                &enc.meta.key_b64,
                &enc.meta.iv_b64,
                &enc.meta.sha256_hex,
            ),
            Err(CryptoError::DecryptionFailed)
        ));

        // Wrong key with matching ciphertext hash -> AES-GCM tag rejects
        let enc2 = encrypt_attachment(original).unwrap();
        assert!(matches!(
            decrypt_attachment(
                &enc.ciphertext,
                &enc2.meta.key_b64,
                &enc.meta.iv_b64,
                &enc.meta.sha256_hex,
            ),
            Err(CryptoError::DecryptionFailed)
        ));
    }
}
