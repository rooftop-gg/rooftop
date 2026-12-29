//! Persistent Post-Quantum OpenMLS Messaging (`mls-xwing-dm-v1`) for 1:1 DMs, Group DMs, and
//! Opt-in Encrypted Private Channels.
//!
//! Architecture:
//! - Ciphersuite: `MLS_128_MLKEM768X25519_AES256GCM_SHA384_Ed25519` (IETF post-quantum X-Wing)
//! - Wire policy: `PURE_CIPHERTEXT_WIRE_FORMAT_POLICY` (untrusted Delivery Service never inspects proposals)
//! - Multi-device credentials: length-prefixed `<accLen>:<accountId>:<devLen>:<deviceId>`
//! - Per-message AEAD: `HKDF-SHA256(epoch_msg_key, iv, "rooftop-msg-aead-v1")` + `AES-256-GCM`
//!   with strict length-prefixed AAD binding `(scope, epoch, sender_account, sender_device)`
//! - Full OpenMLS `MemoryStorage` persistence encrypted under the user's Account Master Key (`AMK`)
//!   + idempotent historical epoch keyring export/merge for instant multi-device history decryption.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::Mutex;

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, Payload},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use hkdf::Hkdf;
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use openmls_traits::signatures::Signer as _;
use openmls_traits::storage::StorageProvider as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tls_codec::{Deserialize as TlsDeserialize, Serialize as TlsSerialize};
use zeroize::Zeroizing;

use crate::{
    CryptoError, VOICE_CIPHERSUITE, decode_b64_bounded, format_privacy_code, offer_dates, open_welcome,
    vault::{SealedBlob, ct_eq, open_vault_blob, random_bytes, seal_vault_blob},
};

/// Wire suite identifier for persistent post-quantum E2EE messaging.
pub const DM_MLS_SUITE_ID: &str = "mls-xwing-dm-v1";

/// MLS exporter label for per-epoch 32-byte message base keys.
pub const DM_MSG_EXPORTER_LABEL: &str = "rooftop-dm-msg-v1";

/// MLS exporter label for human-verifiable 30-digit conversation Safety Codes.
pub const DM_AUTH_EXPORTER_LABEL: &str = "rooftop-dm-auth-v1";

/// Maximum plaintext message JSON size encrypted into one envelope (64 KiB).
pub const MAX_DM_PLAINTEXT_BYTES: usize = 64 * 1024;

/// Maximum KeyPackages generated in a single refill call.
pub const MAX_KEY_PACKAGE_BATCH: usize = 16;

/// A device's key waits on the server until someone writes to it: two days for the clocks that are late, the rest to wait.
const DEVICE_OFFER_BEFORE: u64 = 2 * 24 * 3600;

const STATE_SNAPSHOT_VERSION: u8 = 1;
const MAX_RETAINED_EPOCHS_PER_SCOPE: usize = 256;
const MAX_TOTAL_RETAINED_EPOCHS: usize = 2048;
/// Soft byte budget for retained historical epoch keys + sender rosters in memory (~4 MiB),
/// leaving generous headroom for OpenMLS ratchet trees inside `MAX_VAULT_BLOB_BYTES` (16 MiB).
const MAX_EPOCH_HISTORY_BYTES: usize = 4 * 1024 * 1024;
/// Hard serialized JSON ceiling for `PersistedClientState` before AEAD sealing (< 16 MiB limit).
const MAX_STATE_SNAPSHOT_BYTES: usize = 12 * 1024 * 1024;
/// Maximum serialized JSON size for server-synced `KeyringExport` (~450 KiB -> ~600 KB base64).
const MAX_KEYRING_EXPORT_BYTES: usize = 450 * 1024;
/// Maximum unconsumed KeyPackage private bundles retained in OpenMLS `MemoryStorage` at once
/// (3× the server's 32-KP FIFO pool so in-flight peer Welcomes claiming oldest KPs are never
/// evicted by an overlapping refill, while still keeping storage strictly bounded under ~3.2 MiB).
const MAX_RETAINED_KEY_PACKAGES: usize = 96;

fn state_blob_purpose(device_id: &str) -> String {
    let digest = Sha256::digest(device_id.as_bytes());
    let mut hex = String::with_capacity(32);
    for b in &digest[..16] {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    format!("mls-state-v2:{hex}")
}

fn estimate_epoch_bytes(
    key_b64: Option<&String>,
    roster: Option<&BTreeMap<String, String>>,
) -> usize {
    let mut bytes = 32usize;
    if let Some(k) = key_b64 {
        bytes += k.len() + 16;
    }
    if let Some(r) = roster {
        for (cred, pk) in r {
            bytes += cred.len() + pk.len() + 8;
        }
    }
    bytes
}

fn estimate_history_bytes(
    epoch_keys: &BTreeMap<String, BTreeMap<u64, String>>,
    epoch_sender_keys: &BTreeMap<String, BTreeMap<u64, BTreeMap<String, String>>>,
) -> usize {
    let mut total = 0usize;
    let mut scopes: BTreeSet<&String> = epoch_keys.keys().collect();
    scopes.extend(epoch_sender_keys.keys());
    for scope in scopes {
        total += scope.len() + 16;
        let km = epoch_keys.get(scope);
        let sm = epoch_sender_keys.get(scope);
        let mut epochs: BTreeSet<u64> = BTreeSet::new();
        if let Some(m) = km {
            epochs.extend(m.keys().copied());
        }
        if let Some(m) = sm {
            epochs.extend(m.keys().copied());
        }
        for ep in epochs {
            total += estimate_epoch_bytes(
                km.and_then(|m| m.get(&ep)),
                sm.and_then(|m| m.get(&ep)),
            );
        }
    }
    total
}

fn evict_one_oldest_non_protected(
    epoch_keys: &mut BTreeMap<String, BTreeMap<u64, String>>,
    epoch_sender_keys: &mut BTreeMap<String, BTreeMap<u64, BTreeMap<String, String>>>,
    protected: &BTreeMap<String, u64>,
) -> bool {
    let mut scopes: BTreeSet<String> = epoch_keys.keys().cloned().collect();
    scopes.extend(epoch_sender_keys.keys().cloned());

    let mut best_scope: Option<(String, u64, usize)> = None;
    for scope in scopes {
        let prot = protected.get(&scope).copied();
        let km = epoch_keys.get(&scope);
        let sm = epoch_sender_keys.get(&scope);
        let mut epochs: BTreeSet<u64> = BTreeSet::new();
        if let Some(m) = km {
            epochs.extend(m.keys().copied());
        }
        if let Some(m) = sm {
            epochs.extend(m.keys().copied());
        }
        let Some(oldest) = epochs.iter().copied().find(|&ep| Some(ep) != prot) else {
            continue;
        };
        let scope_bytes: usize = epochs
            .iter()
            .map(|&ep| {
                estimate_epoch_bytes(
                    km.and_then(|m| m.get(&ep)),
                    sm.and_then(|m| m.get(&ep)),
                )
            })
            .sum();
        if best_scope.as_ref().is_none_or(|(_, _, b)| scope_bytes > *b) {
            best_scope = Some((scope, oldest, scope_bytes));
        }
    }
    let Some((vs, ep, _)) = best_scope else {
        return false;
    };
    if let Some(m) = epoch_keys.get_mut(&vs) {
        m.remove(&ep);
        if m.is_empty() {
            epoch_keys.remove(&vs);
        }
    }
    if let Some(m) = epoch_sender_keys.get_mut(&vs) {
        m.remove(&ep);
        if m.is_empty() {
            epoch_sender_keys.remove(&vs);
        }
    }
    true
}

fn prune_scope_epochs<V>(map: &mut BTreeMap<u64, V>, keep_epoch: Option<u64>) {
    while map.len() > MAX_RETAINED_EPOCHS_PER_SCOPE {
        let candidate = map.keys().copied().find(|&ep| Some(ep) != keep_epoch);
        match candidate {
            Some(ep) => {
                map.remove(&ep);
            }
            None => break,
        }
    }
}

fn prune_all_epochs(
    epoch_keys: &mut BTreeMap<String, BTreeMap<u64, String>>,
    epoch_sender_keys: &mut BTreeMap<String, BTreeMap<u64, BTreeMap<String, String>>>,
    protected: &BTreeMap<String, u64>,
    max_bytes: usize,
) {
    for (scope, m) in epoch_keys.iter_mut() {
        prune_scope_epochs(m, protected.get(scope).copied());
    }
    for (scope, m) in epoch_sender_keys.iter_mut() {
        prune_scope_epochs(m, protected.get(scope).copied());
    }
    loop {
        let count_keys: usize = epoch_keys.values().map(|m| m.len()).sum();
        let count_senders: usize = epoch_sender_keys.values().map(|m| m.len()).sum();
        let est_bytes = estimate_history_bytes(epoch_keys, epoch_sender_keys);
        if count_keys <= MAX_TOTAL_RETAINED_EPOCHS
            && count_senders <= MAX_TOTAL_RETAINED_EPOCHS
            && est_bytes <= max_bytes
        {
            break;
        }
        if !evict_one_oldest_non_protected(epoch_keys, epoch_sender_keys, protected) {
            break;
        }
    }
}
const KEYRING_VERSION: u8 = 1;
const ENVELOPE_VERSION: u8 = 1;

/// Unambiguous length-prefixed device credential stored in OpenMLS `BasicCredential`.
pub fn encode_device_credential(account_id: &str, device_id: &str) -> Result<String, CryptoError> {
    let acc = account_id.trim();
    let dev = device_id.trim();
    if acc.is_empty() || acc.len() > 128 || acc != account_id {
        return Err(CryptoError::InvalidInput("account_id must be trimmed 1..=128 bytes"));
    }
    if dev.is_empty() || dev.len() > 128 || dev != device_id {
        return Err(CryptoError::InvalidInput("device_id must be trimmed 1..=128 bytes"));
    }
    Ok(format!("{}:{}:{}:{}", acc.len(), acc, dev.len(), dev))
}

/// Parse a length-prefixed device credential back into `(account_id, device_id)`.
pub fn parse_device_credential(raw: &str) -> Option<(String, String)> {
    let (acc_len_str, rest) = raw.split_once(':')?;
    let acc_len: usize = acc_len_str.parse().ok()?;
    if acc_len == 0 || acc_len > 128 || rest.len() < acc_len + 1 {
        return None;
    }
    let acc = rest.get(..acc_len)?;
    if rest.as_bytes().get(acc_len) != Some(&b':') {
        return None;
    }
    let rest2 = rest.get(acc_len + 1..)?;
    let (dev_len_str, dev) = rest2.split_once(':')?;
    let dev_len: usize = dev_len_str.parse().ok()?;
    if dev_len == 0 || dev_len > 128 || dev.len() != dev_len {
        return None;
    }
    if acc.trim() != acc || dev.trim() != dev {
        return None;
    }
    Some((acc.to_string(), dev.to_string()))
}

fn validate_scope(scope: &str) -> Result<&str, CryptoError> {
    let trimmed = scope.trim();
    if trimmed.is_empty() || trimmed.len() > 384 || trimmed != scope {
        return Err(CryptoError::InvalidInput("group_scope must be trimmed 1..=384 bytes"));
    }
    Ok(trimmed)
}

fn device_leaf_credential(cred: &Credential) -> Option<(String, String, String)> {
    if cred.credential_type() != CredentialType::Basic {
        return None;
    }
    let basic = BasicCredential::try_from(cred.clone()).ok()?;
    let raw = String::from_utf8(basic.identity().to_vec()).ok()?;
    let (acc, dev) = parse_device_credential(&raw)?;
    Some((raw, acc, dev))
}

fn messaging_group_config() -> MlsGroupCreateConfig {
    MlsGroupCreateConfig::builder()
        .ciphersuite(VOICE_CIPHERSUITE)
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .use_ratchet_tree_extension(true)
        .max_past_epochs(0)
        .lifetime(offer_dates(DEVICE_OFFER_BEFORE))
        .build()
}

fn messaging_join_config() -> MlsGroupJoinConfig {
    MlsGroupJoinConfig::builder()
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .use_ratchet_tree_extension(true)
        .max_past_epochs(0)
        .build()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScopeAccountPolicy<'a> {
    AnyAccount,
    OnlyTwo(&'a str, &'a str),
    Malformed,
}

fn parse_canonical_origin_prefix(rest: &str) -> Option<&str> {
    let (len_str, after_len) = rest.split_once(':')?;
    if len_str.is_empty()
        || len_str.starts_with('0')
        || !len_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let origin_bytes: usize = len_str.parse().ok()?;
    if origin_bytes == 0 || origin_bytes > 256 || after_len.len() < origin_bytes + 2 {
        return None;
    }
    if after_len.as_bytes().get(origin_bytes) != Some(&b':') {
        return None;
    }
    after_len.get(origin_bytes + 1..)
}

/// Strictly parse scope participant rules, failing CLOSED (`Malformed`) on any unparseable scope.
/// - `rooftop-dm-v1:<len>:<origin>:g:<groupId>` -> `AnyAccount`
/// - `rooftop-dm-v1:<len>:<origin>:<accA>:<accB>` -> `OnlyTwo(accA, accB)`
/// - `rooftop-ch-v1:<len>:<origin>:<channelId>` -> `AnyAccount`
/// - Anything else -> `Malformed` (rejected everywhere).
fn scope_account_policy(scope: &str) -> ScopeAccountPolicy<'_> {
    if let Some(rest) = scope.strip_prefix("rooftop-dm-v1:") {
        let Some(tail) = parse_canonical_origin_prefix(rest) else {
            return ScopeAccountPolicy::Malformed;
        };
        if let Some(gid) = tail.strip_prefix("g:") {
            return if gid.is_empty() {
                ScopeAccountPolicy::Malformed
            } else {
                ScopeAccountPolicy::AnyAccount
            };
        }
        let Some((a, b)) = tail.split_once(':') else {
            return ScopeAccountPolicy::Malformed;
        };
        if a.is_empty() || b.is_empty() || b.contains(':') {
            return ScopeAccountPolicy::Malformed;
        }
        return ScopeAccountPolicy::OnlyTwo(a, b);
    }
    if let Some(rest) = scope.strip_prefix("rooftop-ch-v1:") {
        let Some(tail) = parse_canonical_origin_prefix(rest) else {
            return ScopeAccountPolicy::Malformed;
        };
        return if tail.is_empty() {
            ScopeAccountPolicy::Malformed
        } else {
            ScopeAccountPolicy::AnyAccount
        };
    }
    ScopeAccountPolicy::Malformed
}

fn account_allowed_in_scope(scope: &str, account_id: &str) -> bool {
    match scope_account_policy(scope) {
        ScopeAccountPolicy::OnlyTwo(a, b) => account_id == a || account_id == b,
        ScopeAccountPolicy::AnyAccount => true,
        ScopeAccountPolicy::Malformed => false,
    }
}

fn validate_messaging_staged_commit(
    scope: &str,
    group: &MlsGroup,
    staged: &StagedCommit,
    commit_sender_idx: Option<LeafNodeIndex>,
    expected_keys: &BTreeMap<String, String>,
    own_credential: &str,
) -> Result<(), CryptoError> {
    let removed_indices: BTreeSet<LeafNodeIndex> = staged
        .remove_proposals()
        .map(|p| p.remove_proposal().removed())
        .collect();
    let mut updated_leaves: BTreeMap<LeafNodeIndex, (Credential, Vec<u8>)> = BTreeMap::new();
    for p in staged.update_proposals() {
        let Sender::Member(idx) = p.sender() else {
            return Err(CryptoError::InvalidRoster);
        };
        let leaf = p.update_proposal().leaf_node();
        updated_leaves.insert(
            *idx,
            (leaf.credential().clone(), leaf.signature_key().as_slice().to_vec()),
        );
    }
    if let Some(path_leaf) = staged.update_path_leaf_node() {
        let sender_idx = commit_sender_idx.ok_or(CryptoError::InvalidRoster)?;
        updated_leaves.insert(
            sender_idx,
            (
                path_leaf.credential().clone(),
                path_leaf.signature_key().as_slice().to_vec(),
            ),
        );
    }
    let mut seen = BTreeSet::new();
    let mut prior_keys: BTreeMap<String, String> = BTreeMap::new();
    let mut missing_kt_accounts: BTreeSet<String> = BTreeSet::new();
    for member in group.members() {
        if let Some((orig_raw, _, _)) = device_leaf_credential(&member.credential) {
            prior_keys.insert(orig_raw, B64.encode(&member.signature_key));
        }
        if removed_indices.contains(&member.index) {
            continue;
        }
        let (orig_raw, _, _) =
            device_leaf_credential(&member.credential).ok_or(CryptoError::InvalidRoster)?;
        let (effective_cred, effective_sig) = match updated_leaves.get(&member.index) {
            Some((c, s)) => (c, s.as_slice()),
            None => (&member.credential, member.signature_key.as_slice()),
        };
        let (raw, acc, _) =
            device_leaf_credential(effective_cred).ok_or(CryptoError::InvalidRoster)?;
        if raw != orig_raw || !account_allowed_in_scope(scope, &acc) || !seen.insert(raw.clone()) {
            return Err(CryptoError::InvalidRoster);
        }
        // Prevent silent same-credential signature key substitution via UpdateProposal/UpdatePath.
        if effective_sig != member.signature_key.as_slice() {
            let new_key_b64 = B64.encode(effective_sig);
            match expected_keys.get(&raw) {
                Some(exp) if ct_eq(new_key_b64.as_bytes(), exp.trim().as_bytes()) => {}
                Some(_) => return Err(CryptoError::InvalidRoster),
                None => {
                    missing_kt_accounts.insert(acc);
                }
            }
        }
    }
    for add in staged.add_proposals() {
        let leaf = add.add_proposal().key_package().leaf_node();
        let (raw, acc, _) =
            device_leaf_credential(leaf.credential()).ok_or(CryptoError::InvalidRoster)?;
        if !account_allowed_in_scope(scope, &acc) || !seen.insert(raw.clone()) {
            return Err(CryptoError::InvalidRoster);
        }
        let add_sig_b64 = B64.encode(leaf.signature_key().as_slice());
        // Every added non-self leaf MUST match its KT-committed Ed25519 key (fail-closed).
        if raw != own_credential {
            match expected_keys.get(&raw) {
                Some(exp) if ct_eq(add_sig_b64.as_bytes(), exp.trim().as_bytes()) => {}
                Some(_) => return Err(CryptoError::InvalidRoster),
                None => {
                    missing_kt_accounts.insert(acc.clone());
                }
            }
        }
        // Block silent same-credential key swap inside a commit (Remove + Add same deviceId with different key)
        // unless the new key is explicitly verified in KT.
        if let Some(old_key) = prior_keys.get(&raw) {
            if !ct_eq(add_sig_b64.as_bytes(), old_key.as_bytes()) {
                match expected_keys.get(&raw) {
                    Some(exp) if ct_eq(add_sig_b64.as_bytes(), exp.trim().as_bytes()) => {}
                    Some(_) => return Err(CryptoError::InvalidRoster),
                    None => {
                        missing_kt_accounts.insert(acc);
                    }
                }
            }
        }
    }
    if !missing_kt_accounts.is_empty() {
        return Err(CryptoError::KtVerificationRequired(
            missing_kt_accounts.into_iter().collect(),
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceMember {
    pub account_id: String,
    pub device_id: String,
    pub credential: String,
    #[serde(default)]
    pub signature_key_b64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingDeviceKeyPackage {
    pub account_id: String,
    pub device_id: String,
    pub key_package: String,
    /// When provided (from Key Transparency), the MLS KeyPackage's Ed25519 leaf signature key
    /// MUST equal this base64 public key before the device is admitted into the MLS group.
    #[serde(default)]
    pub expected_identity_pub: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessagingEpochSnapshot {
    pub scope: String,
    pub epoch: u64,
    pub suite: String,
    pub safety_code: String,
    pub accounts: Vec<String>,
    pub devices: Vec<DeviceMember>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessagingStagedCommit {
    pub scope: String,
    pub expected_epoch: u64,
    pub commit_b64: String,
    pub welcome_b64: Option<String>,
    pub added_credentials: Vec<String>,
    pub removed_credentials: Vec<String>,
    pub rejected_credentials: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessagingSyncResult {
    pub commit: Option<MessagingStagedCommit>,
    pub rejected_credentials: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EncryptedMessageEnvelope {
    pub v: u8,
    pub suite: String,
    pub epoch: u64,
    pub sender_device: String,
    pub iv_b64: String,
    pub ct_b64: String,
    pub sig_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KeyringExport {
    v: u8,
    scopes: BTreeMap<String, BTreeMap<u64, String>>,
    #[serde(default)]
    sender_keys: BTreeMap<String, BTreeMap<u64, BTreeMap<String, String>>>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PersistedClientState {
    v: u8,
    account_id: String,
    device_id: String,
    sig_pub_b64: String,
    group_scopes: Vec<String>,
    epoch_keys: BTreeMap<String, BTreeMap<u64, String>>,
    #[serde(default)]
    epoch_sender_keys: BTreeMap<String, BTreeMap<u64, BTreeMap<String, String>>>,
    #[serde(default)]
    kp_hash_refs: Vec<KeyPackageRef>,
    storage: BTreeMap<String, String>,
}

fn msg_sig_digest(aad: &[u8], iv: &[u8; 12], ct: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"rooftop-dm-sig-v1:");
    h.update((aad.len() as u64).to_be_bytes());
    h.update(aad);
    h.update(iv);
    h.update((ct.len() as u64).to_be_bytes());
    h.update(ct);
    h.finalize().into()
}

fn msg_aead_aad(
    scope: &str,
    epoch: u64,
    sender_account: &str,
    sender_device: &str,
) -> Vec<u8> {
    let epoch_str = epoch.to_string();
    let mut out = Vec::with_capacity(96);
    out.extend_from_slice(b"rooftop-msg-v1");
    for part in [scope, epoch_str.as_str(), sender_account, sender_device] {
        out.push(b':');
        out.extend_from_slice(part.len().to_string().as_bytes());
        out.push(b':');
        out.extend_from_slice(part.as_bytes());
    }
    out
}

fn derive_message_key(epoch_key: &[u8; 32], iv: &[u8; 12]) -> Result<Zeroizing<[u8; 32]>, CryptoError> {
    let hk = Hkdf::<Sha256>::new(Some(iv), epoch_key);
    let mut out = Zeroizing::new([0u8; 32]);
    hk.expand(b"rooftop-msg-aead-v1", &mut *out)
        .map_err(|_| CryptoError::Codec("hkdf message key expand failed".into()))?;
    Ok(out)
}

/// Persistent multi-group, multi-device post-quantum OpenMLS messaging engine.
pub struct MessagingMlsClient {
    account_id: String,
    device_id: String,
    own_credential: String,
    provider: OpenMlsRustCrypto,
    credential_with_key: CredentialWithKey,
    signer: SignatureKeyPair,
    groups: BTreeMap<String, MlsGroup>,
    epoch_keys: BTreeMap<String, BTreeMap<u64, String>>,
    epoch_sender_keys: BTreeMap<String, BTreeMap<u64, BTreeMap<String, String>>>,
    kp_hash_refs: Mutex<VecDeque<KeyPackageRef>>,
    /// Scopes whose persisted group state failed to load or was pruned during `import_encrypted_state`
    /// so callers can explicitly request fresh Sync/Welcome recovery instead of silently losing them.
    dropped_scopes: Vec<String>,
}

impl MessagingMlsClient {
    /// Initialize a fresh messaging device identity with a new Ed25519 MLS signing keypair.
    pub fn new(account_id: &str, device_id: &str) -> Result<Self, CryptoError> {
        let own_credential = encode_device_credential(account_id, device_id)?;
        let provider = OpenMlsRustCrypto::default();
        let signer = SignatureKeyPair::new(VOICE_CIPHERSUITE.signature_algorithm())
            .map_err(|e| CryptoError::Mls(format!("signature keypair: {e}")))?;
        signer
            .store(provider.storage())
            .map_err(|e| CryptoError::Mls(format!("store signer: {e}")))?;
        let credential_with_key = CredentialWithKey {
            credential: BasicCredential::new(own_credential.as_bytes().to_vec()).into(),
            signature_key: signer.to_public_vec().into(),
        };
        Ok(Self {
            account_id: account_id.to_string(),
            device_id: device_id.to_string(),
            own_credential,
            provider,
            credential_with_key,
            signer,
            groups: BTreeMap::new(),
            epoch_keys: BTreeMap::new(),
            epoch_sender_keys: BTreeMap::new(),
            kp_hash_refs: Mutex::new(VecDeque::new()),
            dropped_scopes: Vec::new(),
        })
    }

    /// Drain any scopes whose persisted MLS group failed to load during `import_encrypted_state`
    /// so callers can trigger explicit Sync/Welcome recovery without silent group loss.
    pub fn take_dropped_scopes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.dropped_scopes)
    }

    pub fn account_id(&self) -> &str {
        &self.account_id
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    pub fn own_credential(&self) -> &str {
        &self.own_credential
    }

    pub fn identity_pub_b64(&self) -> String {
        B64.encode(self.signer.to_public_vec())
    }

    pub fn has_group(&self, scope: &str) -> bool {
        self.groups.get(scope).is_some_and(|g| g.is_active())
    }

    /// Return all currently active group scopes loaded in this client (used to reconcile
    /// peer device revocations even immediately after restart before any message is sent).
    pub fn group_scopes(&self) -> Vec<String> {
        self.groups
            .iter()
            .filter(|(_, g)| g.is_active())
            .map(|(s, _)| s.clone())
            .collect()
    }

    pub fn has_pending_commit(&self, scope: &str) -> bool {
        self.groups
            .get(scope)
            .is_some_and(|g| g.pending_commit().is_some())
    }

    /// Generate `count` (`1..=16`) fresh X-Wing KeyPackages stored in this client's persistent provider,
    /// pruning oldest unclaimed KeyPackage private keys beyond `MAX_RETAINED_KEY_PACKAGES` so OpenMLS
    /// storage stays bounded across long device lifetimes.
    pub fn generate_key_packages(&self, count: usize) -> Result<Vec<String>, CryptoError> {
        if count == 0 || count > MAX_KEY_PACKAGE_BATCH {
            return Err(CryptoError::InvalidInput("key package batch count must be 1..=16"));
        }
        let mut out = Vec::with_capacity(count);
        let mut new_refs = Vec::with_capacity(count);
        for _ in 0..count {
            let bundle = KeyPackage::builder()
                .key_package_lifetime(offer_dates(DEVICE_OFFER_BEFORE))
                .build(
                    VOICE_CIPHERSUITE,
                    &self.provider,
                    &self.signer,
                    self.credential_with_key.clone(),
                )
                .map_err(|e| CryptoError::Mls(format!("build key package: {e}")))?;
            let hash_ref = bundle
                .key_package()
                .hash_ref(self.provider.crypto())
                .map_err(|e| CryptoError::Mls(format!("key package hash_ref: {e}")))?;
            new_refs.push(hash_ref);
            let msg: MlsMessageOut = MlsMessageOut::from(bundle.key_package().clone());
            let bytes = msg
                .tls_serialize_detached()
                .map_err(|e| CryptoError::Codec(e.to_string()))?;
            out.push(B64.encode(bytes));
        }
        if let Ok(mut queue) = self.kp_hash_refs.lock() {
            // Drop refs already consumed by processed Welcomes before enforcing the cap.
            queue.retain(|hr| {
                self.provider
                    .storage()
                    .key_package::<KeyPackageRef, KeyPackageBundle>(hr)
                    .ok()
                    .flatten()
                    .is_some()
            });
            for hr in new_refs {
                queue.push_back(hr);
            }
            while queue.len() > MAX_RETAINED_KEY_PACKAGES {
                if let Some(old_hr) = queue.pop_front() {
                    let _ = self.provider.storage().delete_key_package(&old_hr);
                }
            }
        }
        Ok(out)
    }

    /// Create a brand-new persistent X-Wing MLS group at epoch 0 for `scope`.
    pub fn create_group(&mut self, scope: &str) -> Result<MessagingEpochSnapshot, CryptoError> {
        let scope = validate_scope(scope)?.to_string();
        if self.has_group(&scope) {
            return Err(CryptoError::AlreadyInGroup);
        }
        let group = MlsGroup::new_with_group_id(
            &self.provider,
            &self.signer,
            &messaging_group_config(),
            GroupId::from_slice(scope.as_bytes()),
            self.credential_with_key.clone(),
        )
        .map_err(|e| CryptoError::Mls(format!("create messaging group: {e}")))?;
        self.groups.insert(scope.clone(), group);
        self.record_and_snapshot(&scope)
    }

    /// Stage an atomic add/remove commit for device leaves in `scope`.
    pub fn stage_sync_devices(
        &mut self,
        scope: &str,
        add_devices: &[PendingDeviceKeyPackage],
        remove_credentials: &[String],
    ) -> Result<MessagingSyncResult, CryptoError> {
        let scope = validate_scope(scope)?.to_string();
        {
            let group = self.groups.get(&scope).ok_or(CryptoError::NoGroup)?;
            if !group.is_active() {
                return Err(CryptoError::RemovedFromGroup);
            }
            if group.pending_commit().is_some() {
                return Err(CryptoError::PendingCommitExists);
            }
        }

        let mut valid_adds: Vec<(String, KeyPackage)> = Vec::new();
        let mut seen_add_creds = BTreeSet::new();
        let mut rejected_set = BTreeSet::new();
        for pending in add_devices {
            let Ok(expected_cred) = encode_device_credential(&pending.account_id, &pending.device_id) else {
                rejected_set.insert(format!("{}:{}", pending.account_id, pending.device_id));
                continue;
            };
            if !account_allowed_in_scope(&scope, &pending.account_id)
                || expected_cred == self.own_credential
                || !seen_add_creds.insert(expected_cred.clone())
            {
                rejected_set.insert(expected_cred);
                continue;
            }
            match self.validate_device_key_package(&pending.key_package) {
                Ok((kp_cred, kp_sig_pub_b64, kp)) if kp_cred == expected_cred => {
                    // Non-optional Key Transparency identity-key binding: never admit a non-self KeyPackage
                    // without a verified `expected_identity_pub` matching its Ed25519 leaf signature key.
                    let key_ok = match pending.expected_identity_pub.as_deref() {
                        Some(exp) => {
                            let clean = exp.trim();
                            !clean.is_empty() && ct_eq(kp_sig_pub_b64.as_bytes(), clean.as_bytes())
                        }
                        None => false,
                    };
                    if key_ok {
                        valid_adds.push((expected_cred, kp));
                    } else {
                        rejected_set.insert(expected_cred);
                    }
                }
                _ => {
                    rejected_set.insert(expected_cred);
                }
            }
        }
        let valid_add_set: BTreeSet<&str> = valid_adds.iter().map(|(c, _)| c.as_str()).collect();
        let rejected_credentials: Vec<String> = rejected_set
            .into_iter()
            .filter(|c| !valid_add_set.contains(c.as_str()))
            .collect();

        let group = self.groups.get_mut(&scope).ok_or(CryptoError::NoGroup)?;
        let mut remove_set: BTreeSet<String> = remove_credentials
            .iter()
            .filter(|c| c.as_str() != self.own_credential)
            .cloned()
            .collect();
        for (cred, _) in &valid_adds {
            remove_set.insert(cred.clone());
        }

        let mut remove_indices: Vec<LeafNodeIndex> = Vec::new();
        let mut removed_credentials: Vec<String> = Vec::new();
        for member in group.members() {
            if let Some((raw, _, _)) = device_leaf_credential(&member.credential) {
                if remove_set.contains(&raw) && raw != self.own_credential {
                    remove_indices.push(member.index);
                    removed_credentials.push(raw);
                }
            }
        }

        if valid_adds.is_empty() && remove_indices.is_empty() {
            return Ok(MessagingSyncResult {
                commit: None,
                rejected_credentials,
            });
        }

        let expected_epoch = group.epoch().as_u64();
        let added_credentials: Vec<String> = valid_adds.iter().map(|(c, _)| c.clone()).collect();
        let key_packages: Vec<KeyPackage> = valid_adds.into_iter().map(|(_, kp)| kp).collect();

        let mut builder = group.commit_builder();
        if !remove_indices.is_empty() {
            builder = builder.propose_removals(remove_indices);
        }
        if !key_packages.is_empty() {
            builder = builder.propose_adds(key_packages);
        }
        let bundle = builder
            .load_psks(self.provider.storage())
            .map_err(|e| CryptoError::Mls(format!("load_psks: {e}")))?
            .build(self.provider.rand(), self.provider.crypto(), &self.signer, |_| true)
            .map_err(|e| CryptoError::Mls(format!("build commit: {e}")))?
            .stage_commit(&self.provider)
            .map_err(|e| CryptoError::Mls(format!("stage commit: {e}")))?;

        let (commit_msg, welcome_opt, _group_info) = bundle.into_messages();
        let commit_bytes = commit_msg
            .tls_serialize_detached()
            .map_err(|e| CryptoError::Codec(e.to_string()))?;
        let welcome_b64 = match welcome_opt {
            Some(w) => {
                let wb = w
                    .tls_serialize_detached()
                    .map_err(|e| CryptoError::Codec(e.to_string()))?;
                Some(B64.encode(wb))
            }
            None => None,
        };

        Ok(MessagingSyncResult {
            commit: Some(MessagingStagedCommit {
                scope,
                expected_epoch,
                commit_b64: B64.encode(commit_bytes),
                welcome_b64,
                added_credentials,
                removed_credentials,
                rejected_credentials: rejected_credentials.clone(),
            }),
            rejected_credentials,
        })
    }

    /// Stage a Post-Compromise Security self-update ratchet commit for `scope`.
    pub fn stage_self_update(&mut self, scope: &str) -> Result<MessagingStagedCommit, CryptoError> {
        let scope = validate_scope(scope)?.to_string();
        let group = self.groups.get_mut(&scope).ok_or(CryptoError::NoGroup)?;
        if !group.is_active() {
            return Err(CryptoError::RemovedFromGroup);
        }
        if group.pending_commit().is_some() {
            return Err(CryptoError::PendingCommitExists);
        }
        let expected_epoch = group.epoch().as_u64();
        let bundle = group
            .self_update(&self.provider, &self.signer, LeafNodeParameters::default())
            .map_err(|e| CryptoError::Mls(format!("self_update: {e}")))?;
        let (commit_msg, _welcome_opt, _group_info) = bundle.into_messages();
        let commit_bytes = commit_msg
            .tls_serialize_detached()
            .map_err(|e| CryptoError::Codec(e.to_string()))?;
        Ok(MessagingStagedCommit {
            scope,
            expected_epoch,
            commit_b64: B64.encode(commit_bytes),
            welcome_b64: None,
            added_credentials: Vec::new(),
            removed_credentials: Vec::new(),
            rejected_credentials: Vec::new(),
        })
    }

    /// Merge the staged pending commit after Delivery Service CAS acceptance.
    pub fn commit_confirmed(&mut self, scope: &str) -> Result<MessagingEpochSnapshot, CryptoError> {
        let scope = validate_scope(scope)?.to_string();
        let group = self.groups.get_mut(&scope).ok_or(CryptoError::NoGroup)?;
        if group.pending_commit().is_none() {
            return Err(CryptoError::NoPendingCommit);
        }
        group
            .merge_pending_commit(&self.provider)
            .map_err(|e| CryptoError::Mls(format!("merge_pending_commit: {e}")))?;
        self.record_and_snapshot(&scope)
    }

    /// Discard a staged pending commit after a server `cas_conflict`.
    pub fn clear_pending_commit(&mut self, scope: &str) -> Result<(), CryptoError> {
        let scope = validate_scope(scope)?.to_string();
        let group = self.groups.get_mut(&scope).ok_or(CryptoError::NoGroup)?;
        group
            .clear_pending_commit(self.provider.storage())
            .map_err(|e| CryptoError::Mls(format!("clear_pending_commit: {e}")))?;
        Ok(())
    }

    /// Join an existing conversation MLS group from a targeted Welcome message, strictly verifying
    /// EVERY non-self leaf signature key against KT-committed `expected_keys` (credential -> base64
    /// Ed25519 pubkey) AND enforcing key continuity against any prior confirmed epoch.
    ///
    /// On ANY error (including `KtVerificationRequired`), the provider's storage (including our
    /// single-use KeyPackage private key and any existing group state) is atomically rolled back so
    /// a legitimate Welcome can be re-evaluated after fetching fresh KT proofs and a malicious
    /// server cannot burn KeyPackages with forged Welcomes.
    pub fn join_from_welcome_verified(
        &mut self,
        expected_scope: &str,
        welcome_b64: &str,
        expected_keys: &BTreeMap<String, String>,
    ) -> Result<MessagingEpochSnapshot, CryptoError> {
        let scope = validate_scope(expected_scope)?.to_string();
        let raw = decode_b64_bounded(welcome_b64)?;
        let msg_in = MlsMessageIn::tls_deserialize_exact(&raw)
            .map_err(|e| CryptoError::Codec(e.to_string()))?;
        let welcome = match msg_in.extract() {
            MlsMessageBodyIn::Welcome(w) => w,
            _ => return Err(CryptoError::UnexpectedMessage("expected MLS Welcome")),
        };
        if welcome.ciphersuite() != VOICE_CIPHERSUITE {
            return Err(CryptoError::CiphersuiteDowngrade);
        }

        // Snapshot complete provider storage (KeyPackages + existing group entries) so any
        // validation error or deferred KT lookup rolls back atomically without burning our
        // single-use KeyPackage private key.
        let storage_snap = snapshot_provider_storage(&self.provider);
        let group_id = GroupId::from_slice(scope.as_bytes());
        if self.groups.contains_key(&scope) {
            let _ = stash_group_storage(&self.provider, &group_id);
        }
        let own_cred = self.own_credential.clone();
        let join_res: Result<MlsGroup, CryptoError> = (|| {
            let staged = open_welcome(&self.provider, &messaging_join_config(), welcome)?;

            if staged.group_context().group_id().as_slice() != scope.as_bytes() {
                return Err(CryptoError::GroupScopeMismatch);
            }
            if staged.group_context().ciphersuite() != VOICE_CIPHERSUITE {
                return Err(CryptoError::CiphersuiteDowngrade);
            }
            if let Some(existing) = self.groups.get(&scope) {
                if existing.is_active() && staged.group_context().epoch() <= existing.epoch() {
                    return Err(CryptoError::StaleEpoch);
                }
            }
            let mut seen = BTreeSet::new();
            let mut missing_kt_accounts = BTreeSet::new();
            for member in staged.members() {
                let (raw_cred, acc, _) =
                    device_leaf_credential(&member.credential).ok_or(CryptoError::InvalidRoster)?;
                if !account_allowed_in_scope(&scope, &acc) || !seen.insert(raw_cred.clone()) {
                    return Err(CryptoError::InvalidRoster);
                }
                let sig_b64 = B64.encode(&member.signature_key);
                if raw_cred != own_cred {
                    match expected_keys.get(&raw_cred) {
                        Some(exp) => {
                            if !ct_eq(sig_b64.as_bytes(), exp.trim().as_bytes()) {
                                return Err(CryptoError::InvalidRoster);
                            }
                        }
                        None => {
                            missing_kt_accounts.insert(acc);
                        }
                    }
                }
            }
            if !missing_kt_accounts.is_empty() {
                return Err(CryptoError::KtVerificationRequired(
                    missing_kt_accounts.into_iter().collect(),
                ));
            }
            staged
                .into_group(&self.provider)
                .map_err(|e| CryptoError::Mls(format!("into_group: {e}")))
        })();
        let group = match join_res {
            Ok(g) => g,
            Err(err) => {
                restore_provider_storage(&self.provider, storage_snap);
                return Err(err);
            }
        };
        if let Some(prev) = self.groups.remove(&scope) {
            if prev.epoch().as_u64() == 0 {
                if let Some(m) = self.epoch_keys.get_mut(&scope) {
                    m.remove(&0);
                    if m.is_empty() {
                        self.epoch_keys.remove(&scope);
                    }
                }
                if let Some(m) = self.epoch_sender_keys.get_mut(&scope) {
                    m.remove(&0);
                    if m.is_empty() {
                        self.epoch_sender_keys.remove(&scope);
                    }
                }
            }
        }
        self.groups.insert(scope.clone(), group);
        self.record_and_snapshot(&scope)
    }

    /// Process an ordered MLS `PrivateMessage` Commit from the Delivery Service for `scope`,
    /// strictly verifying every newly added or updated leaf signature key against KT-committed
    /// `expected_keys`.
    ///
    /// If a newly added or rotated leaf is simply not yet present in `expected_keys`, rolls back
    /// the local group & storage atomically and returns `KtVerificationRequired(accounts)` so the
    /// caller can fetch fresh KT proofs and replay the Commit without losing the group.
    pub fn process_commit_verified(
        &mut self,
        scope: &str,
        commit_b64: &str,
        expected_keys: &BTreeMap<String, String>,
    ) -> Result<MessagingEpochSnapshot, CryptoError> {
        let scope = validate_scope(scope)?.to_string();
        let raw = decode_b64_bounded(commit_b64)?;
        let msg_in = MlsMessageIn::tls_deserialize_exact(&raw)
            .map_err(|e| CryptoError::Codec(e.to_string()))?;
        let proto_msg: ProtocolMessage = match msg_in.extract() {
            MlsMessageBodyIn::PrivateMessage(pm) => pm.into(),
            MlsMessageBodyIn::PublicMessage(_) => {
                return Err(CryptoError::UnexpectedMessage(
                    "plaintext PublicMessage rejected under PURE_CIPHERTEXT policy",
                ));
            }
            _ => return Err(CryptoError::UnexpectedMessage("expected MLS PrivateMessage")),
        };
        if proto_msg.content_type() != ContentType::Commit {
            return Err(CryptoError::UnexpectedMessage("expected MLS Commit"));
        }
        if proto_msg.group_id().as_slice() != scope.as_bytes() {
            return Err(CryptoError::GroupScopeMismatch);
        }

        let own_cred = self.own_credential.clone();
        let storage_snap = snapshot_provider_storage(&self.provider);
        let group = self.groups.get_mut(&scope).ok_or(CryptoError::NoGroup)?;
        if proto_msg.epoch() < group.epoch() {
            return Err(CryptoError::StaleEpoch);
        }
        if proto_msg.epoch() > group.epoch() {
            return Err(CryptoError::FutureEpoch);
        }
        if group.pending_commit().is_some() {
            return Err(CryptoError::PendingCommitExists);
        }

        let processed = group
            .process_message(&self.provider, proto_msg)
            .map_err(|e| CryptoError::Mls(format!("process_message: {e}")))?;
        let commit_sender_idx = match processed.sender() {
            Sender::Member(idx) => Some(*idx),
            _ => None,
        };
        match processed.into_content() {
            ProcessedMessageContent::StagedCommitMessage(staged) => {
                match validate_messaging_staged_commit(
                    &scope,
                    group,
                    &staged,
                    commit_sender_idx,
                    expected_keys,
                    &own_cred,
                ) {
                    Ok(()) => {}
                    Err(CryptoError::KtVerificationRequired(missing)) => {
                        restore_provider_storage(&self.provider, storage_snap);
                        if let Ok(Some(reloaded)) = MlsGroup::load(
                            self.provider.storage(),
                            &GroupId::from_slice(scope.as_bytes()),
                        ) {
                            self.groups.insert(scope.clone(), reloaded);
                        }
                        return Err(CryptoError::KtVerificationRequired(missing));
                    }
                    Err(err) => {
                        // Hard cryptographic mismatch / forbidden leaf: drop the poisoned group so
                        // the client never continues encrypting into a compromised epoch.
                        self.drop_group(&scope);
                        return Err(err);
                    }
                }
                if let Err(e) = group.merge_staged_commit(&self.provider, *staged) {
                    self.drop_group(&scope);
                    return Err(CryptoError::Mls(format!("merge_staged_commit: {e}")));
                }
                if !group.is_active() {
                    self.drop_group(&scope);
                    return Err(CryptoError::RemovedFromGroup);
                }
                if group.ciphersuite() != VOICE_CIPHERSUITE {
                    self.drop_group(&scope);
                    return Err(CryptoError::CiphersuiteDowngrade);
                }
                self.record_and_snapshot(&scope)
            }
            _ => {
                restore_provider_storage(&self.provider, storage_snap);
                if let Ok(Some(reloaded)) = MlsGroup::load(
                    self.provider.storage(),
                    &GroupId::from_slice(scope.as_bytes()),
                ) {
                    self.groups.insert(scope.clone(), reloaded);
                }
                Err(CryptoError::UnexpectedMessage("expected MLS Commit"))
            }
        }
    }

    /// Return all active scopes whose current MLS roster or 1:1 DM scope includes `account_id`.
    pub fn scopes_containing_account(&self, account_id: &str) -> Vec<String> {
        let mut out = Vec::new();
        for (scope, group) in &self.groups {
            if !group.is_active() {
                continue;
            }
            let in_roster = group.members().any(|m| {
                device_leaf_credential(&m.credential)
                    .is_some_and(|(_, acc, _)| acc == account_id)
            });
            let in_dm_pair = matches!(
                scope_account_policy(scope),
                ScopeAccountPolicy::OnlyTwo(a, b) if a == account_id || b == account_id
            );
            if in_roster || in_dm_pair {
                out.push(scope.clone());
            }
        }
        out
    }

    /// Verify every non-self member leaf currently in `scope` against KT-committed `(credential -> pubB64)`.
    pub fn verify_group_member_keys(
        &self,
        scope: &str,
        expected_keys: &BTreeMap<String, String>,
    ) -> Result<(), CryptoError> {
        let group = self.groups.get(scope).ok_or(CryptoError::NoGroup)?;
        for member in group.members() {
            let (raw_cred, _, _) =
                device_leaf_credential(&member.credential).ok_or(CryptoError::InvalidRoster)?;
            if raw_cred == self.own_credential {
                continue;
            }
            let actual = B64.encode(&member.signature_key);
            let Some(exp) = expected_keys.get(&raw_cred) else {
                return Err(CryptoError::InvalidRoster);
            };
            if !ct_eq(actual.as_bytes(), exp.trim().as_bytes()) {
                return Err(CryptoError::InvalidRoster);
            }
        }
        Ok(())
    }

    /// Sign a DM E2EE toggle action with this device's Ed25519 MLS identity key so peers can
    /// cryptographically verify participant-initiated downgrades instead of trusting unsigned server events.
    pub fn sign_dm_toggle(
        &self,
        scope: &str,
        enabled: bool,
        ts: u64,
    ) -> Result<String, CryptoError> {
        let scope = validate_scope(scope)?;
        let digest = dm_toggle_digest(scope, enabled, ts, &self.own_credential);
        let sig = self
            .signer
            .sign(&digest)
            .map_err(|e| CryptoError::Mls(format!("sign dm toggle: {e:?}")))?;
        Ok(B64.encode(sig))
    }

    /// Verify a participant-signed DM E2EE toggle against the actor device's active MLS leaf key
    /// (or a KT-verified fallback public key when no group exists yet).
    pub fn verify_dm_toggle(
        &self,
        scope: &str,
        actor_account: &str,
        actor_device: &str,
        enabled: bool,
        ts: u64,
        sig_b64: &str,
        kt_fallback_pub_b64: Option<&str>,
    ) -> Result<(), CryptoError> {
        let scope = validate_scope(scope)?;
        if !account_allowed_in_scope(scope, actor_account) {
            return Err(CryptoError::InvalidRoster);
        }
        let actor_cred = encode_device_credential(actor_account, actor_device)?;
        let kt_pub = kt_fallback_pub_b64
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let pub_b64: String = if actor_cred == self.own_credential {
            self.identity_pub_b64()
        } else if let Some(group) = self.groups.get(scope) {
            // When an active MLS group exists for this conversation, ONLY an active
            // member leaf of the group may sign a toggle (never a third-party device outside it).
            let group_leaf_pub = group
                .members()
                .find_map(|m| {
                    device_leaf_credential(&m.credential)
                        .filter(|(c, _, _)| c == &actor_cred)
                        .map(|_| B64.encode(&m.signature_key))
                })
                .ok_or(CryptoError::DecryptionFailed)?;
            if let Some(kp) = kt_pub {
                if !ct_eq(group_leaf_pub.as_bytes(), kp.as_bytes()) {
                    return Err(CryptoError::DecryptionFailed);
                }
            }
            group_leaf_pub
        } else {
            kt_pub.ok_or(CryptoError::DecryptionFailed)?
        };
        let pub_bytes = B64.decode(&pub_b64).map_err(|_| CryptoError::DecryptionFailed)?;
        let sig_bytes = B64.decode(sig_b64.trim()).map_err(|_| CryptoError::DecryptionFailed)?;
        let digest = dm_toggle_digest(scope, enabled, ts, &actor_cred);
        self.provider
            .crypto()
            .verify_signature(
                VOICE_CIPHERSUITE.signature_algorithm(),
                &digest,
                &pub_bytes,
                &sig_bytes,
            )
            .map_err(|_| CryptoError::DecryptionFailed)
    }

    /// Snapshot an active conversation's current MLS epoch, safety code, and verified device roster.
    pub fn snapshot(&self, scope: &str) -> Result<MessagingEpochSnapshot, CryptoError> {
        let group = self.groups.get(scope).ok_or(CryptoError::NoGroup)?;
        if !group.is_active() {
            return Err(CryptoError::RemovedFromGroup);
        }
        if group.ciphersuite() != VOICE_CIPHERSUITE {
            return Err(CryptoError::CiphersuiteDowngrade);
        }
        let mut devices = Vec::new();
        let mut seen_creds = BTreeSet::new();
        let mut account_set = BTreeSet::new();
        for member in group.members() {
            let (raw, acc, dev) =
                device_leaf_credential(&member.credential).ok_or(CryptoError::InvalidRoster)?;
            if !seen_creds.insert(raw.clone()) {
                return Err(CryptoError::InvalidRoster);
            }
            account_set.insert(acc.clone());
            devices.push(DeviceMember {
                account_id: acc,
                device_id: dev,
                credential: raw,
                signature_key_b64: B64.encode(&member.signature_key),
            });
        }
        devices.sort_by(|a, b| a.credential.cmp(&b.credential));
        let auth_bytes = group
            .export_secret(
                self.provider.crypto(),
                DM_AUTH_EXPORTER_LABEL,
                group.epoch_authenticator().as_slice(),
                48,
            )
            .map_err(|e| CryptoError::Mls(format!("export safety code: {e}")))?;

        Ok(MessagingEpochSnapshot {
            scope: scope.to_string(),
            epoch: group.epoch().as_u64(),
            suite: DM_MLS_SUITE_ID.to_string(),
            safety_code: format_privacy_code(&auth_bytes),
            accounts: account_set.into_iter().collect(),
            devices,
        })
    }

    /// Encrypt a UTF-8 JSON message payload for `scope` under the active epoch's exported message key.
    pub fn encrypt_message(
        &self,
        scope: &str,
        plaintext: &str,
    ) -> Result<EncryptedMessageEnvelope, CryptoError> {
        let scope = validate_scope(scope)?;
        if plaintext.len() > MAX_DM_PLAINTEXT_BYTES {
            return Err(CryptoError::PayloadTooLarge);
        }
        let group = self.groups.get(scope).ok_or(CryptoError::NoGroup)?;
        if !group.is_active() {
            return Err(CryptoError::RemovedFromGroup);
        }
        let epoch = group.epoch().as_u64();
        let key_b64 = self
            .epoch_keys
            .get(scope)
            .and_then(|m| m.get(&epoch))
            .ok_or(CryptoError::NoGroup)?;
        let epoch_key = decode_key32(key_b64)?;
        let iv = random_bytes::<12>()?;
        let msg_key = derive_message_key(&epoch_key, &iv)?;
        let aad = msg_aead_aad(scope, epoch, &self.account_id, &self.device_id);
        let cipher = Aes256Gcm::new_from_slice(&*msg_key)
            .map_err(|_| CryptoError::Codec("aes-256-gcm init failed".into()))?;
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&iv),
                Payload {
                    msg: plaintext.as_bytes(),
                    aad: &aad,
                },
            )
            .map_err(|_| CryptoError::Codec("message encryption failed".into()))?;
        let sig_digest = msg_sig_digest(&aad, &iv, &ct);
        let sig = self
            .signer
            .sign(&sig_digest)
            .map_err(|e| CryptoError::Mls(format!("sign message envelope: {e:?}")))?;
        Ok(EncryptedMessageEnvelope {
            v: ENVELOPE_VERSION,
            suite: DM_MLS_SUITE_ID.to_string(),
            epoch,
            sender_device: self.device_id.clone(),
            iv_b64: B64.encode(iv),
            ct_b64: B64.encode(ct),
            sig_b64: B64.encode(sig),
        })
    }

    /// Decrypt a historical message envelope for `scope` using active epoch state or imported
    /// keyring history. Verifies scope membership, epoch roster membership, and the sender device
    /// leaf's Ed25519 signature BEFORE AEAD decryption. Historical messages legitimately carry
    /// earlier epochs where a now-removed device was an active member; live incoming messages MUST
    /// use [`Self::decrypt_message_live`] to reject post-removal live injection.
    pub fn decrypt_message(
        &self,
        scope: &str,
        sender_account: &str,
        envelope: &EncryptedMessageEnvelope,
    ) -> Result<String, CryptoError> {
        self.decrypt_message_inner(scope, sender_account, envelope, true)
    }

    /// Decrypt a live incoming message envelope for `scope` with strict epoch-freshness and active
    /// member revocation enforcement: if an active MLS group exists for `scope`, rejects envelopes
    /// older than `current_epoch - 1` or signed by a device that is no longer an active member of
    /// the current epoch roster (preventing revoked/stolen devices from injecting new live messages
    /// under old epoch keys).
    pub fn decrypt_message_live(
        &self,
        scope: &str,
        sender_account: &str,
        envelope: &EncryptedMessageEnvelope,
    ) -> Result<String, CryptoError> {
        self.decrypt_message_inner(scope, sender_account, envelope, false)
    }

    fn decrypt_message_inner(
        &self,
        scope: &str,
        sender_account: &str,
        envelope: &EncryptedMessageEnvelope,
        allow_historical: bool,
    ) -> Result<String, CryptoError> {
        let scope = validate_scope(scope)?;
        if envelope.v != ENVELOPE_VERSION || envelope.suite != DM_MLS_SUITE_ID {
            return Err(CryptoError::CiphersuiteDowngrade);
        }
        let resolved_sender: String = if allow_historical && sender_account == "deleted" {
            // Historical group message whose author was anonymized to `"deleted"` on the server
            // (zero deleted-account ID persisted in server DB): recover the authenticated sender
            // strictly from our local MLS epoch roster by matching `envelope.sender_device`.
            let roster = self
                .epoch_sender_keys
                .get(scope)
                .and_then(|m| m.get(&envelope.epoch))
                .ok_or(CryptoError::DecryptionFailed)?;
            let mut matches = roster.keys().filter_map(|cred| {
                let (acc, dev) = parse_device_credential(cred)?;
                (dev == envelope.sender_device).then_some(acc)
            });
            let first = matches.next().ok_or(CryptoError::DecryptionFailed)?;
            if matches.next().is_some() {
                return Err(CryptoError::DecryptionFailed);
            }
            first
        } else {
            sender_account.to_string()
        };
        if !account_allowed_in_scope(scope, &resolved_sender) {
            return Err(CryptoError::DecryptionFailed);
        }
        let sender_cred = encode_device_credential(&resolved_sender, &envelope.sender_device)
            .map_err(|_| CryptoError::DecryptionFailed)?;
        if !allow_historical {
            let group = self.groups.get(scope).ok_or(CryptoError::NoGroup)?;
            if !group.is_active() {
                return Err(CryptoError::RemovedFromGroup);
            }
            let current_epoch = group.epoch().as_u64();
            if envelope.epoch > current_epoch {
                return Err(CryptoError::FutureEpoch);
            }
            if envelope.epoch.saturating_add(1) < current_epoch {
                return Err(CryptoError::StaleEpoch);
            }
            let active_in_current = self
                .epoch_sender_keys
                .get(scope)
                .and_then(|m| m.get(&current_epoch))
                .is_some_and(|r| r.contains_key(&sender_cred));
            if !active_in_current {
                return Err(CryptoError::DecryptionFailed);
            }
        }
        let sender_pub_b64 = self
            .epoch_sender_keys
            .get(scope)
            .and_then(|m| m.get(&envelope.epoch))
            .and_then(|r| r.get(&sender_cred))
            .ok_or(CryptoError::DecryptionFailed)?;
        let sender_pub = B64
            .decode(sender_pub_b64)
            .map_err(|_| CryptoError::DecryptionFailed)?;
        let sig_bytes = B64
            .decode(&envelope.sig_b64)
            .map_err(|_| CryptoError::DecryptionFailed)?;
        let key_b64 = self
            .epoch_keys
            .get(scope)
            .and_then(|m| m.get(&envelope.epoch))
            .ok_or(CryptoError::DecryptionFailed)?;
        let epoch_key = decode_key32(key_b64)?;
        let iv_vec = B64
            .decode(&envelope.iv_b64)
            .map_err(|e| CryptoError::Base64(e.to_string()))?;
        let iv: [u8; 12] = iv_vec
            .try_into()
            .map_err(|_| CryptoError::InvalidInput("message iv must be 12 bytes"))?;
        // Bound Base64 ciphertext length BEFORE allocating a decoded buffer.
        if envelope.ct_b64.len() > ((MAX_DM_PLAINTEXT_BYTES + 64) * 4) / 3 + 4 {
            return Err(CryptoError::PayloadTooLarge);
        }
        let ct = B64
            .decode(&envelope.ct_b64)
            .map_err(|e| CryptoError::Base64(e.to_string()))?;
        if ct.len() > MAX_DM_PLAINTEXT_BYTES + 64 {
            return Err(CryptoError::PayloadTooLarge);
        }
        let aad = msg_aead_aad(scope, envelope.epoch, &resolved_sender, &envelope.sender_device);
        let sig_digest = msg_sig_digest(&aad, &iv, &ct);
        self.provider
            .crypto()
            .verify_signature(
                VOICE_CIPHERSUITE.signature_algorithm(),
                &sig_digest,
                &sender_pub,
                &sig_bytes,
            )
            .map_err(|_| CryptoError::DecryptionFailed)?;
        let msg_key = derive_message_key(&epoch_key, &iv)?;
        let cipher = Aes256Gcm::new_from_slice(&*msg_key)
            .map_err(|_| CryptoError::Codec("aes-256-gcm init failed".into()))?;
        let pt = cipher
            .decrypt(
                Nonce::from_slice(&iv),
                Payload {
                    msg: &ct,
                    aad: &aad,
                },
            )
            .map_err(|_| CryptoError::DecryptionFailed)?;
        String::from_utf8(pt).map_err(|_| CryptoError::DecryptionFailed)
    }

    fn active_protected_epochs(&self) -> BTreeMap<String, u64> {
        self.groups
            .iter()
            .filter(|(_, g)| g.is_active())
            .map(|(s, g)| (s.clone(), g.epoch().as_u64()))
            .collect()
    }

    /// Export all known historical `(scope, epoch) -> (epoch_msg_key, sender_leaf_pubkeys)` as JSON for `AMK`-encrypted backup.
    /// Trims oldest non-active historical epochs if needed so the export stays under `MAX_KEYRING_EXPORT_BYTES`.
    pub fn export_keyring_json(&self) -> Result<String, CryptoError> {
        let protected = self.active_protected_epochs();
        let mut scopes = self.epoch_keys.clone();
        let mut sender_keys = self.epoch_sender_keys.clone();
        prune_all_epochs(&mut scopes, &mut sender_keys, &protected, MAX_KEYRING_EXPORT_BYTES);
        loop {
            let export = KeyringExport {
                v: KEYRING_VERSION,
                scopes: scopes.clone(),
                sender_keys: sender_keys.clone(),
            };
            let json = serde_json::to_string(&export)
                .map_err(|e| CryptoError::Codec(e.to_string()))?;
            if json.len() <= MAX_KEYRING_EXPORT_BYTES {
                return Ok(json);
            }
            if !evict_one_oldest_non_protected(&mut scopes, &mut sender_keys, &protected) {
                return Err(CryptoError::PayloadTooLarge);
            }
        }
    }

    /// Idempotently merge historical epoch keys and authenticated sender public keys from an unwrapped `AMK` keyring,
    /// protecting every active group's current epoch key and sender roster from eviction.
    pub fn merge_keyring_json(&mut self, json: &str) -> Result<usize, CryptoError> {
        let parsed: KeyringExport =
            serde_json::from_str(json).map_err(|e| CryptoError::Codec(e.to_string()))?;
        if parsed.v != KEYRING_VERSION {
            return Err(CryptoError::InvalidInput("unsupported keyring version"));
        }
        let protected = self.active_protected_epochs();
        let mut inserted = 0usize;
        for (scope, epochs) in parsed.scopes {
            if validate_scope(&scope).is_err() {
                continue;
            }
            let entry = self.epoch_keys.entry(scope).or_default();
            for (ep, key_b64) in epochs {
                if entry.contains_key(&ep) {
                    continue;
                }
                if decode_key32(&key_b64).is_ok() {
                    entry.insert(ep, key_b64);
                    inserted += 1;
                }
            }
        }
        for (scope, epochs) in parsed.sender_keys {
            if validate_scope(&scope).is_err() {
                continue;
            }
            let scope_entry = self.epoch_sender_keys.entry(scope).or_default();
            for (ep, roster) in epochs {
                let ep_entry = scope_entry.entry(ep).or_default();
                for (cred, pub_b64) in roster {
                    if ep_entry.contains_key(&cred) {
                        continue;
                    }
                    if parse_device_credential(&cred).is_some()
                        && B64.decode(&pub_b64).is_ok_and(|b| b.len() == 32)
                    {
                        ep_entry.insert(cred, pub_b64);
                    }
                }
            }
        }
        prune_all_epochs(
            &mut self.epoch_keys,
            &mut self.epoch_sender_keys,
            &protected,
            MAX_EPOCH_HISTORY_BYTES,
        );
        Ok(inserted)
    }

    /// Seal the complete OpenMLS storage, signing key, active groups, and epoch keys under `AMK`,
    /// enforcing an exact serialized byte ceiling below `MAX_VAULT_BLOB_BYTES` while never evicting
    /// any active group's current epoch.
    pub fn export_encrypted_state(
        &self,
        origin: &str,
        amk: &[u8; 32],
    ) -> Result<SealedBlob, CryptoError> {
        let mut storage_map = BTreeMap::new();
        {
            let guard = self
                .provider
                .storage()
                .values
                .read()
                .map_err(|_| CryptoError::Mls("storage lock poisoned".into()))?;
            for (k, v) in guard.iter() {
                storage_map.insert(B64.encode(k), B64.encode(v));
            }
        }
        let kp_hash_refs: Vec<KeyPackageRef> = self
            .kp_hash_refs
            .lock()
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default();
        let protected = self.active_protected_epochs();
        let mut epoch_keys = self.epoch_keys.clone();
        let mut epoch_sender_keys = self.epoch_sender_keys.clone();
        prune_all_epochs(
            &mut epoch_keys,
            &mut epoch_sender_keys,
            &protected,
            MAX_EPOCH_HISTORY_BYTES,
        );
        // Pure serialization: never mutates live OpenMLS storage or retained KeyPackages under `&self`.
        let bytes = loop {
            let snapshot = PersistedClientState {
                v: STATE_SNAPSHOT_VERSION,
                account_id: self.account_id.clone(),
                device_id: self.device_id.clone(),
                sig_pub_b64: B64.encode(self.signer.to_public_vec()),
                group_scopes: self.groups.keys().cloned().collect(),
                epoch_keys: epoch_keys.clone(),
                epoch_sender_keys: epoch_sender_keys.clone(),
                kp_hash_refs: kp_hash_refs.clone(),
                storage: storage_map.clone(),
            };
            let encoded = Zeroizing::new(
                serde_json::to_vec(&snapshot).map_err(|e| CryptoError::Codec(e.to_string()))?,
            );
            if encoded.len() <= MAX_STATE_SNAPSHOT_BYTES {
                break encoded;
            }
            if !evict_one_oldest_non_protected(&mut epoch_keys, &mut epoch_sender_keys, &protected) {
                return Err(CryptoError::PayloadTooLarge);
            }
        };
        let purpose = state_blob_purpose(&self.device_id);
        seal_vault_blob(origin, &self.account_id, &purpose, amk, &bytes)
    }

    /// Restore a previously sealed `MessagingMlsClient` across reload or desktop restart,
    /// strictly verifying both `expected_account_id` and `expected_device_id` via AEAD AAD.
    pub fn import_encrypted_state(
        origin: &str,
        expected_account_id: &str,
        expected_device_id: &str,
        amk: &[u8; 32],
        sealed: &SealedBlob,
    ) -> Result<Self, CryptoError> {
        let purpose = state_blob_purpose(expected_device_id);
        let raw = Zeroizing::new(open_vault_blob(
            origin,
            expected_account_id,
            &purpose,
            amk,
            sealed,
        )?);
        let state: PersistedClientState =
            serde_json::from_slice(&raw).map_err(|e| CryptoError::Codec(e.to_string()))?;
        if state.v != STATE_SNAPSHOT_VERSION
            || state.account_id != expected_account_id
            || state.device_id != expected_device_id
        {
            return Err(CryptoError::DecryptionFailed);
        }
        let own_credential = encode_device_credential(&state.account_id, &state.device_id)?;
        let provider = OpenMlsRustCrypto::default();
        {
            let mut guard = provider
                .storage()
                .values
                .write()
                .map_err(|_| CryptoError::Mls("storage lock poisoned".into()))?;
            for (k_b64, v_b64) in state.storage {
                let k = B64
                    .decode(k_b64)
                    .map_err(|e| CryptoError::Base64(e.to_string()))?;
                let v = B64
                    .decode(v_b64)
                    .map_err(|e| CryptoError::Base64(e.to_string()))?;
                guard.insert(k, v);
            }
        }
        let sig_pub = B64
            .decode(&state.sig_pub_b64)
            .map_err(|e| CryptoError::Base64(e.to_string()))?;
        let signer = SignatureKeyPair::read(
            provider.storage(),
            &sig_pub,
            VOICE_CIPHERSUITE.signature_algorithm(),
        )
        .ok_or(CryptoError::DecryptionFailed)?;
        let credential_with_key = CredentialWithKey {
            credential: BasicCredential::new(own_credential.as_bytes().to_vec()).into(),
            signature_key: sig_pub.into(),
        };
        let mut groups = BTreeMap::new();
        let mut dropped_scopes = Vec::new();
        for scope in state.group_scopes {
            // Isolate per-group load errors and report every skipped/pruned scope via
            // `take_dropped_scopes()` so callers explicitly trigger Sync/Welcome re-join.
            match MlsGroup::load(provider.storage(), &GroupId::from_slice(scope.as_bytes())) {
                Ok(Some(loaded)) if loaded.is_active() && loaded.ciphersuite() == VOICE_CIPHERSUITE => {
                    groups.insert(scope, loaded);
                }
                Ok(Some(mut bad)) => {
                    let _ = bad.delete(provider.storage());
                    purge_orphan_group_storage(&provider, &GroupId::from_slice(scope.as_bytes()));
                    dropped_scopes.push(scope);
                }
                _ => {
                    purge_orphan_group_storage(&provider, &GroupId::from_slice(scope.as_bytes()));
                    dropped_scopes.push(scope);
                }
            }
        }
        let kp_hash_refs: VecDeque<KeyPackageRef> = state.kp_hash_refs.into_iter().collect();
        Ok(Self {
            account_id: state.account_id,
            device_id: state.device_id,
            own_credential,
            provider,
            credential_with_key,
            signer,
            groups,
            epoch_keys: state.epoch_keys,
            epoch_sender_keys: state.epoch_sender_keys,
            kp_hash_refs: Mutex::new(kp_hash_refs),
            dropped_scopes,
        })
    }

    /// Explicitly drop a local group from memory & OpenMLS storage (used on bootstrap CAS conflict).
    pub fn drop_group_state(&mut self, scope: &str) {
        self.drop_group(scope);
    }

    fn record_and_snapshot(&mut self, scope: &str) -> Result<MessagingEpochSnapshot, CryptoError> {
        let group = self.groups.get(scope).ok_or(CryptoError::NoGroup)?;
        let epoch = group.epoch().as_u64();
        let exported = Zeroizing::new(
            group
                .export_secret(
                    self.provider.crypto(),
                    DM_MSG_EXPORTER_LABEL,
                    scope.as_bytes(),
                    32,
                )
                .map_err(|e| CryptoError::Mls(format!("export dm epoch key: {e}")))?,
        );
        let mut sender_roster = BTreeMap::new();
        for member in group.members() {
            if let Some((raw_cred, _, _)) = device_leaf_credential(&member.credential) {
                sender_roster.insert(raw_cred, B64.encode(&member.signature_key));
            }
        }
        let protected = self.active_protected_epochs();
        self.epoch_keys
            .entry(scope.to_string())
            .or_default()
            .insert(epoch, B64.encode(&*exported));
        self.epoch_sender_keys
            .entry(scope.to_string())
            .or_default()
            .insert(epoch, sender_roster);
        prune_all_epochs(
            &mut self.epoch_keys,
            &mut self.epoch_sender_keys,
            &protected,
            MAX_EPOCH_HISTORY_BYTES,
        );
        self.snapshot(scope)
    }

    fn drop_group(&mut self, scope: &str) {
        if let Some(mut g) = self.groups.remove(scope) {
            // If dropping an uncommitted epoch-0 bootstrap group (e.g. CAS conflict), purge its
            // never-published epoch-0 key so it never pollutes exported/merged keyrings.
            if g.epoch().as_u64() == 0 {
                if let Some(m) = self.epoch_keys.get_mut(scope) {
                    m.remove(&0);
                    if m.is_empty() {
                        self.epoch_keys.remove(scope);
                    }
                }
                if let Some(m) = self.epoch_sender_keys.get_mut(scope) {
                    m.remove(&0);
                    if m.is_empty() {
                        self.epoch_sender_keys.remove(scope);
                    }
                }
            }
            let _ = g.delete(self.provider.storage());
        }
        purge_orphan_group_storage(&self.provider, &GroupId::from_slice(scope.as_bytes()));
    }

    fn validate_device_key_package(&self, raw_kp: &str) -> Result<(String, String, KeyPackage), CryptoError> {
        let raw = decode_b64_bounded(raw_kp)?;
        let msg_in = MlsMessageIn::tls_deserialize_exact(&raw)
            .map_err(|e| CryptoError::Codec(e.to_string()))?;
        let kp_in = match msg_in.extract() {
            MlsMessageBodyIn::KeyPackage(kp) => kp,
            _ => return Err(CryptoError::UnexpectedMessage("expected MLS KeyPackage")),
        };
        let kp = kp_in
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(|e| CryptoError::Mls(format!("validate key package: {e}")))?;
        if kp.ciphersuite() != VOICE_CIPHERSUITE {
            return Err(CryptoError::CiphersuiteDowngrade);
        }
        let (cred, _, _) = device_leaf_credential(kp.leaf_node().credential())
            .ok_or(CryptoError::InvalidInput("key package missing valid device credential"))?;
        let sig_pub_b64 = B64.encode(kp.leaf_node().signature_key().as_slice());
        Ok((cred, sig_pub_b64, kp))
    }
}

fn dm_toggle_digest(scope: &str, enabled: bool, ts: u64, actor_credential: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"rooftop-dm-toggle-v1:");
    h.update((scope.len() as u64).to_be_bytes());
    h.update(scope.as_bytes());
    h.update([if enabled { 1u8 } else { 0u8 }]);
    h.update(ts.to_be_bytes());
    h.update((actor_credential.len() as u64).to_be_bytes());
    h.update(actor_credential.as_bytes());
    h.finalize().into()
}

fn snapshot_provider_storage(provider: &OpenMlsRustCrypto) -> Vec<(Vec<u8>, Vec<u8>)> {
    provider
        .storage()
        .values
        .read()
        .map(|g| g.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default()
}

fn restore_provider_storage(provider: &OpenMlsRustCrypto, entries: Vec<(Vec<u8>, Vec<u8>)>) {
    if let Ok(mut guard) = provider.storage().values.write() {
        guard.clear();
        for (k, v) in entries {
            guard.insert(k, v);
        }
    }
}

/// Extract and return all OpenMLS `MemoryStorage` entries belonging to `group_id` so a Welcome
/// replacing a lower-epoch or unconfirmed bootstrap group can be staged cleanly.
fn stash_group_storage(provider: &OpenMlsRustCrypto, group_id: &GroupId) -> Vec<(Vec<u8>, Vec<u8>)> {
    let Ok(gid_json) = serde_json::to_vec(group_id) else {
        return Vec::new();
    };
    if gid_json.is_empty() {
        return Vec::new();
    }
    let mut stashed = Vec::new();
    if let Ok(mut guard) = provider.storage().values.write() {
        let keys: Vec<Vec<u8>> = guard
            .keys()
            .filter(|k| {
                let is_group_key = OPENMLS_GROUP_LABELS.iter().any(|lbl| k.starts_with(lbl));
                is_group_key && k.windows(gid_json.len()).any(|w| w == gid_json.as_slice())
            })
            .cloned()
            .collect();
        for k in keys {
            if let Some(v) = guard.remove(&k) {
                stashed.push((k, v));
            }
        }
    }
    stashed
}

const OPENMLS_GROUP_LABELS: &[&[u8]] = &[
    b"EpochKeyPairs",
    b"Tree",
    b"GroupContext",
    b"InterimTranscriptHash",
    b"ConfirmationTag",
    b"MlsGroupJoinConfig",
    b"OwnLeafNodes",
    b"GroupState",
    b"QueuedProposal",
    b"ProposalQueueRefs",
    b"OwnLeafNodeIndex",
    b"EpochSecrets",
    b"ResumptionPsk",
    b"MessageSecrets",
];

/// Purge all OpenMLS `MemoryStorage` entries belonging to `group_id`, even when `MlsGroup::load`
/// fails on partially corrupted rows, so dead/corrupt group state is never re-exported.
fn purge_orphan_group_storage(provider: &OpenMlsRustCrypto, group_id: &GroupId) {
    let _ = stash_group_storage(provider, group_id);
}

fn decode_key32(b64: &str) -> Result<Zeroizing<[u8; 32]>, CryptoError> {
    let raw = Zeroizing::new(
        B64.decode(b64)
            .map_err(|e| CryptoError::Base64(e.to_string()))?,
    );
    if raw.len() != 32 {
        return Err(CryptoError::InvalidInput("epoch key must be 32 bytes"));
    }
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&raw);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::generate_amk;

    const DM_SCOPE: &str = "rooftop-dm-v1:18:https://rooftop.gg:a-alice:a-bob";
    const OTHER_SCOPE: &str = "rooftop-dm-v1:18:https://rooftop.gg:a-alice:a-carol";

    fn keys_map(clients: &[&MessagingMlsClient]) -> BTreeMap<String, String> {
        let mut m = BTreeMap::new();
        for c in clients {
            m.insert(c.own_credential().to_string(), c.identity_pub_b64());
        }
        m
    }

    /// A phone or a PC whose clock is a whole time zone off still gets the private messages sent to it, and sends its own.
    #[test]
    fn private_messages_go_through_whatever_the_clocks_say() {
        use crate::tests::{CLOCK_OFF, HOUR};
        for off in [-26 * HOUR, -HOUR - 2, HOUR + 2, 26 * HOUR] {
            for opener_is_off in [true, false] {
                CLOCK_OFF.set(if opener_is_off { off } else { 0 });
                let mut alice = MessagingMlsClient::new("a-alice", "d-desktop").unwrap();
                alice.create_group(DM_SCOPE).unwrap();
                CLOCK_OFF.set(if opener_is_off { 0 } else { off });
                let mut bob = MessagingMlsClient::new("a-bob", "d-phone").unwrap();
                let key_package = bob.generate_key_packages(1).unwrap().remove(0);
                CLOCK_OFF.set(0);
                let device = PendingDeviceKeyPackage {
                    account_id: "a-bob".into(),
                    device_id: "d-phone".into(),
                    key_package,
                    expected_identity_pub: Some(bob.identity_pub_b64()),
                };
                let staged = alice.stage_sync_devices(DM_SCOPE, &[device], &[]).unwrap().commit.expect("let in, a clock off");
                let theirs = alice.commit_confirmed(DM_SCOPE).unwrap();
                let ours = bob
                    .join_from_welcome_verified(DM_SCOPE, staged.welcome_b64.as_deref().unwrap(), &keys_map(&[&alice]))
                    .unwrap();
                assert_eq!(ours.safety_code, theirs.safety_code);
            }
        }
    }

    #[test]
    fn device_credential_encoding_is_collision_free() {
        let c1 = encode_device_credential("a:1", "d").unwrap();
        let c2 = encode_device_credential("a", "1:d").unwrap();
        assert_ne!(c1, c2);
        assert_eq!(parse_device_credential(&c1), Some(("a:1".into(), "d".into())));
        assert_eq!(parse_device_credential(&c2), Some(("a".into(), "1:d".into())));
    }

    #[test]
    fn multi_device_xwing_dm_persistence_aad_and_history_recovery() {
        let mut alice = MessagingMlsClient::new("a-alice", "d-desktop").unwrap();
        let mut bob_phone = MessagingMlsClient::new("a-bob", "d-phone").unwrap();
        let bob_kps = bob_phone.generate_key_packages(4).unwrap();
        assert_eq!(bob_kps.len(), 4);

        // 1. Alice creates DM group and adds Bob's phone (offline KeyPackage)
        let s0 = alice.create_group(DM_SCOPE).unwrap();
        assert_eq!(s0.epoch, 0);
        let staged = alice
            .stage_sync_devices(
                DM_SCOPE,
                &[PendingDeviceKeyPackage {
                    account_id: "a-bob".into(),
                    device_id: "d-phone".into(),
                    key_package: bob_kps[0].clone(),
                    expected_identity_pub: Some(bob_phone.identity_pub_b64()),
                }],
                &[],
            )
            .unwrap()
            .commit
            .expect("commit staged");
        let a1 = alice.commit_confirmed(DM_SCOPE).unwrap();
        let b1 = bob_phone
            .join_from_welcome_verified(
                DM_SCOPE,
                staged.welcome_b64.as_deref().unwrap(),
                &keys_map(&[&alice]),
            )
            .unwrap();
        assert_eq!(a1.epoch, 1);
        assert_eq!(a1.safety_code, b1.safety_code);
        assert_eq!(a1.accounts, vec!["a-alice", "a-bob"]);

        // 2. Alice encrypts a DM message; Bob decrypts it; cross-scope or forged sender fails AAD!
        let env1 = alice
            .encrypt_message(DM_SCOPE, r#"{"text":"salut post-quantique"}"#)
            .unwrap();
        assert_eq!(
            bob_phone.decrypt_message(DM_SCOPE, "a-alice", &env1).unwrap(),
            r#"{"text":"salut post-quantique"}"#
        );
        assert!(matches!(
            bob_phone.decrypt_message(OTHER_SCOPE, "a-alice", &env1),
            Err(CryptoError::DecryptionFailed)
        ));
        assert!(matches!(
            bob_phone.decrypt_message(DM_SCOPE, "a-eve", &env1),
            Err(CryptoError::DecryptionFailed)
        ));

        // 3. Persist Bob's phone full OpenMLS state encrypted under Bob's AMK and restore after "restart"
        let bob_amk = generate_amk().unwrap();
        let sealed_state = bob_phone
            .export_encrypted_state("https://rooftop.gg", &bob_amk)
            .unwrap();
        // Cross-device state replay (feeding d-phone's blob to d-laptop) MUST fail AEAD verification
        assert!(matches!(
            MessagingMlsClient::import_encrypted_state(
                "https://rooftop.gg",
                "a-bob",
                "d-laptop",
                &bob_amk,
                &sealed_state,
            ),
            Err(CryptoError::DecryptionFailed)
        ));
        let mut bob_restored = MessagingMlsClient::import_encrypted_state(
            "https://rooftop.gg",
            "a-bob",
            "d-phone",
            &bob_amk,
            &sealed_state,
        )
        .unwrap();
        assert_eq!(
            bob_restored.decrypt_message(DM_SCOPE, "a-alice", &env1).unwrap(),
            r#"{"text":"salut post-quantique"}"#
        );

        // 4. Bob logs in on a BRAND-NEW laptop: unwraps AMK keyring -> decrypts historical epoch 1 immediately,
        //    and Bob's phone adds Bob's laptop leaf into epoch 2 for future Forward Secrecy & PCS!
        let mut bob_laptop = MessagingMlsClient::new("a-bob", "d-laptop").unwrap();
        let keyring_json = bob_restored.export_keyring_json().unwrap();
        assert_eq!(bob_laptop.merge_keyring_json(&keyring_json).unwrap(), 1);
        assert_eq!(
            bob_laptop.decrypt_message(DM_SCOPE, "a-alice", &env1).unwrap(),
            r#"{"text":"salut post-quantique"}"#
        );

        let laptop_kp = bob_laptop.generate_key_packages(1).unwrap().pop().unwrap();
        let staged2 = bob_restored
            .stage_sync_devices(
                DM_SCOPE,
                &[PendingDeviceKeyPackage {
                    account_id: "a-bob".into(),
                    device_id: "d-laptop".into(),
                    key_package: laptop_kp,
                    expected_identity_pub: Some(bob_laptop.identity_pub_b64()),
                }],
                &[],
            )
            .unwrap()
            .commit
            .unwrap();
        let b2 = bob_restored.commit_confirmed(DM_SCOPE).unwrap();
        let a2 = alice
            .process_commit_verified(DM_SCOPE, &staged2.commit_b64, &keys_map(&[&bob_restored, &bob_laptop]))
            .unwrap();
        let l2 = bob_laptop
            .join_from_welcome_verified(
                DM_SCOPE,
                staged2.welcome_b64.as_deref().unwrap(),
                &keys_map(&[&alice, &bob_restored]),
            )
            .unwrap();
        assert_eq!(a2.epoch, 2);
        assert_eq!(a2.safety_code, b2.safety_code);
        assert_eq!(b2.safety_code, l2.safety_code);
        assert_eq!(a2.devices.len(), 3);

        // Laptop sends in epoch 2 -> Alice and Bob's phone both decrypt
        let env2 = bob_laptop
            .encrypt_message(DM_SCOPE, r#"{"text":"depuis le laptop"}"#)
            .unwrap();
        assert_eq!(env2.epoch, 2);
        assert_eq!(
            alice.decrypt_message(DM_SCOPE, "a-bob", &env2).unwrap(),
            r#"{"text":"depuis le laptop"}"#
        );
        assert_eq!(
            bob_restored.decrypt_message(DM_SCOPE, "a-bob", &env2).unwrap(),
            r#"{"text":"depuis le laptop"}"#
        );
    }

    #[test]
    fn messaging_rejects_cross_scope_welcome_and_forged_device_credential() {
        let mut alice = MessagingMlsClient::new("a-alice", "d-1").unwrap();
        let mut bob = MessagingMlsClient::new("a-bob", "d-1").unwrap();
        let eve = MessagingMlsClient::new("a-eve", "d-1").unwrap();

        alice.create_group(DM_SCOPE).unwrap();
        let bob_kp = bob.generate_key_packages(1).unwrap().pop().unwrap();
        let eve_kp = eve.generate_key_packages(1).unwrap().pop().unwrap();

        // Eve tries to submit her KP claimed as Bob's device -> rejected; Bob's real KP succeeds
        let res = alice
            .stage_sync_devices(
                DM_SCOPE,
                &[
                    PendingDeviceKeyPackage {
                        account_id: "a-bob".into(),
                        device_id: "d-fake".into(),
                        key_package: eve_kp,
                        expected_identity_pub: None,
                    },
                    PendingDeviceKeyPackage {
                        account_id: "a-bob".into(),
                        device_id: "d-1".into(),
                        key_package: bob_kp,
                        expected_identity_pub: Some(bob.identity_pub_b64()),
                    },
                ],
                &[],
            )
            .unwrap();
        let staged = res.commit.unwrap();
        assert_eq!(staged.rejected_credentials.len(), 1);
        assert_eq!(staged.added_credentials.len(), 1);

        // Cross-scope Welcome replay is cryptographically rejected
        let welcome = staged.welcome_b64.unwrap();
        assert!(matches!(
            bob.join_from_welcome_verified(OTHER_SCOPE, &welcome, &keys_map(&[&alice])),
            Err(CryptoError::GroupScopeMismatch)
        ));
    }

    #[test]
    fn messaging_blocks_intruder_in_1on1_scope_and_rejects_sender_impersonation() {
        let mut alice = MessagingMlsClient::new("a-alice", "d-alice").unwrap();
        let mut bob = MessagingMlsClient::new("a-bob", "d-bob").unwrap();
        let eve = MessagingMlsClient::new("a-eve", "d-eve").unwrap();

        alice.create_group(DM_SCOPE).unwrap();
        let bob_kp = bob.generate_key_packages(1).unwrap().pop().unwrap();
        let eve_kp = eve.generate_key_packages(1).unwrap().pop().unwrap();

        // Attempting to add an unauthorized 3rd account (`a-eve`) into a 1:1 DM scope is rejected
        let sync_res = alice
            .stage_sync_devices(
                DM_SCOPE,
                &[
                    PendingDeviceKeyPackage {
                        account_id: "a-eve".into(),
                        device_id: "d-eve".into(),
                        key_package: eve_kp,
                        expected_identity_pub: None,
                    },
                    PendingDeviceKeyPackage {
                        account_id: "a-bob".into(),
                        device_id: "d-bob".into(),
                        key_package: bob_kp,
                        expected_identity_pub: Some(bob.identity_pub_b64()),
                    },
                ],
                &[],
            )
            .unwrap();
        assert_eq!(sync_res.rejected_credentials.len(), 1);
        let staged = sync_res.commit.unwrap();
        assert_eq!(staged.added_credentials.len(), 1);
        alice.commit_confirmed(DM_SCOPE).unwrap();
        bob.join_from_welcome_verified(
            DM_SCOPE,
            staged.welcome_b64.as_deref().unwrap(),
            &keys_map(&[&alice]),
        )
        .unwrap();

        // Bob sends a legitimate Ed25519-signed encrypted message
        let bob_env = bob.encrypt_message(DM_SCOPE, r#"{"text":"authentic"}"#).unwrap();
        assert_eq!(
            alice.decrypt_message(DM_SCOPE, "a-bob", &bob_env).unwrap(),
            r#"{"text":"authentic"}"#
        );

        // Even though Bob holds the exact epoch key, relabeling Bob's envelope as Alice fails Ed25519 verification
        let mut forged = bob_env.clone();
        forged.sender_device = "d-alice".into();
        assert!(matches!(
            alice.decrypt_message(DM_SCOPE, "a-alice", &forged),
            Err(CryptoError::DecryptionFailed)
        ));

        // Tampering with the Ed25519 signature bytes fails before AEAD decryption
        let mut bad_sig = bob_env.clone();
        let mut raw_sig = B64.decode(&bad_sig.sig_b64).unwrap();
        raw_sig[0] ^= 0xFF;
        bad_sig.sig_b64 = B64.encode(raw_sig);
        assert!(matches!(
            alice.decrypt_message(DM_SCOPE, "a-bob", &bad_sig),
            Err(CryptoError::DecryptionFailed)
        ));

        // Malformed 1:1 DM scope fails CLOSED (never treated as unrestricted)
        assert!(!account_allowed_in_scope("rooftop-dm-v1:18:https://rooftop.gg:a:1:b", "a-eve"));
        assert!(!account_allowed_in_scope("rooftop-dm-v1:018:https://rooftop.gg:a-alice:a-bob", "a-alice"));
        assert!(!account_allowed_in_scope("bogus-scope", "a-alice"));

        // Removing Bob's device blocks live injection from Bob's old epoch key while preserving history reads
        let bob_cred = encode_device_credential("a-bob", "d-bob").unwrap();
        let rm_staged = alice
            .stage_sync_devices(DM_SCOPE, &[], &[bob_cred])
            .unwrap()
            .commit
            .unwrap();
        assert_eq!(rm_staged.removed_credentials.len(), 1);
        alice.commit_confirmed(DM_SCOPE).unwrap();
        let stale_bob_env = bob.encrypt_message(DM_SCOPE, r#"{"text":"post-revocation replay"}"#).unwrap();
        assert!(matches!(
            alice.decrypt_message_live(DM_SCOPE, "a-bob", &stale_bob_env),
            Err(CryptoError::DecryptionFailed)
        ));
        assert_eq!(
            alice.decrypt_message(DM_SCOPE, "a-bob", &bob_env).unwrap(),
            r#"{"text":"authentic"}"#
        );
    }

    #[test]
    fn long_device_id_state_persistence_and_epoch_pruning_bound_blob_size() {
        // Device IDs up to 128 bytes (> 44 bytes) must seal and restore cleanly via hashed purpose.
        let long_dev = "d-".to_string() + &"x".repeat(90);
        let mut alice = MessagingMlsClient::new("a-alice", &long_dev).unwrap();
        alice.create_group(DM_SCOPE).unwrap();
        let amk = generate_amk().unwrap();
        let sealed = alice.export_encrypted_state("https://rooftop.gg", &amk).unwrap();
        let restored = MessagingMlsClient::import_encrypted_state(
            "https://rooftop.gg",
            "a-alice",
            &long_dev,
            &amk,
            &sealed,
        )
        .unwrap();
        assert!(restored.has_group(DM_SCOPE));

        // Merging > MAX_RETAINED_EPOCHS_PER_SCOPE epochs compacts deterministically while protecting
        // the active group's current epoch (epoch 0) and sender roster from eviction.
        let mut scopes = BTreeMap::new();
        let mut eps = BTreeMap::new();
        let key_b64 = B64.encode([7u8; 32]);
        for ep in 0..(MAX_RETAINED_EPOCHS_PER_SCOPE as u64 + 32) {
            eps.insert(ep, key_b64.clone());
        }
        scopes.insert(DM_SCOPE.to_string(), eps);
        let big_keyring = serde_json::to_string(&KeyringExport {
            v: KEYRING_VERSION,
            scopes,
            sender_keys: BTreeMap::new(),
        })
        .unwrap();
        alice.merge_keyring_json(&big_keyring).unwrap();
        let kept = alice.epoch_keys.get(DM_SCOPE).unwrap();
        assert_eq!(kept.len(), MAX_RETAINED_EPOCHS_PER_SCOPE);
        assert!(kept.contains_key(&0), "active epoch 0 must be protected");
        assert!(kept.contains_key(&(MAX_RETAINED_EPOCHS_PER_SCOPE as u64 + 31)));
        assert!(!kept.contains_key(&1), "oldest non-active epoch 1 must be evicted");
        // Alice can still encrypt and live-decrypt at her protected active epoch 0.
        let env = alice.encrypt_message(DM_SCOPE, r#"{"text":"still active"}"#).unwrap();
        assert_eq!(
            alice.decrypt_message_live(DM_SCOPE, "a-alice", &env).unwrap(),
            r#"{"text":"still active"}"#
        );
        // Live decrypt of a future epoch must return FutureEpoch (retryable), never StaleEpoch.
        let mut future_env = env.clone();
        future_env.epoch = 1;
        assert!(matches!(
            alice.decrypt_message_live(DM_SCOPE, "a-alice", &future_env),
            Err(CryptoError::FutureEpoch)
        ));

        // Repeated unclaimed KeyPackage refills prune oldest bundles from OpenMLS storage beyond MAX_RETAINED_KEY_PACKAGES.
        for _ in 0..8 {
            alice.generate_key_packages(16).unwrap();
        }
        let live_kp_count = alice.kp_hash_refs.lock().unwrap().len();
        assert_eq!(live_kp_count, MAX_RETAINED_KEY_PACKAGES);
        let sealed_after_refills = alice.export_encrypted_state("https://rooftop.gg", &amk).unwrap();
        let len_after_8 = sealed_after_refills.ct_b64.len();
        // Another 4 refills must stay strictly bounded (no monotonic growth).
        for _ in 0..4 {
            alice.generate_key_packages(16).unwrap();
        }
        let sealed_after_12 = alice.export_encrypted_state("https://rooftop.gg", &amk).unwrap();
        assert!(sealed_after_12.ct_b64.len() <= len_after_8 + 8192);
        assert!(sealed_after_12.ct_b64.len() < 4_000_000);
        // Historical decrypt of a deleted author recovers sender from local epoch roster without server DB retaining account ID.
        assert_eq!(
            alice.decrypt_message(DM_SCOPE, "deleted", &env).unwrap(),
            r#"{"text":"still active"}"#
        );

        // Corrupting a persisted group's OpenMLS storage row causes import_encrypted_state to report it
        // in dropped_scopes AND purge all orphan OpenMLS storage rows so re-export never leaks dead rows.
        let mut raw_snapshot: PersistedClientState = serde_json::from_slice(
            &crate::vault::open_vault_blob(
                "https://rooftop.gg",
                "a-alice",
                &state_blob_purpose(&long_dev),
                &amk,
                &sealed_after_12,
            )
            .unwrap(),
        )
        .unwrap();
        let gid_json = serde_json::to_vec(&GroupId::from_slice(DM_SCOPE.as_bytes())).unwrap();
        let mut corrupted_count = 0usize;
        for (k_b64, v_b64) in raw_snapshot.storage.iter_mut() {
            let k = B64.decode(k_b64).unwrap();
            if k.starts_with(b"GroupState") && k.windows(gid_json.len()).any(|w| w == gid_json.as_slice()) {
                *v_b64 = B64.encode(b"not-valid-json-group-state");
                corrupted_count += 1;
            }
        }
        assert!(corrupted_count > 0);
        let tampered_blob = crate::vault::seal_vault_blob(
            "https://rooftop.gg",
            "a-alice",
            &state_blob_purpose(&long_dev),
            &amk,
            &serde_json::to_vec(&raw_snapshot).unwrap(),
        )
        .unwrap();
        let mut recovered = MessagingMlsClient::import_encrypted_state(
            "https://rooftop.gg",
            "a-alice",
            &long_dev,
            &amk,
            &tampered_blob,
        )
        .unwrap();
        assert_eq!(recovered.take_dropped_scopes(), vec![DM_SCOPE.to_string()]);
        assert!(!recovered.has_group(DM_SCOPE));
        let re_exported = recovered.export_encrypted_state("https://rooftop.gg", &amk).unwrap();
        let clean_snapshot: PersistedClientState = serde_json::from_slice(
            &crate::vault::open_vault_blob(
                "https://rooftop.gg",
                "a-alice",
                &state_blob_purpose(&long_dev),
                &amk,
                &re_exported,
            )
            .unwrap(),
        )
        .unwrap();
        assert!(clean_snapshot.group_scopes.is_empty());
        let orphan_rows = clean_snapshot
            .storage
            .keys()
            .filter(|k_b64| {
                let k = B64.decode(k_b64).unwrap();
                k.windows(gid_json.len()).any(|w| w == gid_json.as_slice())
            })
            .count();
        assert_eq!(orphan_rows, 0, "all orphan storage rows for dropped group must be purged");
    }

    #[test]
    fn rejects_kt_mismatched_key_package_and_forged_welcome_hijack_and_verifies_signed_toggle() {
        let mut alice = MessagingMlsClient::new("a-alice", "d-alice").unwrap();
        let mut bob_real = MessagingMlsClient::new("a-bob", "d-bob").unwrap();
        // Attacker mints a rogue KeyPackage carrying Bob's EXACT credential string (`a-bob:d-bob`)
        let mut bob_attacker = MessagingMlsClient::new("a-bob", "d-bob").unwrap();

        alice.create_group(DM_SCOPE).unwrap();
        let attacker_kp = bob_attacker.generate_key_packages(1).unwrap().pop().unwrap();
        let real_kp = bob_real.generate_key_packages(1).unwrap().pop().unwrap();

        // #1: Malicious server serves Bob's real KT identityPub alongside attacker's KeyPackage -> REJECTED!
        let bad_sync = alice
            .stage_sync_devices(
                DM_SCOPE,
                &[PendingDeviceKeyPackage {
                    account_id: "a-bob".into(),
                    device_id: "d-bob".into(),
                    key_package: attacker_kp,
                    expected_identity_pub: Some(bob_real.identity_pub_b64()),
                }],
                &[],
            )
            .unwrap();
        assert!(bad_sync.commit.is_none());
        assert_eq!(bad_sync.rejected_credentials.len(), 1);

        // Legitimate KT-matching KeyPackage succeeds
        let good_sync = alice
            .stage_sync_devices(
                DM_SCOPE,
                &[PendingDeviceKeyPackage {
                    account_id: "a-bob".into(),
                    device_id: "d-bob".into(),
                    key_package: real_kp,
                    expected_identity_pub: Some(bob_real.identity_pub_b64()),
                }],
                &[],
            )
            .unwrap()
            .commit
            .expect("KT-matching KP must succeed");
        alice.commit_confirmed(DM_SCOPE).unwrap();
        let mut bob_expected = BTreeMap::new();
        bob_expected.insert(alice.own_credential().to_string(), alice.identity_pub_b64());
        // C1: Joining with an EMPTY KT map MUST fail with KtVerificationRequired AND preserve the KeyPackage!
        let welcome_str = good_sync.welcome_b64.as_deref().unwrap();
        assert!(matches!(
            bob_real.join_from_welcome_verified(DM_SCOPE, welcome_str, &BTreeMap::new()),
            Err(CryptoError::KtVerificationRequired(ref accs)) if accs == &vec!["a-alice".to_string()]
        ));
        // Now supplying Alice's KT-verified key succeeds on the EXACT SAME Welcome (KeyPackage preserved!).
        bob_real
            .join_from_welcome_verified(DM_SCOPE, welcome_str, &bob_expected)
            .unwrap();

        // #5 + C1: Forged higher-epoch Welcome from rogue "a-bob:d-bob" trying to hijack Alice's live group -> REJECTED!
        let mut alice_kps = alice.generate_key_packages(2).unwrap();
        let alice_kp_1 = alice_kps.remove(0);
        let alice_kp_2 = alice_kps.remove(0);
        bob_attacker.create_group(DM_SCOPE).unwrap();
        let _ = bob_attacker.stage_self_update(DM_SCOPE).unwrap();
        bob_attacker.commit_confirmed(DM_SCOPE).unwrap();
        let hijack_stage = bob_attacker
            .stage_sync_devices(
                DM_SCOPE,
                &[PendingDeviceKeyPackage {
                    account_id: "a-alice".into(),
                    device_id: "d-alice".into(),
                    key_package: alice_kp_1,
                    expected_identity_pub: Some(alice.identity_pub_b64()),
                }],
                &[],
            )
            .unwrap()
            .commit
            .unwrap();
        let hijack_welcome = hijack_stage.welcome_b64.unwrap();
        let alice_kt_for_bob = keys_map(&[&bob_real]);
        assert!(matches!(
            alice.join_from_welcome_verified(DM_SCOPE, &hijack_welcome, &alice_kt_for_bob),
            Err(CryptoError::InvalidRoster)
        ));
        // Even with an empty KT map, forged Welcome MUST NOT join!
        assert!(matches!(
            alice.join_from_welcome_verified(DM_SCOPE, &hijack_welcome, &BTreeMap::new()),
            Err(CryptoError::KtVerificationRequired(_))
        ));
        // #2: Signed DM E2EE toggle verifies for real active participant and fails on tampering/forgery/outsider
        let ts = 1_798_000_000_000u64;
        let sig = bob_real.sign_dm_toggle(DM_SCOPE, false, ts).unwrap();
        assert!(alice
            .verify_dm_toggle(DM_SCOPE, "a-bob", "d-bob", false, ts, &sig, Some(&bob_real.identity_pub_b64()))
            .is_ok());
        assert!(alice
            .verify_dm_toggle(DM_SCOPE, "a-bob", "d-bob", true, ts, &sig, Some(&bob_real.identity_pub_b64()))
            .is_err());
        let fake_sig = bob_attacker.sign_dm_toggle(DM_SCOPE, false, ts).unwrap();
        assert!(alice
            .verify_dm_toggle(DM_SCOPE, "a-bob", "d-bob", false, ts, &fake_sig, Some(&bob_real.identity_pub_b64()))
            .is_err());
        // When an active MLS group exists, a device NOT in the group MUST NOT be able to
        // sign a toggle even if its key is passed as kt_fallback!
        let outsider = MessagingMlsClient::new("a-bob", "d-outsider").unwrap();
        let outsider_sig = outsider.sign_dm_toggle(DM_SCOPE, false, ts).unwrap();
        assert!(alice
            .verify_dm_toggle(
                DM_SCOPE,
                "a-bob",
                "d-outsider",
                false,
                ts,
                &outsider_sig,
                Some(&outsider.identity_pub_b64())
            )
            .is_err());

        // Even after a server-forced `epochGap` drops the active group, KT verification STILL blocks a fresh hijack Welcome!
        let mut bob_attacker2 = MessagingMlsClient::new("a-bob", "d-bob").unwrap();
        bob_attacker2.create_group(DM_SCOPE).unwrap();
        let _ = bob_attacker2.stage_self_update(DM_SCOPE).unwrap();
        bob_attacker2.commit_confirmed(DM_SCOPE).unwrap();
        let hijack_stage2 = bob_attacker2
            .stage_sync_devices(
                DM_SCOPE,
                &[PendingDeviceKeyPackage {
                    account_id: "a-alice".into(),
                    device_id: "d-alice".into(),
                    key_package: alice_kp_2,
                    expected_identity_pub: Some(alice.identity_pub_b64()),
                }],
                &[],
            )
            .unwrap()
            .commit
            .unwrap();
        alice.drop_group_state(DM_SCOPE);
        assert!(matches!(
            alice.join_from_welcome_verified(
                DM_SCOPE,
                hijack_stage2.welcome_b64.as_deref().unwrap(),
                &alice_kt_for_bob
            ),
            Err(CryptoError::InvalidRoster)
        ));

        // Non-optional KT binding: staging a non-self device with expected_identity_pub = None MUST fail closed.
        let mut carol = MessagingMlsClient::new("a-alice", "d-carol").unwrap();
        carol.create_group(DM_SCOPE).unwrap();
        let dave = MessagingMlsClient::new("a-bob", "d-dave").unwrap();
        let dave_kp = dave.generate_key_packages(1).unwrap().remove(0);
        let unverified = carol
            .stage_sync_devices(
                DM_SCOPE,
                &[PendingDeviceKeyPackage {
                    account_id: "a-bob".into(),
                    device_id: "d-dave".into(),
                    key_package: dave_kp,
                    expected_identity_pub: None,
                }],
                &[],
            )
            .unwrap();
        assert!(unverified.commit.is_none());
        assert_eq!(unverified.rejected_credentials.len(), 1);
    }
}
