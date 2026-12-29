//! Zero-knowledge Account Key Vault, WebAuthn PRF KEK derivation, and 256-bit offline Recovery Key.
//!
//! Architecture:
//! - Each account generates one 256-bit CSPRNG Account Master Key (`AMK`) on its first device.
//! - The `AMK` is wrapped independently for:
//!   1. **WebAuthn PRF Passkey** (automatic 1-click hardware unlock on Touch ID, Face ID, Windows Hello, FIDO2)
//!   2. **Offline 256-bit Recovery Key** (Crockford Base32 with 16-bit SHA-256 checksum, Signal/WhatsApp style)
//! - Every derivation and AEAD Additional Authenticated Data (AAD) is strictly domain-separated by
//!   length-prefixed `(origin, account_id)` so official clients connecting to self-hosted servers
//!   can never leak or cross-replay keys between servers.

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::CryptoError;

const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const VAULT_BLOB_VERSION: u8 = 1;
const MAX_VAULT_BLOB_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VaultKeyMode {
    Prf,
    Recovery,
}

impl VaultKeyMode {
    fn tag(self) -> &'static str {
        match self {
            VaultKeyMode::Prf => "prf",
            VaultKeyMode::Recovery => "recovery",
        }
    }
}

/// Opaque AES-256-GCM sealed payload (safe to store on untrusted Home or self-hosted servers).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SealedBlob {
    pub v: u8,
    pub iv_b64: String,
    pub ct_b64: String,
}

/// Constant-time slice equality for MAC/checksum checks.
pub(crate) fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Fill a buffer using the platform CSPRNG (OS entropy on native, `crypto.getRandomValues` in WASM).
pub(crate) fn random_bytes<const N: usize>() -> Result<[u8; N], CryptoError> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| CryptoError::Rng(format!("csprng failed: {e}")))?;
    Ok(buf)
}

fn validate_scope_inputs<'a>(
    origin: &'a str,
    account_id: &'a str,
) -> Result<(String, &'a str), CryptoError> {
    let clean_origin = normalize_origin(origin);
    let clean_account = account_id.trim();
    if clean_origin.is_empty() || clean_origin.len() > 256 {
        return Err(CryptoError::InvalidInput("vault origin must be 1..=256 bytes"));
    }
    if clean_account.is_empty() || clean_account.len() > 128 {
        return Err(CryptoError::InvalidInput("vault account_id must be 1..=128 bytes"));
    }
    Ok((clean_origin, clean_account))
}

fn normalize_origin(origin: &str) -> String {
    let lower = origin.trim().to_lowercase();
    let trimmed = lower.trim_end_matches('/');
    if let Some((scheme, rest)) = trimmed.split_once("://") {
        let authority = rest.split('/').next().unwrap_or(rest);
        let stripped = match scheme {
            "https" => authority.strip_suffix(":443").unwrap_or(authority),
            "http" => authority.strip_suffix(":80").unwrap_or(authority),
            _ => authority,
        };
        return format!("{scheme}://{stripped}");
    }
    trimmed.to_string()
}

fn len_prefix_domain(label: &str, parts: &[&str]) -> Vec<u8> {
    let mut out = Vec::with_capacity(64);
    out.extend_from_slice(label.as_bytes());
    for part in parts {
        out.push(b':');
        out.extend_from_slice(part.len().to_string().as_bytes());
        out.push(b':');
        out.extend_from_slice(part.as_bytes());
    }
    out
}

/// Generate a fresh 256-bit CSPRNG Account Master Key (`AMK`).
pub fn generate_amk() -> Result<Zeroizing<[u8; 32]>, CryptoError> {
    Ok(Zeroizing::new(random_bytes::<32>()?))
}

/// Deterministic 32-byte WebAuthn `prf.eval.first` input bound strictly to `(origin, account_id)`.
pub fn prf_eval_salt(origin: &str, account_id: &str) -> Result<[u8; 32], CryptoError> {
    let (clean_origin, clean_account) = validate_scope_inputs(origin, account_id)?;
    let domain = len_prefix_domain("rooftop-vault-prf-v1", &[&clean_origin, clean_account]);
    let digest = Sha256::digest(&domain);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Ok(out)
}

fn recovery_checksum(raw: &[u8; 32]) -> [u8; 2] {
    let mut hasher = Sha256::new();
    hasher.update(b"rooftop-recovery-checksum-v1:");
    hasher.update(raw);
    let digest = hasher.finalize();
    [digest[0], digest[1]]
}

/// Format a 256-bit recovery key as 11 groups of 5 Crockford Base32 characters (with 16-bit SHA-256 checksum).
pub fn format_recovery_key(raw: &[u8; 32]) -> String {
    let mut payload = Zeroizing::new([0u8; 34]);
    payload[..32].copy_from_slice(raw);
    let chk = recovery_checksum(raw);
    payload[32] = chk[0];
    payload[33] = chk[1];

    let mut chars = Vec::with_capacity(55);
    let mut acc: u32 = 0;
    let mut bits: u8 = 0;
    for &byte in payload.iter() {
        acc = (acc << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let idx = ((acc >> bits) & 0x1f) as usize;
            chars.push(CROCKFORD[idx] as char);
        }
    }
    if bits > 0 {
        let idx = ((acc << (5 - bits)) & 0x1f) as usize;
        chars.push(CROCKFORD[idx] as char);
    }
    debug_assert_eq!(chars.len(), 55);

    let mut formatted = String::with_capacity(65);
    for (i, ch) in chars.into_iter().enumerate() {
        if i > 0 && i % 5 == 0 {
            formatted.push('-');
        }
        formatted.push(ch);
    }
    formatted
}

/// Generate a fresh CSPRNG 256-bit offline Recovery Key (human-readable Crockford Base32 with checksum).
pub fn generate_recovery_key() -> Result<String, CryptoError> {
    let raw = Zeroizing::new(random_bytes::<32>()?);
    Ok(format_recovery_key(&raw))
}

fn decode_crockford_char(c: char) -> Option<u8> {
    match c.to_ascii_uppercase() {
        '0' | 'O' => Some(0),
        '1' | 'I' | 'L' => Some(1),
        '2' => Some(2),
        '3' => Some(3),
        '4' => Some(4),
        '5' => Some(5),
        '6' => Some(6),
        '7' => Some(7),
        '8' => Some(8),
        '9' => Some(9),
        'A' => Some(10),
        'B' => Some(11),
        'C' => Some(12),
        'D' => Some(13),
        'E' => Some(14),
        'F' => Some(15),
        'G' => Some(16),
        'H' => Some(17),
        'J' => Some(18),
        'K' => Some(19),
        'M' => Some(20),
        'N' => Some(21),
        'P' => Some(22),
        'Q' => Some(23),
        'R' => Some(24),
        'S' => Some(25),
        'T' => Some(26),
        'V' => Some(27),
        'W' => Some(28),
        'X' => Some(29),
        'Y' => Some(30),
        'Z' => Some(31),
        _ => None,
    }
}

/// Parse and checksum-verify a human-entered Recovery Key back into its raw 32-byte secret.
pub fn parse_recovery_key(input: &str) -> Result<Zeroizing<[u8; 32]>, CryptoError> {
    let mut vals = Vec::with_capacity(55);
    for ch in input.chars() {
        if ch == '-' || ch.is_ascii_whitespace() {
            continue;
        }
        let v = decode_crockford_char(ch)
            .ok_or(CryptoError::InvalidInput("invalid character in recovery key"))?;
        vals.push(v);
    }
    if vals.len() != 55 {
        return Err(CryptoError::InvalidInput("recovery key must contain 55 Crockford characters"));
    }

    let mut payload = Zeroizing::new([0u8; 34]);
    let mut out_idx = 0usize;
    let mut acc: u32 = 0;
    let mut bits: u8 = 0;
    for v in vals {
        acc = (acc << 5) | u32::from(v);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            if out_idx < 34 {
                payload[out_idx] = ((acc >> bits) & 0xff) as u8;
                out_idx += 1;
            }
        }
    }
    // Reject non-zero trailing pad bits (275 - 272 = 3 bits) so malformed encodings are rejected.
    if bits != 3 || (acc & 0x07) != 0 || out_idx != 34 {
        return Err(CryptoError::InvalidInput("malformed recovery key padding"));
    }

    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&payload[..32]);
    let expected = recovery_checksum(&key);
    if !ct_eq(&payload[32..34], &expected) {
        return Err(CryptoError::InvalidInput("recovery key checksum mismatch"));
    }
    Ok(key)
}

/// Derive a 32-byte AES-256-GCM Key Encryption Key (KEK) from either WebAuthn PRF output or Recovery Key.
pub fn derive_vault_kek(
    origin: &str,
    account_id: &str,
    mode: VaultKeyMode,
    secret: &[u8],
) -> Result<Zeroizing<[u8; 32]>, CryptoError> {
    let (clean_origin, clean_account) = validate_scope_inputs(origin, account_id)?;
    if secret.len() < 32 {
        return Err(CryptoError::InvalidInput("vault secret must be at least 32 bytes"));
    }
    let hk = Hkdf::<Sha256>::new(Some(b"rooftop-vault-kek-v1"), secret);
    let info = len_prefix_domain("kek", &[mode.tag(), &clean_origin, clean_account]);
    let mut okm = Zeroizing::new([0u8; 32]);
    hk.expand(&info, &mut *okm)
        .map_err(|_| CryptoError::Codec("hkdf expand failed".into()))?;
    Ok(okm)
}

/// Wrap the 32-byte Account Master Key (`AMK`) under a WebAuthn PRF secret or parsed Recovery Key.
pub fn wrap_amk(
    origin: &str,
    account_id: &str,
    mode: VaultKeyMode,
    secret: &[u8],
    amk: &[u8; 32],
) -> Result<SealedBlob, CryptoError> {
    let (clean_origin, clean_account) = validate_scope_inputs(origin, account_id)?;
    let kek = derive_vault_kek(&clean_origin, clean_account, mode, secret)?;
    let iv = random_bytes::<12>()?;
    let aad = len_prefix_domain("rooftop-amk-wrap-v1", &[mode.tag(), &clean_origin, clean_account]);
    let cipher = Aes256Gcm::new_from_slice(&*kek)
        .map_err(|_| CryptoError::Codec("aes-256-gcm key init failed".into()))?;
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: amk.as_slice(),
                aad: &aad,
            },
        )
        .map_err(|_| CryptoError::Codec("amk wrap encryption failed".into()))?;
    Ok(SealedBlob {
        v: VAULT_BLOB_VERSION,
        iv_b64: B64.encode(iv),
        ct_b64: B64.encode(ct),
    })
}

/// Unwrap the 32-byte Account Master Key (`AMK`) from a sealed vault blob.
pub fn unwrap_amk(
    origin: &str,
    account_id: &str,
    mode: VaultKeyMode,
    secret: &[u8],
    blob: &SealedBlob,
) -> Result<Zeroizing<[u8; 32]>, CryptoError> {
    if blob.v != VAULT_BLOB_VERSION {
        return Err(CryptoError::InvalidInput("unsupported vault blob version"));
    }
    let (clean_origin, clean_account) = validate_scope_inputs(origin, account_id)?;
    let iv = B64
        .decode(&blob.iv_b64)
        .map_err(|e| CryptoError::Base64(e.to_string()))?;
    if iv.len() != 12 {
        return Err(CryptoError::InvalidInput("vault iv must be 12 bytes"));
    }
    let ct = B64
        .decode(&blob.ct_b64)
        .map_err(|e| CryptoError::Base64(e.to_string()))?;
    if ct.len() > 1024 {
        return Err(CryptoError::PayloadTooLarge);
    }
    let kek = derive_vault_kek(&clean_origin, clean_account, mode, secret)?;
    let aad = len_prefix_domain("rooftop-amk-wrap-v1", &[mode.tag(), &clean_origin, clean_account]);
    let cipher = Aes256Gcm::new_from_slice(&*kek)
        .map_err(|_| CryptoError::Codec("aes-256-gcm key init failed".into()))?;
    let pt = Zeroizing::new(
        cipher
            .decrypt(
                Nonce::from_slice(&iv),
                Payload {
                    msg: &ct,
                    aad: &aad,
                },
            )
            .map_err(|_| CryptoError::DecryptionFailed)?,
    );
    if pt.len() != 32 {
        return Err(CryptoError::DecryptionFailed);
    }
    let mut amk = Zeroizing::new([0u8; 32]);
    amk.copy_from_slice(&pt);
    Ok(amk)
}

fn derive_amk_subkey(
    origin: &str,
    account_id: &str,
    purpose: &str,
    amk: &[u8; 32],
) -> Result<Zeroizing<[u8; 32]>, CryptoError> {
    let (clean_origin, clean_account) = validate_scope_inputs(origin, account_id)?;
    let clean_purpose = purpose.trim();
    if clean_purpose.is_empty() || clean_purpose.len() > 64 {
        return Err(CryptoError::InvalidInput("vault blob purpose must be 1..=64 bytes"));
    }
    let hk = Hkdf::<Sha256>::new(Some(b"rooftop-amk-subkey-v1"), amk);
    let info = len_prefix_domain("subkey", &[clean_purpose, &clean_origin, clean_account]);
    let mut okm = Zeroizing::new([0u8; 32]);
    hk.expand(&info, &mut *okm)
        .map_err(|_| CryptoError::Codec("hkdf expand failed".into()))?;
    Ok(okm)
}

/// Seal an arbitrary private user blob (e.g. encrypted epoch keyring or local MLS storage snapshot) under `AMK`.
pub fn seal_vault_blob(
    origin: &str,
    account_id: &str,
    purpose: &str,
    amk: &[u8; 32],
    plaintext: &[u8],
) -> Result<SealedBlob, CryptoError> {
    if plaintext.len() > MAX_VAULT_BLOB_BYTES {
        return Err(CryptoError::PayloadTooLarge);
    }
    let (clean_origin, clean_account) = validate_scope_inputs(origin, account_id)?;
    let subkey = derive_amk_subkey(&clean_origin, clean_account, purpose, amk)?;
    let iv = random_bytes::<12>()?;
    let aad = len_prefix_domain(
        "rooftop-vault-blob-v1",
        &[purpose.trim(), &clean_origin, clean_account],
    );
    let cipher = Aes256Gcm::new_from_slice(&*subkey)
        .map_err(|_| CryptoError::Codec("aes-256-gcm key init failed".into()))?;
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| CryptoError::Codec("vault blob encryption failed".into()))?;
    Ok(SealedBlob {
        v: VAULT_BLOB_VERSION,
        iv_b64: B64.encode(iv),
        ct_b64: B64.encode(ct),
    })
}

/// Open a sealed user blob encrypted under `AMK`.
pub fn open_vault_blob(
    origin: &str,
    account_id: &str,
    purpose: &str,
    amk: &[u8; 32],
    blob: &SealedBlob,
) -> Result<Vec<u8>, CryptoError> {
    if blob.v != VAULT_BLOB_VERSION {
        return Err(CryptoError::InvalidInput("unsupported vault blob version"));
    }
    let (clean_origin, clean_account) = validate_scope_inputs(origin, account_id)?;
    let iv = B64
        .decode(&blob.iv_b64)
        .map_err(|e| CryptoError::Base64(e.to_string()))?;
    if iv.len() != 12 {
        return Err(CryptoError::InvalidInput("vault iv must be 12 bytes"));
    }
    let ct = B64
        .decode(&blob.ct_b64)
        .map_err(|e| CryptoError::Base64(e.to_string()))?;
    if ct.len() > MAX_VAULT_BLOB_BYTES + 64 {
        return Err(CryptoError::PayloadTooLarge);
    }
    let subkey = derive_amk_subkey(&clean_origin, clean_account, purpose, amk)?;
    let aad = len_prefix_domain(
        "rooftop-vault-blob-v1",
        &[purpose.trim(), &clean_origin, clean_account],
    );
    let cipher = Aes256Gcm::new_from_slice(&*subkey)
        .map_err(|_| CryptoError::Codec("aes-256-gcm key init failed".into()))?;
    cipher
        .decrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: &ct,
                aad: &aad,
            },
        )
        .map_err(|_| CryptoError::DecryptionFailed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_key_roundtrip_normalizes_ambiguous_chars_and_detects_typos() {
        let fixed_raw = [0x5Au8; 32];
        let key = format_recovery_key(&fixed_raw);
        assert_eq!(key.split('-').count(), 11);
        let parsed = parse_recovery_key(&key).unwrap();
        assert_eq!(*parsed, fixed_raw);
        assert_eq!(format_recovery_key(&parsed), key);
        assert_eq!(generate_recovery_key().unwrap().split('-').count(), 11);

        // Lowercase, spaces, and Crockford lookalikes (o->0, i/l->1) decode identically
        let messy = key
            .to_ascii_lowercase()
            .replace('-', " ")
            .replace('0', "o")
            .replace('1', "l");
        assert_eq!(*parse_recovery_key(&messy).unwrap(), *parsed);

        // Single character typo is deterministically rejected by the 16-bit SHA-256 checksum
        let mut bytes = key.into_bytes();
        bytes[0] = if bytes[0] == b'2' { b'3' } else { b'2' };
        let typo = String::from_utf8(bytes).unwrap();
        assert!(parse_recovery_key(&typo).is_err());
    }

    #[test]
    fn vault_wraps_amk_with_origin_and_account_isolation() {
        let amk = generate_amk().unwrap();
        let rec_str = generate_recovery_key().unwrap();
        let rec_bytes = parse_recovery_key(&rec_str).unwrap();
        let prf_out = random_bytes::<32>().unwrap();

        let wrapped_rec = wrap_amk(
            "https://rooftop.gg/",
            "a-1",
            VaultKeyMode::Recovery,
            &*rec_bytes,
            &amk,
        )
        .unwrap();
        let wrapped_prf = wrap_amk(
            "https://ROOFTOP.GG",
            "a-1",
            VaultKeyMode::Prf,
            &prf_out,
            &amk,
        )
        .unwrap();

        assert_eq!(
            *unwrap_amk(
                "https://rooftop.gg",
                "a-1",
                VaultKeyMode::Recovery,
                &*rec_bytes,
                &wrapped_rec,
            )
            .unwrap(),
            *amk
        );
        assert_eq!(
            *unwrap_amk(
                "https://rooftop.gg",
                "a-1",
                VaultKeyMode::Prf,
                &prf_out,
                &wrapped_prf,
            )
            .unwrap(),
            *amk
        );

        // Cross-origin, cross-account, and cross-mode replay MUST fail
        assert!(matches!(
            unwrap_amk(
                "https://selfhost.example",
                "a-1",
                VaultKeyMode::Recovery,
                &*rec_bytes,
                &wrapped_rec,
            ),
            Err(CryptoError::DecryptionFailed)
        ));
        assert!(matches!(
            unwrap_amk(
                "https://rooftop.gg",
                "a-2",
                VaultKeyMode::Recovery,
                &*rec_bytes,
                &wrapped_rec,
            ),
            Err(CryptoError::DecryptionFailed)
        ));
        assert!(matches!(
            unwrap_amk(
                "https://rooftop.gg",
                "a-1",
                VaultKeyMode::Prf,
                &*rec_bytes,
                &wrapped_rec,
            ),
            Err(CryptoError::DecryptionFailed)
        ));

        // Purpose-separated blob sealing
        let payload = br#"{"epochs":{"dm:a-1:a-2":{"0":"AAAA"}}}"#;
        let sealed = seal_vault_blob("https://rooftop.gg", "a-1", "keyring-v1", &amk, payload).unwrap();
        assert_eq!(
            open_vault_blob("https://rooftop.gg", "a-1", "keyring-v1", &amk, &sealed).unwrap(),
            payload
        );
        assert!(matches!(
            open_vault_blob("https://rooftop.gg", "a-1", "mls-state-v1", &amk, &sealed),
            Err(CryptoError::DecryptionFailed)
        ));
    }

    #[test]
    fn prf_eval_salt_is_collision_free_across_origin_and_account() {
        let s1 = prf_eval_salt("https://h:8080", "r").unwrap();
        let s2 = prf_eval_salt("https://h", "8080:r").unwrap();
        assert_ne!(s1, s2);
    }
}
