//! Rooftop Key Transparency (`rooftop-kt-v1`) cryptographic verifier.
//!
//! Pure-Rust RFC 6962 / RFC 9162 Merkle Tree inclusion & consistency proof verifier
//! paired with Ed25519 Signed Tree Head (`STH`) signature verification, shared identically
//! between native desktop clients (`rooftop-native`) and Web/Mobile WebViews (WebAssembly).

use std::collections::BTreeMap;

use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::OpenMlsProvider as _;
use openmls_traits::crypto::OpenMlsCrypto as _;
use openmls_traits::types::SignatureScheme;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::CryptoError;

/// Maximum proof depth supported (2^64 leaves -> 64 hashes max; cap strictly at 64).
const MAX_MERKLE_PROOF_LEN: usize = 64;
/// Maximum leaves returned in one owner proof bundle.
const MAX_OWNER_LEAVES: usize = 512;

/// Signed Tree Head emitted by a Rooftop Home/Place Key Transparency server.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KtSignedTreeHead {
    pub v: u8,
    pub origin: String,
    pub tree_size: u64,
    pub root_hash_hex: String,
    pub timestamp: u64,
    pub kt_pub_b64: String,
    pub sig_b64: String,
}

/// One append-only device identity event committed into the Key Transparency Merkle tree.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KtLogLeaf {
    pub leaf_index: u64,
    pub ts: u64,
    pub owner_id: String,
    pub device_id: String,
    /// `"publish"` or `"revoke"`.
    pub event: String,
    /// Base64 Ed25519 MLS identity public key (empty on `"revoke"`).
    pub identity_pub: String,
    pub leaf_hash_hex: String,
    /// RFC 6962 Merkle audit path (hex-encoded 32-byte hashes) proving inclusion in `sth.root_hash_hex`.
    pub inclusion_proof: Vec<String>,
}

/// Complete server proof bundle for verifying one account's device history and log consistency.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KtProofBundle {
    pub owner_id: String,
    pub sth: KtSignedTreeHead,
    #[serde(default)]
    pub from_tree_size: Option<u64>,
    #[serde(default)]
    pub consistency_proof: Vec<String>,
    #[serde(default)]
    pub leaves: Vec<KtLogLeaf>,
}

/// Locally pinned Key Transparency checkpoint stored by a client per server origin.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KtCheckpoint {
    pub kt_pub_b64: String,
    pub tree_size: u64,
    pub root_hash_hex: String,
    #[serde(default)]
    pub timestamp: u64,
}

/// Output of verifying a `KtProofBundle` against an expected origin and optional previous checkpoint.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KtVerifiedResult {
    pub owner_id: String,
    pub checkpoint: KtCheckpoint,
    /// Active `(device_id -> identity_pub)` map derived strictly from verified Merkle leaves.
    pub active_devices: BTreeMap<String, String>,
    pub leaf_count: usize,
    pub consistency_verified: bool,
}

/// Normalize server origin identically to `shared/e2ee.ts` & `rooftop-core/src/e2ee.rs`.
pub fn normalize_kt_origin(origin: &str) -> String {
    let trimmed = origin.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let Some((scheme_raw, rest)) = with_scheme.split_once("://") else {
        return String::new();
    };
    let scheme = scheme_raw.to_ascii_lowercase();
    let authority = rest.split('/').next().unwrap_or("");
    let authority = authority.split('?').next().unwrap_or("");
    let authority = authority.split('#').next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("").to_ascii_lowercase();
    if host_port.is_empty() {
        return String::new();
    }
    let clean = if scheme == "https" {
        host_port.strip_suffix(":443").unwrap_or(&host_port)
    } else if scheme == "http" {
        host_port.strip_suffix(":80").unwrap_or(&host_port)
    } else {
        host_port.as_str()
    };
    format!("{scheme}://{clean}")
}

/// Canonical length-prefixed leaf preimage hashed with RFC 6962 `0x00` domain prefix.
pub fn kt_leaf_preimage(
    origin: &str,
    leaf_index: u64,
    ts: u64,
    event: &str,
    owner_id: &str,
    device_id: &str,
    identity_pub: &str,
) -> Vec<u8> {
    let norm = normalize_kt_origin(origin);
    format!(
        "rooftop-kt-leaf-v1:{}:{}:{}:{}:{}:{}:{}:{}:{}:{}:{}",
        norm.len(),
        norm,
        leaf_index,
        ts,
        event,
        owner_id.len(),
        owner_id,
        device_id.len(),
        device_id,
        identity_pub.len(),
        identity_pub
    )
    .into_bytes()
}

/// Canonical STH transcript signed by the server's Ed25519 Key Transparency signing key.
pub fn kt_sth_transcript(origin: &str, tree_size: u64, timestamp: u64, root_hash_hex: &str) -> Vec<u8> {
    let norm = normalize_kt_origin(origin);
    format!(
        "rooftop-kt-sth-v1:{}:{}:{}:{}:{}",
        norm.len(),
        norm,
        tree_size,
        timestamp,
        root_hash_hex.to_ascii_lowercase()
    )
    .into_bytes()
}

/// RFC 6962 empty tree hash: `SHA-256("")`.
pub fn merkle_empty_hash() -> [u8; 32] {
    Sha256::digest([]).into()
}

/// RFC 6962 leaf hash: `SHA-256(0x00 || data)`.
pub fn merkle_leaf_hash(data: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update([0x00]);
    h.update(data);
    h.finalize().into()
}

/// RFC 6962 interior node hash: `SHA-256(0x01 || left || right)`.
pub fn merkle_node_hash(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update([0x01]);
    h.update(left);
    h.update(right);
    h.finalize().into()
}

pub fn encode_hex32(bytes: &[u8; 32]) -> String {
    let mut out = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn decode_hex32(hex: &str) -> Result<[u8; 32], CryptoError> {
    if hex.len() != 64 || !hex.is_ascii() {
        return Err(CryptoError::InvalidInput("merkle hash must be 64 hex chars"));
    }
    let mut out = [0u8; 32];
    let b = hex.as_bytes();
    for i in 0..32 {
        let hi = from_hex_nibble(b[2 * i])?;
        let lo = from_hex_nibble(b[2 * i + 1])?;
        out[i] = (hi << 4) | lo;
    }
    Ok(out)
}

fn from_hex_nibble(c: u8) -> Result<u8, CryptoError> {
    match c {
        b'0'..=b'9' => Ok(c - b'0'),
        b'a'..=b'f' => Ok(c - b'a' + 10),
        b'A'..=b'F' => Ok(c - b'A' + 10),
        _ => Err(CryptoError::InvalidInput("invalid hex char in merkle hash")),
    }
}

/// Verify an RFC 6962 / RFC 9162 §2.1.3.2 Merkle inclusion proof.
pub fn verify_inclusion_proof(
    leaf_index: u64,
    tree_size: u64,
    leaf_hash: &[u8; 32],
    root_hash: &[u8; 32],
    audit_path: &[[u8; 32]],
) -> bool {
    if tree_size == 0 || leaf_index >= tree_size || audit_path.len() > MAX_MERKLE_PROOF_LEN {
        return false;
    }
    let mut fn_ = leaf_index;
    let mut sn = tree_size - 1;
    let mut r = *leaf_hash;
    for p in audit_path {
        if sn == 0 {
            return false;
        }
        if (fn_ & 1) == 1 || fn_ == sn {
            r = merkle_node_hash(p, &r);
            while fn_ != 0 && (fn_ & 1) == 0 {
                fn_ >>= 1;
                sn >>= 1;
            }
        } else {
            r = merkle_node_hash(&r, p);
        }
        fn_ >>= 1;
        sn >>= 1;
    }
    sn == 0 && &r == root_hash
}

/// Verify an RFC 6962 / RFC 9162 §2.1.4.2 Merkle append-only consistency proof.
pub fn verify_consistency_proof(
    first_size: u64,
    second_size: u64,
    first_root: &[u8; 32],
    second_root: &[u8; 32],
    proof: &[[u8; 32]],
) -> bool {
    if first_size == 0 || first_size > second_size || proof.len() > MAX_MERKLE_PROOF_LEN {
        return false;
    }
    if first_size == second_size {
        return proof.is_empty() && first_root == second_root;
    }
    if proof.is_empty() {
        return false;
    }
    let mut node = first_size - 1;
    let mut last_node = second_size - 1;
    while (node & 1) == 1 {
        node >>= 1;
        last_node >>= 1;
    }
    let (mut fn_hash, mut sn_hash, start_idx) = if node != 0 {
        (proof[0], proof[0], 1usize)
    } else {
        (*first_root, *first_root, 0usize)
    };
    for c in &proof[start_idx..] {
        if last_node == 0 {
            return false;
        }
        if (node & 1) == 1 || node == last_node {
            fn_hash = merkle_node_hash(c, &fn_hash);
            sn_hash = merkle_node_hash(c, &sn_hash);
            while node != 0 && (node & 1) == 0 {
                node >>= 1;
                last_node >>= 1;
            }
        } else {
            sn_hash = merkle_node_hash(&sn_hash, c);
        }
        node >>= 1;
        last_node >>= 1;
    }
    last_node == 0 && &fn_hash == first_root && &sn_hash == second_root
}

/// Verify the Ed25519 signature and origin binding of a Key Transparency Signed Tree Head.
pub fn verify_sth(expected_origin: &str, sth: &KtSignedTreeHead) -> Result<[u8; 32], CryptoError> {
    if sth.v != 1 {
        return Err(CryptoError::InvalidInput("unsupported kt sth version"));
    }
    let norm_expected = normalize_kt_origin(expected_origin);
    let norm_sth = normalize_kt_origin(&sth.origin);
    if norm_expected.is_empty() || norm_expected != norm_sth {
        return Err(CryptoError::InvalidInput("kt sth origin mismatch"));
    }
    let root = decode_hex32(&sth.root_hash_hex)?;
    if sth.tree_size == 0 && root != merkle_empty_hash() {
        return Err(CryptoError::InvalidInput("empty kt tree must have empty root hash"));
    }
    let pub_bytes = B64
        .decode(&sth.kt_pub_b64)
        .map_err(|e| CryptoError::Base64(e.to_string()))?;
    if pub_bytes.len() != 32 {
        return Err(CryptoError::InvalidInput("kt ed25519 public key must be 32 bytes"));
    }
    let sig_bytes = B64
        .decode(&sth.sig_b64)
        .map_err(|e| CryptoError::Base64(e.to_string()))?;
    if sig_bytes.len() != 64 {
        return Err(CryptoError::InvalidInput("kt ed25519 signature must be 64 bytes"));
    }
    let transcript = kt_sth_transcript(&norm_expected, sth.tree_size, sth.timestamp, &sth.root_hash_hex);
    let provider = OpenMlsRustCrypto::default();
    provider
        .crypto()
        .verify_signature(SignatureScheme::ED25519, &transcript, &pub_bytes, &sig_bytes)
        .map_err(|_| CryptoError::DecryptionFailed)?;
    Ok(root)
}

/// Cryptographically verify a complete Key Transparency proof bundle:
/// 1. Verifies STH Ed25519 signature and server origin binding.
/// 2. Verifies pinned `kt_pub_b64` continuity (blocks silent KT signing key substitution).
/// 3. Verifies monotonic `tree_size` and RFC 6962 append-only consistency proof against `previous` checkpoint.
/// 4. Verifies every returned leaf's canonical preimage hash and RFC 6962 inclusion proof in `sth.root_hash_hex`.
/// 5. Replays verified leaves in ascending `leaf_index` order to produce the exact verified active device map.
pub fn verify_kt_proof_bundle(
    expected_origin: &str,
    expected_owner_id: &str,
    bundle: &KtProofBundle,
    previous: Option<&KtCheckpoint>,
) -> Result<KtVerifiedResult, CryptoError> {
    if bundle.owner_id != expected_owner_id {
        return Err(CryptoError::InvalidInput("kt proof owner_id mismatch"));
    }
    if bundle.leaves.len() > MAX_OWNER_LEAVES {
        return Err(CryptoError::PayloadTooLarge);
    }
    let norm_origin = normalize_kt_origin(expected_origin);
    let new_root = verify_sth(&norm_origin, &bundle.sth)?;

    let mut consistency_verified = false;
    if let Some(prev) = previous {
        if prev.kt_pub_b64 != bundle.sth.kt_pub_b64 {
            return Err(CryptoError::InvalidInput(
                "kt signing public key changed unexpectedly (possible MITM or server reset)",
            ));
        }
        if bundle.sth.tree_size < prev.tree_size {
            return Err(CryptoError::InvalidInput(
                "kt tree size shrank (log rollback detected)",
            ));
        }
        if prev.timestamp > 0 && bundle.sth.timestamp < prev.timestamp {
            return Err(CryptoError::InvalidInput(
                "kt sth timestamp rolled back (stale tree head replay detected)",
            ));
        }
        if prev.tree_size > 0 {
            let prev_root = decode_hex32(&prev.root_hash_hex)?;
            if bundle.sth.tree_size == prev.tree_size {
                if new_root != prev_root {
                    return Err(CryptoError::InvalidInput(
                        "kt root hash diverged at identical tree size (equivocation detected)",
                    ));
                }
                consistency_verified = true;
            } else {
                if bundle.from_tree_size != Some(prev.tree_size) {
                    return Err(CryptoError::InvalidInput(
                        "kt consistency proof missing matching from_tree_size",
                    ));
                }
                let mut proof_hashes = Vec::with_capacity(bundle.consistency_proof.len());
                for hex in &bundle.consistency_proof {
                    proof_hashes.push(decode_hex32(hex)?);
                }
                if !verify_consistency_proof(
                    prev.tree_size,
                    bundle.sth.tree_size,
                    &prev_root,
                    &new_root,
                    &proof_hashes,
                ) {
                    return Err(CryptoError::DecryptionFailed);
                }
                consistency_verified = true;
            }
        }
    }

    let mut ordered_leaves = bundle.leaves.clone();
    ordered_leaves.sort_by_key(|l| l.leaf_index);
    let mut prev_idx: Option<u64> = None;
    let mut active_devices: BTreeMap<String, String> = BTreeMap::new();

    for leaf in &ordered_leaves {
        if let Some(p) = prev_idx {
            if leaf.leaf_index <= p {
                return Err(CryptoError::InvalidInput("duplicate kt leaf_index"));
            }
        }
        prev_idx = Some(leaf.leaf_index);
        if leaf.owner_id != expected_owner_id {
            return Err(CryptoError::InvalidInput("kt leaf owner_id mismatch"));
        }
        if leaf.event != "publish" && leaf.event != "revoke" {
            return Err(CryptoError::InvalidInput("unknown kt leaf event"));
        }
        let preimage = kt_leaf_preimage(
            &norm_origin,
            leaf.leaf_index,
            leaf.ts,
            &leaf.event,
            &leaf.owner_id,
            &leaf.device_id,
            &leaf.identity_pub,
        );
        let computed = merkle_leaf_hash(&preimage);
        let declared = decode_hex32(&leaf.leaf_hash_hex)?;
        if computed != declared {
            return Err(CryptoError::DecryptionFailed);
        }
        let mut path = Vec::with_capacity(leaf.inclusion_proof.len());
        for hex in &leaf.inclusion_proof {
            path.push(decode_hex32(hex)?);
        }
        if !verify_inclusion_proof(
            leaf.leaf_index,
            bundle.sth.tree_size,
            &computed,
            &new_root,
            &path,
        ) {
            return Err(CryptoError::DecryptionFailed);
        }
        if leaf.event == "publish" {
            active_devices.insert(leaf.device_id.clone(), leaf.identity_pub.clone());
        } else {
            active_devices.remove(&leaf.device_id);
        }
    }

    Ok(KtVerifiedResult {
        owner_id: expected_owner_id.to_string(),
        checkpoint: KtCheckpoint {
            kt_pub_b64: bundle.sth.kt_pub_b64.clone(),
            tree_size: bundle.sth.tree_size,
            root_hash_hex: bundle.sth.root_hash_hex.to_ascii_lowercase(),
            timestamp: bundle.sth.timestamp,
        },
        active_devices,
        leaf_count: ordered_leaves.len(),
        consistency_verified,
    })
}

/// The devices an account had, with their keys, when `device_id` first published itself, from its verified leaves.
/// `None` when these leaves do not hold that device. The first check of an account takes this as its reference: the
/// server chooses when it answers, not where a leaf sits in the log.
///
/// The proof says each leaf is in the log, at its place, and unchanged. It does not say these are all the leaves of the
/// account: the server can leave some out, and it does past 512 events. A device it leaves out is unknown here until it
/// shows it, and one it wrote in the log before `device_id` passes for an older one.
pub fn devices_before(leaves: &[KtLogLeaf], device_id: &str) -> Option<BTreeMap<String, String>> {
    let mut ordered: Vec<&KtLogLeaf> = leaves.iter().collect();
    ordered.sort_by_key(|l| l.leaf_index);
    let mut devices = BTreeMap::new();
    for leaf in ordered {
        if leaf.event != "publish" {
            devices.remove(&leaf.device_id);
        } else if leaf.device_id == device_id {
            return Some(devices);
        } else {
            devices.insert(leaf.device_id.clone(), leaf.identity_pub.clone());
        }
    }
    None
}

/// What a conversation holds of a device, next to what the log says of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KtMember {
    /// The log has this key for it today.
    Current,
    /// The log had this key for it, and has another one now: the app was installed again.
    Replaced,
    /// The log had this key for it, and says it is gone.
    Revoked,
    /// The log never had this key for it.
    Unknown,
}

/// A phone changed or installed again stays in its conversations until someone takes it out: only a key the log never
/// had for that device was slipped in. `leaves` and `active` come from the same verified proof.
pub fn kt_member(
    leaves: &[KtLogLeaf],
    active: &BTreeMap<String, String>,
    device_id: &str,
    key: &str,
) -> KtMember {
    let now = active.get(device_id);
    if now.is_some_and(|k| k == key) {
        KtMember::Current
    } else if !leaves.iter().any(|l| l.event == "publish" && l.device_id == device_id && l.identity_pub == key) {
        KtMember::Unknown
    } else if now.is_some() {
        KtMember::Replaced
    } else {
        KtMember::Revoked
    }
}

/// A proof asked for: the checkpoint it starts from, and whether this device published itself again since.
#[derive(Debug)]
pub struct KtAsk {
    order: u64,
    from: Option<KtCheckpoint>,
    pub before_publishing_again: bool,
    /// Asked before the connection dropped. The app may have sent it since, before anything the new one asks.
    before_reconnecting: bool,
}

/// How long after « too many at once » the proofs are asked for again, then how far apart: the server counts them over
/// 10 seconds for all the devices of an account.
const RATE_LIMITED_FOR: std::time::Duration = std::time::Duration::from_secs(10);
const RATE_LIMITED_STEP: std::time::Duration = std::time::Duration::from_secs(1);

/// The proofs asked for on this connection and not answered yet, by account, in the order sent: the server answers in
/// that order, and says the size each proof starts from.
#[derive(Debug, Default)]
pub struct KtAsks {
    by_owner: std::collections::HashMap<String, std::collections::VecDeque<KtAsk>>,
    sent: u64,
    /// Those the server had no time for, to ask again one by one from `retry_at`.
    refused: std::collections::VecDeque<String>,
    retry_at: Option<std::time::Instant>,
}

impl KtAsks {
    pub fn sent(&mut self, owner_id: &str, from: Option<&KtCheckpoint>) {
        self.sent += 1;
        self.refused.retain(|owner| owner != owner_id);
        self.by_owner.entry(owner_id.to_string()).or_default().push_back(KtAsk {
            order: self.sent,
            from: from.filter(|c| c.tree_size > 0).cloned(),
            before_publishing_again: false,
            before_reconnecting: false,
        });
    }

    /// The server had too many questions at once: nothing is said of the account, the oldest question is to ask again.
    pub fn too_many(&mut self, now: std::time::Instant) -> Option<String> {
        let (at, owner, asks) = self
            .by_owner
            .iter_mut()
            .filter_map(|(owner, asks)| {
                let at = asks.iter().position(|ask| !ask.before_reconnecting)?;
                Some((asks[at].order, at, owner, asks))
            })
            .min_by_key(|(order, ..)| *order)
            .map(|(_, at, owner, asks)| (at, owner, asks))?;
        asks.remove(at);
        let owner = owner.clone();
        self.refused.push_back(owner.clone());
        self.retry_at = Some(now + RATE_LIMITED_FOR);
        Some(owner)
    }

    /// The next account to ask for again, when it is time.
    pub fn to_ask_again(&mut self, now: std::time::Instant) -> Option<String> {
        if self.retry_at.is_none_or(|at| now < at) {
            return None;
        }
        let owner = self.refused.pop_front()?;
        self.retry_at = Some(now + RATE_LIMITED_STEP);
        Some(owner)
    }

    pub fn is_to_ask_again(&self, owner_id: &str) -> bool {
        self.refused.iter().any(|owner| owner == owner_id)
    }

    /// What this proof answers. `None` when nothing was asked from that size.
    pub fn answered(&mut self, bundle: &KtProofBundle) -> Option<KtAsk> {
        let asks = self.by_owner.get_mut(&bundle.owner_id)?;
        let at = asks
            .iter()
            .position(|ask| ask.from.as_ref().map(|c| c.tree_size) == bundle.from_tree_size)?;
        asks.drain(..=at).next_back()
    }

    pub fn publishing_again(&mut self, owner_id: &str) {
        for ask in self.by_owner.get_mut(owner_id).into_iter().flatten() {
            ask.before_publishing_again = true;
        }
    }

    /// For an app that keeps what it could not send for the next connection. What the last one asked was either lost or
    /// sent again first: only one connection back can still be answered.
    pub fn reconnected(&mut self) {
        for asks in self.by_owner.values_mut() {
            asks.retain(|ask| !ask.before_reconnecting);
            for ask in asks {
                ask.before_reconnecting = true;
            }
        }
        self.refused.clear();
    }

    pub fn clear(&mut self) {
        self.by_owner.clear();
        self.refused.clear();
    }
}

/// Like `verify_kt_proof_bundle`, for the answer to `ask`. `None` when another account's proof moved `current` on while
/// this one was on its way, or when it was asked before the connection dropped: it holds from where it was asked, but
/// nothing in it is accepted and it must be asked again. That cannot go on for ever: the next one is asked from `current`.
pub fn verify_kt_answer(
    expected_origin: &str,
    bundle: &KtProofBundle,
    ask: Option<&KtAsk>,
    current: Option<&KtCheckpoint>,
) -> Result<Option<KtVerifiedResult>, CryptoError> {
    let overtaken = ask.filter(|ask| {
        // A log of another key, smaller, or different at the same size is never a matter of timing.
        let may_follow = current.is_none_or(|c| {
            bundle.sth.kt_pub_b64 == c.kt_pub_b64
                && (bundle.sth.tree_size > c.tree_size
                    || (bundle.sth.tree_size == c.tree_size
                        && bundle.sth.root_hash_hex.eq_ignore_ascii_case(&c.root_hash_hex)))
        });
        let moved_on = current.is_some_and(|c| {
            c.tree_size > 0
                && bundle.sth.tree_size > c.tree_size
                && bundle.from_tree_size != Some(c.tree_size)
        });
        may_follow && (ask.before_reconnecting || moved_on)
    });
    if let Some(ask) = overtaken {
        verify_kt_proof_bundle(expected_origin, &bundle.owner_id, bundle, ask.from.as_ref())?;
        return Ok(None);
    }
    verify_kt_proof_bundle(expected_origin, &bundle.owner_id, bundle, current).map(Some)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use openmls_basic_credential::SignatureKeyPair;
    use openmls_traits::signatures::Signer as _;

    fn largest_pow2_less_than(n: usize) -> usize {
        debug_assert!(n > 1);
        let mut k = 1usize;
        while (k << 1) < n {
            k <<= 1;
        }
        k
    }

    pub(crate) fn mth(leaves: &[[u8; 32]]) -> [u8; 32] {
        match leaves.len() {
            0 => merkle_empty_hash(),
            1 => leaves[0],
            n => {
                let k = largest_pow2_less_than(n);
                let l = mth(&leaves[..k]);
                let r = mth(&leaves[k..]);
                merkle_node_hash(&l, &r)
            }
        }
    }

    pub(crate) fn build_inclusion(m: usize, leaves: &[[u8; 32]]) -> Vec<[u8; 32]> {
        let n = leaves.len();
        if n <= 1 {
            return Vec::new();
        }
        let k = largest_pow2_less_than(n);
        if m < k {
            let mut p = build_inclusion(m, &leaves[..k]);
            p.push(mth(&leaves[k..]));
            p
        } else {
            let mut p = build_inclusion(m - k, &leaves[k..]);
            p.push(mth(&leaves[..k]));
            p
        }
    }

    pub(crate) fn build_consistency(m: usize, leaves: &[[u8; 32]], b: bool) -> Vec<[u8; 32]> {
        let n = leaves.len();
        if m == n {
            return if b { Vec::new() } else { vec![mth(leaves)] };
        }
        let k = largest_pow2_less_than(n);
        if m <= k {
            let mut p = build_consistency(m, &leaves[..k], b);
            p.push(mth(&leaves[k..]));
            p
        } else {
            let mut p = build_consistency(m - k, &leaves[k..], false);
            p.push(mth(&leaves[..k]));
            p
        }
    }

    #[test]
    fn rfc6962_inclusion_and_consistency_proofs_exhaustive() {
        let all_leaves: Vec<[u8; 32]> = (0u64..40)
            .map(|i| merkle_leaf_hash(format!("leaf-{i}").as_bytes()))
            .collect();

        // Exhaustive inclusion proof check for every tree size 1..=40 and every leaf 0..n
        for n in 1..=40 {
            let slice = &all_leaves[..n];
            let root = mth(slice);
            for m in 0..n {
                let path = build_inclusion(m, slice);
                assert!(
                    verify_inclusion_proof(m as u64, n as u64, &slice[m], &root, &path),
                    "inclusion failed for m={m}, n={n}"
                );
                // Tampering any bit of the leaf must fail
                let mut bad_leaf = slice[m];
                bad_leaf[0] ^= 1;
                assert!(!verify_inclusion_proof(m as u64, n as u64, &bad_leaf, &root, &path));
            }
        }

        // Exhaustive consistency proof check for every pair 1 <= m <= n <= 33
        for n in 1..=33 {
            let new_slice = &all_leaves[..n];
            let new_root = mth(new_slice);
            for m in 1..=n {
                let old_root = mth(&all_leaves[..m]);
                let proof = build_consistency(m, new_slice, true);
                assert!(
                    verify_consistency_proof(m as u64, n as u64, &old_root, &new_root, &proof),
                    "consistency failed for m={m}, n={n}"
                );
                if m < n {
                    // Forked old_root (equivocation) must fail!
                    let mut forked = old_root;
                    forked[31] ^= 0x80;
                    assert!(!verify_consistency_proof(m as u64, n as u64, &forked, &new_root, &proof));
                }
            }
        }
    }

    #[test]
    fn kt_proof_bundle_verifies_ed25519_sth_consistency_and_blocks_equivocation() {
        let signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
        let pub_b64 = B64.encode(signer.to_public_vec());
        let origin = "https://new.rooftop.gg";

        let make_leaf = |idx: u64, ts: u64, ev: &str, owner: &str, dev: &str, pk: &str| {
            let pre = kt_leaf_preimage(origin, idx, ts, ev, owner, dev, pk);
            let h = merkle_leaf_hash(&pre);
            (
                h,
                KtLogLeaf {
                    leaf_index: idx,
                    ts,
                    owner_id: owner.into(),
                    device_id: dev.into(),
                    event: ev.into(),
                    identity_pub: pk.into(),
                    leaf_hash_hex: encode_hex32(&h),
                    inclusion_proof: vec![],
                },
            )
        };

        let (h0, mut l0) = make_leaf(0, 1000, "publish", "u-alice", "dev-1", "pub-1");
        let (h1, _l1) = make_leaf(1, 2000, "publish", "u-bob", "dev-b", "pub-b");
        let (h2, mut l2) = make_leaf(2, 3000, "publish", "u-alice", "dev-2", "pub-2");
        let (h3, mut l3) = make_leaf(3, 4000, "revoke", "u-alice", "dev-1", "");

        let sign_sth = |leaves: &[[u8; 32]], ts: u64| {
            let root_hex = encode_hex32(&mth(leaves));
            let transcript = kt_sth_transcript(origin, leaves.len() as u64, ts, &root_hex);
            let sig = signer.sign(&transcript).unwrap();
            KtSignedTreeHead {
                v: 1,
                origin: origin.into(),
                tree_size: leaves.len() as u64,
                root_hash_hex: root_hex,
                timestamp: ts,
                kt_pub_b64: pub_b64.clone(),
                sig_b64: B64.encode(sig),
            }
        };

        // First observation at tree_size = 2 (Alice has dev-1)
        let tree2 = [h0, h1];
        l0.inclusion_proof = build_inclusion(0, &tree2).iter().map(encode_hex32).collect();
        let b2 = KtProofBundle {
            owner_id: "u-alice".into(),
            sth: sign_sth(&tree2, 2000),
            from_tree_size: None,
            consistency_proof: vec![],
            leaves: vec![l0.clone()],
        };
        let r2 = verify_kt_proof_bundle(origin, "u-alice", &b2, None).unwrap();
        assert_eq!(r2.active_devices.get("dev-1").map(String::as_str), Some("pub-1"));
        assert_eq!(r2.checkpoint.tree_size, 2);

        // Second observation at tree_size = 4 (Alice added dev-2, revoked dev-1) with consistency proof from 2 -> 4
        let tree4 = [h0, h1, h2, h3];
        l0.inclusion_proof = build_inclusion(0, &tree4).iter().map(encode_hex32).collect();
        l2.inclusion_proof = build_inclusion(2, &tree4).iter().map(encode_hex32).collect();
        l3.inclusion_proof = build_inclusion(3, &tree4).iter().map(encode_hex32).collect();
        let cons = build_consistency(2, &tree4, true).iter().map(encode_hex32).collect();
        let b4 = KtProofBundle {
            owner_id: "u-alice".into(),
            sth: sign_sth(&tree4, 4000),
            from_tree_size: Some(2),
            consistency_proof: cons,
            leaves: vec![l0.clone(), l2.clone(), l3.clone()],
        };
        let r4 = verify_kt_proof_bundle(origin, "u-alice", &b4, Some(&r2.checkpoint)).unwrap();
        assert!(r4.consistency_verified);
        assert_eq!(r4.active_devices.len(), 1);
        assert_eq!(r4.active_devices.get("dev-2").map(String::as_str), Some("pub-2"));
        assert!(!r4.active_devices.contains_key("dev-1"));

        // Rollback attack (tree_size 2 after pinning 4) MUST be rejected!
        assert!(verify_kt_proof_bundle(origin, "u-alice", &b2, Some(&r4.checkpoint)).is_err());

        // Equivocation / tampered leaf0 attack MUST fail consistency check!
        let (h0_evil, _) = make_leaf(0, 1000, "publish", "u-alice", "dev-1", "pub-EVIL");
        let evil_tree4 = [h0_evil, h1, h2, h3];
        let mut evil_b4 = b4.clone();
        evil_b4.sth = sign_sth(&evil_tree4, 4001);
        assert!(verify_kt_proof_bundle(origin, "u-alice", &evil_b4, Some(&r2.checkpoint)).is_err());

        // Wrong origin MUST be rejected!
        assert!(verify_kt_proof_bundle("https://evil.example", "u-alice", &b4, None).is_err());

        // STH timestamp rollback MUST be rejected even when tree_size and root_hash match!
        let mut stale_ts_b4 = b4.clone();
        stale_ts_b4.sth = sign_sth(&tree4, 3999);
        assert!(verify_kt_proof_bundle(origin, "u-alice", &stale_ts_b4, Some(&r4.checkpoint)).is_err());

        // Equal STH timestamp (cached STH within server TTL) MUST still be accepted!
        assert!(verify_kt_proof_bundle(origin, "u-alice", &b4, Some(&r4.checkpoint)).is_ok());

        // Legacy persisted checkpoints without a `timestamp` field deserialize to 0 and upgrade cleanly!
        let legacy_json = serde_json::json!({
            "ktPubB64": r2.checkpoint.kt_pub_b64,
            "treeSize": r2.checkpoint.tree_size,
            "rootHashHex": r2.checkpoint.root_hash_hex,
        })
        .to_string();
        let legacy_cp: KtCheckpoint = serde_json::from_str(&legacy_json).unwrap();
        assert_eq!(legacy_cp.timestamp, 0);
        let upgraded = verify_kt_proof_bundle(origin, "u-alice", &b4, Some(&legacy_cp)).unwrap();
        assert_eq!(upgraded.checkpoint.timestamp, 4000);
    }
}
