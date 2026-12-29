//! Rooftop Cryptographic Core (`rooftop-crypto`)
//!
//! Single Rust implementation compiled natively for Desktop (`rooftop-native`), iOS (C-FFI
//! `RooftopCrypto.xcframework`), Android (JNI `librooftop_crypto.so`), and WebAssembly
//! (`wasm32-unknown-unknown`) for Web.
//!
//! Protocol:
//! - Group Key Agreement: OpenMLS (RFC 9420)
//! - Ciphersuite: `MLS_128_MLKEM768X25519_AES256GCM_SHA384_Ed25519` (IETF draft post-quantum
//!   hybrid X-Wing KEM = ML-KEM-768 + X25519 for confidentiality, AES-256-GCM, SHA-384, classical Ed25519 authentication)
//! - Wire format: `PURE_CIPHERTEXT_WIRE_FORMAT_POLICY` (MLS PrivateMessage commits so the
//!   untrusted Delivery Service never inspects plaintext proposals or updates)
//! - Per-sender SFrame media base keys: `MLS-Exporter("rooftop-sframe-v1", identity, 32)`
//!   indexed into LiveKit's 16-slot key ring (`epoch % 16`)
//! - Out-of-band Voice Privacy Code: 6 groups of 5 digits derived from
//!   `MLS-Exporter("rooftop-voice-auth-v1", epoch_authenticator, 48)`

use std::collections::{BTreeMap, BTreeSet};

use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tls_codec::{Deserialize as TlsDeserialize, Serialize as TlsSerialize};

pub mod attachment;
#[cfg(not(target_arch = "wasm32"))]
pub mod ffi;
pub mod kt;
pub mod messaging;
#[cfg(not(target_arch = "wasm32"))]
pub mod mobile_engine;
pub mod vault;
pub mod voice_call;
pub mod voice_wire;
#[cfg(feature = "android-jni")]
pub mod android_jni;

/// Wire identifier advertised during capability negotiation.
pub const VOICE_MLS_SUITE_ID: &str = "mls-xwing-sframe-v1";

/// Post-quantum hybrid ML-KEM-768 + X25519 (X-Wing) ciphersuite with AES-256-GCM, SHA-384, Ed25519.
pub const VOICE_CIPHERSUITE: Ciphersuite =
    Ciphersuite::MLS_128_MLKEM768X25519_AES256GCM_SHA384_Ed25519;

/// Domain-separated MLS exporter label for per-sender 32-byte SFrame base keys.
pub const SFRAME_EXPORTER_LABEL: &str = "rooftop-sframe-v1";

/// Domain-separated MLS exporter label for the human-verifiable Voice Privacy Code.
pub const VOICE_AUTH_EXPORTER_LABEL: &str = "rooftop-voice-auth-v1";

/// LiveKit SFrame key ring size (`DEFAULT_KEY_RING_SIZE = 16`).
pub const SFRAME_KEY_RING_SIZE: u64 = 16;

/// Maximum serialized MLS message/KeyPackage size accepted from untrusted network inputs (256 KiB).
pub const MAX_MLS_PAYLOAD_BYTES: usize = 256 * 1024;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("invalid identity or scope: {0}")]
    InvalidInput(&'static str),
    #[error("no active MLS group")]
    NoGroup,
    #[error("an MLS group is already active for this session")]
    AlreadyInGroup,
    #[error("a pending MLS commit is already awaiting server confirmation")]
    PendingCommitExists,
    #[error("no pending MLS commit to confirm")]
    NoPendingCommit,
    #[error("invalid base64 payload: {0}")]
    Base64(String),
    #[error("MLS payload exceeds size limit")]
    PayloadTooLarge,
    #[error("MLS codec error: {0}")]
    Codec(String),
    #[error("MLS ciphersuite downgrade rejected")]
    CiphersuiteDowngrade,
    #[error("MLS group scope mismatch rejected")]
    GroupScopeMismatch,
    #[error("MLS commit epoch is behind active group epoch")]
    StaleEpoch,
    #[error("MLS commit epoch is ahead of active group epoch")]
    FutureEpoch,
    #[error("local member was evicted from the MLS group")]
    RemovedFromGroup,
    #[error("MLS leaf roster contains invalid or duplicate credentials")]
    InvalidRoster,
    #[error("kt_verification_required:{}", .0.join(","))]
    KtVerificationRequired(Vec<String>),
    #[error("unexpected MLS message type: {0}")]
    UnexpectedMessage(&'static str),
    #[error("authenticated decryption or integrity check failed")]
    DecryptionFailed,
    #[error("CSPRNG failure: {0}")]
    Rng(String),
    #[error("OpenMLS error: {0}")]
    Mls(String),
}

/// Per-sender 32-byte SFrame base key exported from the current MLS epoch.
///
/// Note: every authenticated member of the MLS epoch derives the full table of sender keys via the
/// shared epoch exporter, so per-sender keys isolate stream keyspaces/IVs across senders rather
/// than providing asymmetric per-sender authentication inside the group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SenderMediaKey {
    /// Exact LiveKit participant identity (matches the leaf's OpenMLS BasicCredential).
    pub identity: String,
    /// Base64-encoded 32-byte key material (passed as HKDF input to LiveKit's KeyProvider).
    pub key_b64: String,
}

impl SenderMediaKey {
    /// Decode the raw 32-byte key material for native LiveKit `KeyProvider::set_key`.
    pub fn key_bytes(&self) -> Result<[u8; 32], CryptoError> {
        key_from_b64(&self.key_b64)
    }
}

/// The 32 bytes of a key given as text.
pub fn key_from_b64(raw: &str) -> Result<[u8; 32], CryptoError> {
    let raw = B64.decode(raw).map_err(|e| CryptoError::Base64(e.to_string()))?;
    raw.try_into().map_err(|_| CryptoError::Codec("exported sender key length != 32".into()))
}

/// Authenticated state snapshot for one MLS voice epoch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceEpochSnapshot {
    /// Monotonic MLS epoch number (0, 1, 2, ...).
    pub epoch: u64,
    /// LiveKit SFrame key ring slot (`epoch % 16`).
    pub key_index: u8,
    /// Negotiated suite identifier (`mls-xwing-sframe-v1`).
    pub suite: String,
    /// Out-of-band human-verifiable Voice Privacy Code (`XXXXX XXXXX XXXXX XXXXX XXXXX XXXXX`).
    pub privacy_code: String,
    /// Exact cryptographic MLS leaf roster (sorted, deduplicated participant identities).
    /// Clients compare this roster against LiveKit's SFU participant list to detect ghost injections.
    pub members: Vec<String>,
    /// Per-sender 32-byte SFrame base keys for every identity in `members`.
    pub sender_keys: Vec<SenderMediaKey>,
}

/// One pending participant's server-authenticated identity paired with their KeyPackage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingKeyPackage {
    /// Expected LiveKit/server identity authenticated on the signaling socket.
    pub id: String,
    /// Base64-encoded MLS KeyPackage submitted by that participant.
    pub key_package: String,
}

/// Unmerged MLS commit staged by the room's committer, awaiting Delivery Service CAS confirmation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StagedVoiceCommit {
    /// Expected current epoch sent to the server's optimistic CAS check.
    pub expected_epoch: u64,
    /// Base64-encoded MLS `PrivateMessage` commit broadcast to existing members.
    pub commit_b64: String,
    /// Base64-encoded MLS `Welcome` message delivered to newly added members (when any were added).
    pub welcome_b64: Option<String>,
    /// Identities newly added by this commit.
    pub added: Vec<String>,
    /// Identities removed by this commit.
    pub removed: Vec<String>,
    /// Pending participant IDs whose KeyPackages failed validation or credential-identity binding.
    pub rejected_ids: Vec<String>,
}

/// Outcome of staging membership changes in [`VoiceMlsSession::stage_sync_members`].
///
/// Even when `commit` is `None` (no valid adds or removals remain), `rejected_ids` is still
/// returned so the committer can explicitly reject malformed/forged pending KeyPackages without
/// stalling those joiners or bumping the MLS epoch unnecessarily.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncMembersResult {
    pub commit: Option<StagedVoiceCommit>,
    pub rejected_ids: Vec<String>,
}

/// One participant's ephemeral OpenMLS X-Wing state for a single voice/video room session.
pub struct VoiceMlsSession {
    identity: String,
    group_scope: String,
    provider: OpenMlsRustCrypto,
    credential_with_key: CredentialWithKey,
    signer: SignatureKeyPair,
    key_package_b64: String,
    group: Option<MlsGroup>,
    staged_commit_b64: Option<String>,
}

fn decode_b64_bounded(raw: &str) -> Result<Vec<u8>, CryptoError> {
    if raw.len() > MAX_MLS_PAYLOAD_BYTES * 2 {
        return Err(CryptoError::PayloadTooLarge);
    }
    let bytes = B64
        .decode(raw.trim())
        .map_err(|e| CryptoError::Base64(e.to_string()))?;
    if bytes.is_empty() || bytes.len() > MAX_MLS_PAYLOAD_BYTES {
        return Err(CryptoError::PayloadTooLarge);
    }
    Ok(bytes)
}

/// How long a key offered to the others lives: the most the library accepts.
const OFFER_SECONDS: u64 = 84 * 24 * 3600;
/// A key for a call serves at once: it is good for any clock less than six weeks off, on either side.
const CALL_OFFER_BEFORE: u64 = OFFER_SECONDS / 2;

/// The dates of a key offered to the others. Each of them reads these on their own clock, and clocks are off: by an hour
/// or by a whole time zone on a PC that also runs another system. The library allows one hour, and whoever was later
/// than that heard nobody in any call.
pub(crate) fn offer_dates(before: u64) -> Lifetime {
    let now = Lifetime::new(0).not_after();
    #[cfg(test)]
    let now = now.saturating_add_signed(tests::CLOCK_OFF.get());
    let from = now.saturating_sub(before);
    Lifetime::init(from, from + OFFER_SECONDS)
}

/// Opens an invitation into a group. The dates of those already in it are not looked at: whoever let them in did, their
/// keys have changed since, and our clock may be the one that is off.
pub(crate) fn open_welcome(
    provider: &OpenMlsRustCrypto,
    config: &MlsGroupJoinConfig,
    welcome: Welcome,
) -> Result<StagedWelcome, CryptoError> {
    StagedWelcome::build_from_welcome(provider, config, welcome)
        .and_then(|join| join.skip_lifetime_validation().build())
        .map_err(|e| CryptoError::Mls(format!("staged_welcome: {e}")))
}

fn build_key_package_b64(
    provider: &OpenMlsRustCrypto,
    signer: &SignatureKeyPair,
    credential_with_key: CredentialWithKey,
) -> Result<String, CryptoError> {
    let bundle = KeyPackage::builder()
        .key_package_lifetime(offer_dates(CALL_OFFER_BEFORE))
        .build(VOICE_CIPHERSUITE, provider, signer, credential_with_key)
        .map_err(|e| CryptoError::Mls(format!("build key package: {e}")))?;
    let msg: MlsMessageOut = MlsMessageOut::from(bundle.key_package().clone());
    let bytes = msg
        .tls_serialize_detached()
        .map_err(|e| CryptoError::Codec(e.to_string()))?;
    Ok(B64.encode(bytes))
}

fn format_privacy_code(bytes: &[u8]) -> String {
    // 6 groups of 5 digits derived from 6 disjoint 8-byte big-endian slices (48 bytes total),
    // keeping modulo bias < 2^-47.
    let mut parts = Vec::with_capacity(6);
    for chunk in bytes.chunks_exact(8).take(6) {
        let mut buf = [0u8; 8];
        buf.copy_from_slice(chunk);
        let val = u64::from_be_bytes(buf) % 100_000;
        parts.push(format!("{val:05}"));
    }
    parts.join(" ")
}

fn leaf_identity(cred: &Credential) -> Option<String> {
    if cred.credential_type() != CredentialType::Basic {
        return None;
    }
    let basic = BasicCredential::try_from(cred.clone()).ok()?;
    let text = String::from_utf8(basic.identity().to_vec()).ok()?;
    if text.is_empty() || text.len() > 128 || text.trim() != text {
        return None;
    }
    Some(text)
}

/// Validate post-commit leaf roster BEFORE mutating `MlsGroup`:
/// - Every surviving and newly added leaf MUST hold a valid non-empty `BasicCredential`.
/// - No two surviving/added leaves may share the same participant identity (no ghost duplicates).
/// - RFC 9420 §5.3.1 identity immutability: neither an `Update` proposal nor the committer's
///   `UpdatePath` leaf node may rebind an existing member leaf to a different identity.
fn validate_staged_commit_roster(
    group: &MlsGroup,
    staged: &StagedCommit,
    commit_sender_idx: Option<LeafNodeIndex>,
) -> Result<(), CryptoError> {
    let removed_indices: BTreeSet<LeafNodeIndex> = staged
        .remove_proposals()
        .map(|p| p.remove_proposal().removed())
        .collect();
    let mut updated_creds: BTreeMap<LeafNodeIndex, Credential> = BTreeMap::new();
    for p in staged.update_proposals() {
        let Sender::Member(idx) = p.sender() else {
            return Err(CryptoError::InvalidRoster);
        };
        updated_creds.insert(*idx, p.update_proposal().leaf_node().credential().clone());
    }
    if let Some(path_leaf) = staged.update_path_leaf_node() {
        let sender_idx = commit_sender_idx.ok_or(CryptoError::InvalidRoster)?;
        updated_creds.insert(sender_idx, path_leaf.credential().clone());
    }
    let mut seen = BTreeSet::new();
    for member in group.members() {
        if removed_indices.contains(&member.index) {
            continue;
        }
        let orig_id = leaf_identity(&member.credential).ok_or(CryptoError::InvalidRoster)?;
        if let Some(updated_cred) = updated_creds.get(&member.index) {
            let next_id = leaf_identity(updated_cred).ok_or(CryptoError::InvalidRoster)?;
            // Reject any self-update or UpdatePath commit that attempts to relabel a leaf identity.
            if next_id != orig_id {
                return Err(CryptoError::InvalidRoster);
            }
        }
        if !seen.insert(orig_id) {
            return Err(CryptoError::InvalidRoster);
        }
    }
    for p in staged.add_proposals() {
        let id = leaf_identity(p.add_proposal().key_package().leaf_node().credential())
            .ok_or(CryptoError::InvalidRoster)?;
        if !seen.insert(id) {
            return Err(CryptoError::InvalidRoster);
        }
    }
    Ok(())
}

fn group_join_config() -> MlsGroupJoinConfig {
    MlsGroupJoinConfig::builder()
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .use_ratchet_tree_extension(true)
        .max_past_epochs(4)
        .build()
}

fn group_create_config() -> MlsGroupCreateConfig {
    MlsGroupCreateConfig::builder()
        .ciphersuite(VOICE_CIPHERSUITE)
        .wire_format_policy(PURE_CIPHERTEXT_WIRE_FORMAT_POLICY)
        .use_ratchet_tree_extension(true)
        .max_past_epochs(4)
        .lifetime(offer_dates(CALL_OFFER_BEFORE))
        .build()
}

impl VoiceMlsSession {
    /// Create a fresh ephemeral X-Wing OpenMLS voice participant for `(identity, group_scope)`.
    ///
    /// `group_scope` MUST domain-separate server origin and room ID
    /// (e.g. `rooftop-voice-v1:https://hub.rooftop.gg:ch-general`).
    pub fn new(identity: &str, group_scope: &str) -> Result<Self, CryptoError> {
        let id = identity.trim();
        let scope = group_scope.trim();
        if id.is_empty() || id.len() > 128 {
            return Err(CryptoError::InvalidInput("identity must be 1..=128 bytes"));
        }
        if scope.is_empty() || scope.len() > 256 {
            return Err(CryptoError::InvalidInput("group_scope must be 1..=256 bytes"));
        }

        let provider = OpenMlsRustCrypto::default();
        let signer = SignatureKeyPair::new(VOICE_CIPHERSUITE.signature_algorithm())
            .map_err(|e| CryptoError::Mls(format!("keygen: {e}")))?;
        signer
            .store(provider.storage())
            .map_err(|e| CryptoError::Mls(format!("store signer: {e}")))?;

        let credential = BasicCredential::new(id.as_bytes().to_vec());
        let credential_with_key = CredentialWithKey {
            credential: credential.into(),
            signature_key: signer.to_public_vec().into(),
        };
        let key_package_b64 = build_key_package_b64(&provider, &signer, credential_with_key.clone())?;

        Ok(Self {
            identity: id.to_string(),
            group_scope: scope.to_string(),
            provider,
            credential_with_key,
            signer,
            key_package_b64,
            group: None,
            staged_commit_b64: None,
        })
    }

    /// Drop the in-memory `MlsGroup` AND wipe its persisted epoch secrets from provider storage
    /// under `GroupId(group_scope)` so subsequent fail-closed rekeys or joins never collide with
    /// leftover group state. Falls back to replacing the in-memory provider if `delete` errors.
    fn drop_group_and_wipe_storage(&mut self) {
        if let Some(mut g) = self.group.take() {
            if g.delete(self.provider.storage()).is_err() {
                let fresh = OpenMlsRustCrypto::default();
                let _ = self.signer.store(fresh.storage());
                self.provider = fresh;
                if let Ok(kp) = build_key_package_b64(
                    &self.provider,
                    &self.signer,
                    self.credential_with_key.clone(),
                ) {
                    self.key_package_b64 = kp;
                }
            }
        }
        self.staged_commit_b64 = None;
    }

    /// Generate 32 cryptographically random bytes to overwrite departed peers' SFrame key-ring slots.
    pub fn random_shred_key(&self) -> Result<[u8; 32], CryptoError> {
        self.provider
            .rand()
            .random_array::<32>()
            .map_err(|e| CryptoError::Mls(format!("random_shred_key: {e}")))
    }

    /// Participant identity bound into this session's OpenMLS BasicCredential.
    pub fn identity(&self) -> &str {
        &self.identity
    }

    /// Domain-separated MLS group scope for this voice room.
    pub fn group_scope(&self) -> &str {
        &self.group_scope
    }

    /// Current fresh Base64-encoded X-Wing `KeyPackage` ready to send in `mls op:'join'`.
    pub fn key_package_b64(&self) -> &str {
        &self.key_package_b64
    }

    /// Generate a fresh single-use X-Wing `KeyPackage` (used when re-keying or re-joining).
    pub fn refresh_key_package(&mut self) -> Result<String, CryptoError> {
        let kp = build_key_package_b64(&self.provider, &self.signer, self.credential_with_key.clone())?;
        self.key_package_b64 = kp.clone();
        Ok(kp)
    }

    /// Whether this participant has joined or created an active MLS group.
    pub fn is_active(&self) -> bool {
        self.group.is_some()
    }

    /// Whether a local staged commit is currently awaiting server CAS confirmation.
    pub fn has_pending_commit(&self) -> bool {
        self.group
            .as_ref()
            .map(|g| g.pending_commit().is_some())
            .unwrap_or(false)
    }

    /// Create a brand-new epoch-0 X-Wing MLS group as the room's initial participant.
    pub fn create_group(&mut self) -> Result<VoiceEpochSnapshot, CryptoError> {
        let group = MlsGroup::new_with_group_id(
            &self.provider,
            &self.signer,
            &group_create_config(),
            GroupId::from_slice(self.group_scope.as_bytes()),
            self.credential_with_key.clone(),
        )
        .map_err(|e| CryptoError::Mls(format!("create_group: {e}")))?;
        self.group = Some(group);
        self.export_snapshot()
    }

    /// Stage one atomic MLS commit removing `remove_ids` and adding `add_peers`.
    ///
    /// - Strictly binds each KeyPackage's signed `BasicCredential` identity to the server-authenticated
    ///   `PendingKeyPackage::id` so an attacker cannot submit a forged credential claiming another
    ///   member's identity to evict them (identity-confusion DoS prevention).
    /// - Re-joining members whose identity already exists in the tree automatically have their
    ///   stale leaf removed in the SAME commit before adding their fresh KeyPackage.
    /// - Invalid, classical-downgraded, or identity-mismatched KeyPackages are skipped and returned
    ///   in `rejected_ids` rather than breaking the entire room.
    /// - Does NOT merge the commit yet: call [`Self::commit_confirmed`] once the Delivery Service
    ///   confirms CAS acceptance, or [`Self::clear_pending_commit`] on `cas_conflict`.
    pub fn stage_sync_members(
        &mut self,
        add_peers: &[PendingKeyPackage],
        remove_ids: &[String],
    ) -> Result<SyncMembersResult, CryptoError> {
        let has_group = self.group.as_ref().ok_or(CryptoError::NoGroup)?;
        if has_group.pending_commit().is_some() {
            return Err(CryptoError::PendingCommitExists);
        }

        // Parse & strictly validate candidate KeyPackages (reject non-X-Wing, corrupt, or identity-mismatched payloads).
        let mut valid_adds: BTreeMap<String, KeyPackage> = BTreeMap::new();
        let mut rejected_ids = Vec::new();
        for pending in add_peers {
            let expected_id = pending.id.trim();
            if expected_id.is_empty() {
                continue;
            }
            if expected_id == self.identity {
                // Report self-ID conflicts explicitly via `rejected_ids` instead of silently hanging signaling.
                rejected_ids.push(expected_id.to_string());
                continue;
            }
            match self.validate_key_package(&pending.key_package) {
                Ok((peer_id, kp)) if peer_id == expected_id => {
                    // Silently deduplicate repeated KeyPackages for the same identity in one batch
                    // so a single ID can never appear in both `added` and `rejected_ids`.
                    valid_adds.entry(peer_id).or_insert(kp);
                }
                _ => {
                    rejected_ids.push(expected_id.to_string());
                }
            }
        }
        // Keep `valid_adds` and `rejected_ids` strictly disjoint and deduplicated even when the same
        // identity appears multiple times in one batch with both an invalid and a valid KeyPackage.
        rejected_ids.retain(|id| !valid_adds.contains_key(id));
        rejected_ids.sort();
        rejected_ids.dedup();

        let group = self.group.as_mut().ok_or(CryptoError::NoGroup)?;

        // Collect leaves to remove: explicit `remove_ids` PLUS any stale leaves being replaced by a fresh KeyPackage.
        let mut remove_set: BTreeSet<String> = remove_ids
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != &self.identity)
            .collect();
        for added_id in valid_adds.keys() {
            remove_set.insert(added_id.clone());
        }

        let mut leaves_to_remove: Vec<(LeafNodeIndex, Option<String>)> = Vec::new();
        for member in group.members() {
            if member.index == group.own_leaf_index() {
                continue;
            }
            match leaf_identity(&member.credential) {
                Some(id) => {
                    if remove_set.contains(&id) {
                        leaves_to_remove.push((member.index, Some(id)));
                    }
                }
                None => {
                    // Always evict any leaf carrying a non-Basic or malformed credential.
                    leaves_to_remove.push((member.index, None));
                }
            }
        }

        if leaves_to_remove.is_empty() && valid_adds.is_empty() {
            // Still return `rejected_ids` so callers notify the Delivery Service without bumping the MLS epoch.
            return Ok(SyncMembersResult {
                commit: None,
                rejected_ids,
            });
        }

        let expected_epoch = group.epoch().as_u64();

        // Inline all removals + additions into ONE single atomic encrypted Commit (zero separate proposal round-trips).
        // Report EVERY removed leaf identity (including replaced leaves) in `removed` so the DS can verify removal.
        let mut remove_indices = Vec::with_capacity(leaves_to_remove.len());
        let mut removed_ids = Vec::new();
        for (leaf_idx, id_opt) in leaves_to_remove {
            remove_indices.push(leaf_idx);
            if let Some(id) = id_opt {
                removed_ids.push(id);
            }
        }

        let mut added_ids = Vec::with_capacity(valid_adds.len());
        let mut add_kps = Vec::with_capacity(valid_adds.len());
        for (peer_id, kp) in valid_adds {
            added_ids.push(peer_id);
            add_kps.push(kp);
        }

        let bundle = group
            .commit_builder()
            .consume_proposal_store(false)
            .propose_removals(remove_indices)
            .propose_adds(add_kps)
            .load_psks(self.provider.storage())
            .map_err(|e| CryptoError::Mls(format!("load_psks: {e}")))?
            .build(
                self.provider.rand(),
                self.provider.crypto(),
                &self.signer,
                |_| true,
            )
            .map_err(|e| CryptoError::Mls(format!("build_commit: {e}")))?
            .stage_commit(&self.provider)
            .map_err(|e| CryptoError::Mls(format!("stage_commit: {e}")))?;

        let (commit_msg, welcome_opt, _group_info) = bundle.into_messages();

        let commit_bytes = commit_msg
            .tls_serialize_detached()
            .map_err(|e| CryptoError::Codec(e.to_string()))?;
        let welcome_bytes = match welcome_opt {
            Some(w) => Some(
                w.tls_serialize_detached()
                    .map_err(|e| CryptoError::Codec(e.to_string()))?,
            ),
            None => None,
        };
        if commit_bytes.len() > MAX_MLS_PAYLOAD_BYTES
            || welcome_bytes
                .as_ref()
                .is_some_and(|w| w.len() > MAX_MLS_PAYLOAD_BYTES)
        {
            // Never emit or retain a staged commit/Welcome that receivers would reject as PayloadTooLarge.
            let _ = self.clear_pending_commit();
            return Err(CryptoError::PayloadTooLarge);
        }
        let commit_b64 = B64.encode(commit_bytes);
        let welcome_b64 = welcome_bytes.map(|w| B64.encode(w));
        self.staged_commit_b64 = Some(commit_b64.clone());

        Ok(SyncMembersResult {
            commit: Some(StagedVoiceCommit {
                expected_epoch,
                commit_b64,
                welcome_b64,
                added: added_ids,
                removed: removed_ids,
                rejected_ids: rejected_ids.clone(),
            }),
            rejected_ids,
        })
    }

    /// Stage a self-update commit for periodic Post-Compromise Security ratcheting.
    pub fn stage_self_update(&mut self) -> Result<StagedVoiceCommit, CryptoError> {
        let group = self.group.as_mut().ok_or(CryptoError::NoGroup)?;
        if group.pending_commit().is_some() {
            return Err(CryptoError::PendingCommitExists);
        }
        // Defensively clear any queued proposals so periodic PCS ratchets NEVER silently commit
        // stray proposals without explicit Delivery Service `added`/`removed` accounting.
        group
            .clear_pending_proposals(self.provider.storage())
            .map_err(|e| CryptoError::Mls(format!("clear_pending_proposals: {e}")))?;
        let expected_epoch = group.epoch().as_u64();
        let bundle = group
            .self_update(&self.provider, &self.signer, LeafNodeParameters::default())
            .map_err(|e| CryptoError::Mls(format!("self_update: {e}")))?;
        let commit_bytes = bundle
            .into_commit()
            .tls_serialize_detached()
            .map_err(|e| CryptoError::Codec(e.to_string()))?;
        if commit_bytes.len() > MAX_MLS_PAYLOAD_BYTES {
            let _ = self.clear_pending_commit();
            return Err(CryptoError::PayloadTooLarge);
        }
        let commit_b64 = B64.encode(commit_bytes);
        self.staged_commit_b64 = Some(commit_b64.clone());
        Ok(StagedVoiceCommit {
            expected_epoch,
            commit_b64,
            welcome_b64: None,
            added: Vec::new(),
            removed: Vec::new(),
            rejected_ids: Vec::new(),
        })
    }

    /// Merge the previously staged commit after Delivery Service CAS acceptance.
    pub fn commit_confirmed(&mut self) -> Result<VoiceEpochSnapshot, CryptoError> {
        let group = self.group.as_mut().ok_or(CryptoError::NoGroup)?;
        if group.pending_commit().is_none() {
            self.staged_commit_b64 = None;
            return Err(CryptoError::NoPendingCommit);
        }
        group
            .merge_pending_commit(&self.provider)
            .map_err(|e| CryptoError::Mls(format!("merge_pending_commit: {e}")))?;
        self.staged_commit_b64 = None;
        match self.export_snapshot() {
            Ok(snap) => Ok(snap),
            Err(err) => {
                // Fail closed: never retain a merged group whose roster failed invariant validation.
                self.drop_group_and_wipe_storage();
                Err(err)
            }
        }
    }

    /// Discard an unconfirmed pending commit and any uncommitted local proposals (on CAS conflict).
    pub fn clear_pending_commit(&mut self) -> Result<(), CryptoError> {
        self.staged_commit_b64 = None;
        let group = self.group.as_mut().ok_or(CryptoError::NoGroup)?;
        group
            .clear_pending_commit(self.provider.storage())
            .map_err(|e| CryptoError::Mls(format!("clear_pending_commit: {e}")))?;
        group
            .clear_pending_proposals(self.provider.storage())
            .map_err(|e| CryptoError::Mls(format!("clear_pending_proposals: {e}")))?;
        Ok(())
    }

    /// Join an existing X-Wing voice group from a Delivery Service `Welcome` message.
    ///
    /// Strictly verifies:
    /// 1. Post-quantum X-Wing ciphersuite (`MLS_128_MLKEM768X25519_AES256GCM_SHA384_Ed25519`), rejecting downgrades.
    /// 2. Exact `group_id == group_scope` match, rejecting cross-room/cross-server Welcome replays.
    pub fn join_from_welcome(&mut self, welcome_b64: &str) -> Result<VoiceEpochSnapshot, CryptoError> {
        if self.group.is_some() {
            return Err(CryptoError::AlreadyInGroup);
        }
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
        let staged = match open_welcome(&self.provider, &group_join_config(), welcome) {
            Ok(s) => s,
            Err(e) => {
                // OpenMLS may delete our single-use KeyPackage private key from storage before
                // Welcome verification fails (openmls#751): always mint a fresh KeyPackage so
                // subsequent callers never remain stuck advertising a spent KeyPackage.
                let _ = self.refresh_key_package();
                return Err(e);
            }
        };
        // Once `open_welcome` succeeds, OpenMLS has consumed our single-use
        // KeyPackage private key from storage: if any subsequent scope/ciphersuite/roster check
        // rejects the Welcome, immediately mint a fresh KeyPackage so callers never remain stuck
        // advertising a spent KeyPackage.
        if staged.group_context().ciphersuite() != VOICE_CIPHERSUITE {
            let _ = self.refresh_key_package();
            return Err(CryptoError::CiphersuiteDowngrade);
        }
        if staged.group_context().group_id().as_slice() != self.group_scope.as_bytes() {
            let _ = self.refresh_key_package();
            return Err(CryptoError::GroupScopeMismatch);
        }
        let group = match staged.into_group(&self.provider) {
            Ok(g) => g,
            Err(e) => {
                let _ = self.refresh_key_package();
                return Err(CryptoError::Mls(format!("into_group: {e}")));
            }
        };
        self.group = Some(group);
        match self.export_snapshot() {
            Ok(snap) => {
                // OpenMLS consumed our single-use KeyPackage private key during `open_welcome`:
                // immediately rotate `key_package_b64` so callers never advertise a spent KeyPackage.
                let _ = self.refresh_key_package();
                Ok(snap)
            }
            Err(err) => {
                // Fail closed: wipe storage + drop group + refresh spent KeyPackage.
                self.drop_group_and_wipe_storage();
                let _ = self.refresh_key_package();
                Err(err)
            }
        }
    }

    /// Process an authoritative MLS Commit broadcast by the Delivery Service.
    ///
    /// Never clears a local pending commit automatically: callers MUST call
    /// [`Self::clear_pending_commit`] explicitly on Delivery Service `cas_conflict`
    /// so spoofed, stale, or echoed commits can never destroy a valid unconfirmed commit.
    /// If the Delivery Service echoes back our own exact staged commit (e.g. lost `commit_ack`),
    /// merges it cleanly via [`Self::commit_confirmed`].
    pub fn process_commit(&mut self, commit_b64: &str) -> Result<VoiceEpochSnapshot, CryptoError> {
        if self.staged_commit_b64.as_deref() == Some(commit_b64.trim()) {
            return self.commit_confirmed();
        }
        let raw = decode_b64_bounded(commit_b64)?;
        let msg_in = MlsMessageIn::tls_deserialize_exact(&raw)
            .map_err(|e| CryptoError::Codec(e.to_string()))?;
        let proto_msg: ProtocolMessage = msg_in
            .try_into_protocol_message()
            .map_err(|_| CryptoError::UnexpectedMessage("expected MLS ProtocolMessage"))?;
        // Reject Proposals and Application messages BEFORE `process_message` so injected
        // PrivateMessage proposals can NEVER pollute OpenMLS's internal proposal store.
        if proto_msg.content_type() != ContentType::Commit {
            return Err(CryptoError::UnexpectedMessage("expected MLS Commit"));
        }
        if proto_msg.group_id().as_slice() != self.group_scope.as_bytes() {
            return Err(CryptoError::GroupScopeMismatch);
        }

        let group = self.group.as_mut().ok_or(CryptoError::NoGroup)?;
        if proto_msg.epoch() < group.epoch() {
            return Err(CryptoError::StaleEpoch);
        }
        if proto_msg.epoch() > group.epoch() {
            return Err(CryptoError::FutureEpoch);
        }
        if group.pending_commit().is_some() {
            return Err(CryptoError::PendingCommitExists);
        }

        // Do NOT drop `self.group` on decryption/authentication failure in `process_message`:
        // `group_id`, `epoch`, and `content_type` are plaintext framing fields, so an attacker or
        // rogue relay must never be able to tear down a room's E2EE group with one forged packet.
        let processed = group
            .process_message(&self.provider, proto_msg)
            .map_err(|e| CryptoError::Mls(format!("process_message: {e}")))?;
        let commit_sender_idx = match processed.sender() {
            Sender::Member(idx) => Some(*idx),
            _ => None,
        };
        match processed.into_content() {
            ProcessedMessageContent::StagedCommitMessage(staged) => {
                // Validate the post-commit leaf roster BEFORE mutating `self.group`; fail closed
                // (wiping group storage) only on authenticated member commits that violate roster invariants.
                if let Err(err) = validate_staged_commit_roster(group, &staged, commit_sender_idx) {
                    self.drop_group_and_wipe_storage();
                    return Err(err);
                }
                if let Err(e) = group.merge_staged_commit(&self.provider, *staged) {
                    self.drop_group_and_wipe_storage();
                    return Err(CryptoError::Mls(format!("merge_staged_commit: {e}")));
                }
                if !group.is_active() {
                    self.drop_group_and_wipe_storage();
                    return Err(CryptoError::RemovedFromGroup);
                }
                if group.ciphersuite() != VOICE_CIPHERSUITE {
                    self.drop_group_and_wipe_storage();
                    return Err(CryptoError::CiphersuiteDowngrade);
                }
                match self.export_snapshot() {
                    Ok(snap) => Ok(snap),
                    Err(err) => {
                        self.drop_group_and_wipe_storage();
                        Err(err)
                    }
                }
            }
            _ => Err(CryptoError::UnexpectedMessage("expected MLS Commit")),
        }
    }

    /// Export the current epoch's per-sender SFrame base keys, leaf roster, and Voice Privacy Code.
    ///
    /// Fails closed (`InvalidRoster`) if ANY leaf in the ratchet tree has a non-Basic/malformed
    /// credential or duplicates an existing participant identity (prevents silent ghost leaves).
    pub fn export_snapshot(&self) -> Result<VoiceEpochSnapshot, CryptoError> {
        let group = self.group.as_ref().ok_or(CryptoError::NoGroup)?;
        if !group.is_active() {
            return Err(CryptoError::RemovedFromGroup);
        }
        if group.ciphersuite() != VOICE_CIPHERSUITE {
            return Err(CryptoError::CiphersuiteDowngrade);
        }
        let epoch = group.epoch().as_u64();
        let key_index = (epoch % SFRAME_KEY_RING_SIZE) as u8;

        let mut member_set = BTreeSet::new();
        for member in group.members() {
            let id = leaf_identity(&member.credential).ok_or(CryptoError::InvalidRoster)?;
            if !member_set.insert(id) {
                return Err(CryptoError::InvalidRoster);
            }
        }
        let members: Vec<String> = member_set.into_iter().collect();

        let mut sender_keys = Vec::with_capacity(members.len());
        for id in &members {
            let exported = group
                .export_secret(
                    self.provider.crypto(),
                    SFRAME_EXPORTER_LABEL,
                    id.as_bytes(),
                    32,
                )
                .map_err(|e| CryptoError::Mls(format!("export sender key: {e}")))?;
            sender_keys.push(SenderMediaKey {
                identity: id.clone(),
                key_b64: B64.encode(exported),
            });
        }

        let auth_bytes = group
            .export_secret(
                self.provider.crypto(),
                VOICE_AUTH_EXPORTER_LABEL,
                group.epoch_authenticator().as_slice(),
                48,
            )
            .map_err(|e| CryptoError::Mls(format!("export voice privacy code: {e}")))?;

        Ok(VoiceEpochSnapshot {
            epoch,
            key_index,
            suite: VOICE_MLS_SUITE_ID.to_string(),
            privacy_code: format_privacy_code(&auth_bytes),
            members,
            sender_keys,
        })
    }

    fn validate_key_package(&self, raw_kp: &str) -> Result<(String, KeyPackage), CryptoError> {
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
        let peer_id = leaf_identity(kp.leaf_node().credential())
            .ok_or(CryptoError::InvalidInput("key package missing valid BasicCredential"))?;
        Ok((peer_id, kp))
    }
}

/// WebAssembly bindings exposing the exact same `VoiceMlsSession` state machine to Web, iOS, and Android.
#[cfg(feature = "wasm")]
pub mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;

    /// One call, whole (`voice_call`): fed what happens as JSON, it answers what to do.
    #[wasm_bindgen]
    pub struct WasmVoiceCall {
        inner: voice_call::VoiceCall,
    }

    #[wasm_bindgen]
    impl WasmVoiceCall {
        #[wasm_bindgen(constructor)]
        pub fn new(identity: &str, group_scope: &str, required: bool) -> Result<WasmVoiceCall, JsValue> {
            let inner = voice_call::VoiceCall::new(identity, group_scope, required)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(Self { inner })
        }

        pub fn feed(&mut self, now_ms: f64, event: &str) -> Result<String, JsValue> {
            let step = voice_call::feed_json(&mut self.inner, now_ms.max(0.0) as u64, event)
                .map_err(|e| JsValue::from_str(&e))?;
            serde_json::to_string(&step).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        pub fn report(&self) -> String {
            self.inner.report()
        }
    }

    #[wasm_bindgen]
    pub struct WasmVoiceMlsSession {
        inner: VoiceMlsSession,
    }

    #[wasm_bindgen]
    impl WasmVoiceMlsSession {
        #[wasm_bindgen(constructor)]
        pub fn new(identity: &str, group_scope: &str) -> Result<WasmVoiceMlsSession, JsValue> {
            let inner = VoiceMlsSession::new(identity, group_scope)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(Self { inner })
        }

        #[wasm_bindgen(getter)]
        pub fn suite(&self) -> String {
            VOICE_MLS_SUITE_ID.to_string()
        }

        #[wasm_bindgen(js_name = keyPackageB64)]
        pub fn key_package_b64(&self) -> String {
            self.inner.key_package_b64().to_string()
        }

        #[wasm_bindgen(js_name = refreshKeyPackage)]
        pub fn refresh_key_package(&mut self) -> Result<String, JsValue> {
            self.inner
                .refresh_key_package()
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = isActive)]
        pub fn is_active(&self) -> bool {
            self.inner.is_active()
        }

        #[wasm_bindgen(js_name = hasPendingCommit)]
        pub fn has_pending_commit(&self) -> bool {
            self.inner.has_pending_commit()
        }

        #[wasm_bindgen(js_name = createGroupJson)]
        pub fn create_group_json(&mut self) -> Result<String, JsValue> {
            let snap = self
                .inner
                .create_group()
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = stageSyncMembersJson)]
        pub fn stage_sync_members_json(
            &mut self,
            add_peers_json: &str,
            remove_ids_json: &str,
        ) -> Result<String, JsValue> {
            let adds: Vec<PendingKeyPackage> = serde_json::from_str(add_peers_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let removes: Vec<String> = serde_json::from_str(remove_ids_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let result = self
                .inner
                .stage_sync_members(&adds, &removes)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&result).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = stageSelfUpdateJson)]
        pub fn stage_self_update_json(&mut self) -> Result<String, JsValue> {
            let staged = self
                .inner
                .stage_self_update()
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&staged).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = commitConfirmedJson)]
        pub fn commit_confirmed_json(&mut self) -> Result<String, JsValue> {
            let snap = self
                .inner
                .commit_confirmed()
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = clearPendingCommit)]
        pub fn clear_pending_commit(&mut self) -> Result<(), JsValue> {
            self.inner
                .clear_pending_commit()
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = joinFromWelcomeJson)]
        pub fn join_from_welcome_json(&mut self, welcome_b64: &str) -> Result<String, JsValue> {
            let snap = self
                .inner
                .join_from_welcome(welcome_b64)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = processCommitJson)]
        pub fn process_commit_json(&mut self, commit_b64: &str) -> Result<String, JsValue> {
            let snap = self
                .inner
                .process_commit(commit_b64)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = snapshotJson)]
        pub fn snapshot_json(&self) -> Result<String, JsValue> {
            let snap = self
                .inner
                .export_snapshot()
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }
    }

    fn parse_vault_mode(mode: &str) -> Result<crate::vault::VaultKeyMode, JsValue> {
        match mode {
            "prf" => Ok(crate::vault::VaultKeyMode::Prf),
            "recovery" => Ok(crate::vault::VaultKeyMode::Recovery),
            _ => Err(JsValue::from_str("vault mode must be 'prf' or 'recovery'")),
        }
    }

    fn decode_amk_b64(amk_b64: &str) -> Result<zeroize::Zeroizing<[u8; 32]>, JsValue> {
        let raw = zeroize::Zeroizing::new(
            B64.decode(amk_b64)
                .map_err(|e| JsValue::from_str(&e.to_string()))?,
        );
        if raw.len() != 32 {
            return Err(JsValue::from_str("amk_b64 must decode to 32 bytes"));
        }
        let mut amk = zeroize::Zeroizing::new([0u8; 32]);
        amk.copy_from_slice(&raw);
        Ok(amk)
    }

    #[wasm_bindgen(js_name = generateAmkB64)]
    pub fn wasm_generate_amk_b64() -> Result<String, JsValue> {
        let amk = crate::vault::generate_amk().map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(B64.encode(&*amk))
    }

    #[wasm_bindgen(js_name = generateRecoveryKey)]
    pub fn wasm_generate_recovery_key() -> Result<String, JsValue> {
        crate::vault::generate_recovery_key().map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen(js_name = parseRecoveryKeyB64)]
    pub fn wasm_parse_recovery_key_b64(input: &str) -> Result<String, JsValue> {
        let key = crate::vault::parse_recovery_key(input)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(B64.encode(&*key))
    }

    #[wasm_bindgen(js_name = prfEvalSaltBytes)]
    pub fn wasm_prf_eval_salt_bytes(origin: &str, account_id: &str) -> Result<Vec<u8>, JsValue> {
        let salt = crate::vault::prf_eval_salt(origin, account_id)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(salt.to_vec())
    }

    #[wasm_bindgen(js_name = wrapAmkJson)]
    pub fn wasm_wrap_amk_json(
        origin: &str,
        account_id: &str,
        mode: &str,
        secret_b64: &str,
        amk_b64: &str,
    ) -> Result<String, JsValue> {
        let m = parse_vault_mode(mode)?;
        let secret = zeroize::Zeroizing::new(
            B64.decode(secret_b64)
                .map_err(|e| JsValue::from_str(&e.to_string()))?,
        );
        let amk = decode_amk_b64(amk_b64)?;
        let blob = crate::vault::wrap_amk(origin, account_id, m, &secret, &amk)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        serde_json::to_string(&blob).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen(js_name = unwrapAmkB64)]
    pub fn wasm_unwrap_amk_b64(
        origin: &str,
        account_id: &str,
        mode: &str,
        secret_b64: &str,
        blob_json: &str,
    ) -> Result<String, JsValue> {
        let m = parse_vault_mode(mode)?;
        let secret = zeroize::Zeroizing::new(
            B64.decode(secret_b64)
                .map_err(|e| JsValue::from_str(&e.to_string()))?,
        );
        let blob: crate::vault::SealedBlob =
            serde_json::from_str(blob_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let amk = crate::vault::unwrap_amk(origin, account_id, m, &secret, &blob)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(B64.encode(&*amk))
    }

    #[wasm_bindgen(js_name = sealVaultBlobJson)]
    pub fn wasm_seal_vault_blob_json(
        origin: &str,
        account_id: &str,
        purpose: &str,
        amk_b64: &str,
        plaintext: &[u8],
    ) -> Result<String, JsValue> {
        let amk = decode_amk_b64(amk_b64)?;
        let blob = crate::vault::seal_vault_blob(origin, account_id, purpose, &amk, plaintext)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        serde_json::to_string(&blob).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen(js_name = openVaultBlobBytes)]
    pub fn wasm_open_vault_blob_bytes(
        origin: &str,
        account_id: &str,
        purpose: &str,
        amk_b64: &str,
        blob_json: &str,
    ) -> Result<Vec<u8>, JsValue> {
        let amk = decode_amk_b64(amk_b64)?;
        let blob: crate::vault::SealedBlob =
            serde_json::from_str(blob_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        crate::vault::open_vault_blob(origin, account_id, purpose, &amk, &blob)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub struct WasmEncryptedAttachment {
        ciphertext: Vec<u8>,
        meta_json: String,
    }

    #[wasm_bindgen]
    impl WasmEncryptedAttachment {
        #[wasm_bindgen(getter)]
        pub fn ciphertext(&self) -> Vec<u8> {
            self.ciphertext.clone()
        }

        #[wasm_bindgen(getter, js_name = metaJson)]
        pub fn meta_json(&self) -> String {
            self.meta_json.clone()
        }
    }

    #[wasm_bindgen(js_name = encryptAttachment)]
    pub fn wasm_encrypt_attachment(plaintext: &[u8]) -> Result<WasmEncryptedAttachment, JsValue> {
        let enc = crate::attachment::encrypt_attachment(plaintext)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let meta_json =
            serde_json::to_string(&enc.meta).map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(WasmEncryptedAttachment {
            ciphertext: enc.ciphertext,
            meta_json,
        })
    }

    #[wasm_bindgen(js_name = decryptAttachment)]
    pub fn wasm_decrypt_attachment(
        ciphertext: &[u8],
        key_b64: &str,
        iv_b64: &str,
        expected_sha256_hex: &str,
    ) -> Result<Vec<u8>, JsValue> {
        crate::attachment::decrypt_attachment(ciphertext, key_b64, iv_b64, expected_sha256_hex)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    #[wasm_bindgen]
    pub struct WasmMessagingMlsClient {
        inner: crate::messaging::MessagingMlsClient,
    }

    #[wasm_bindgen]
    impl WasmMessagingMlsClient {
        #[wasm_bindgen(constructor)]
        pub fn new(account_id: &str, device_id: &str) -> Result<Self, JsValue> {
            let inner = crate::messaging::MessagingMlsClient::new(account_id, device_id)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(Self { inner })
        }

        #[wasm_bindgen(js_name = importEncryptedState)]
        pub fn import_encrypted_state(
            origin: &str,
            expected_account_id: &str,
            expected_device_id: &str,
            amk_b64: &str,
            sealed_json: &str,
        ) -> Result<Self, JsValue> {
            let amk = decode_amk_b64(amk_b64)?;
            let sealed: crate::vault::SealedBlob = serde_json::from_str(sealed_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let inner = crate::messaging::MessagingMlsClient::import_encrypted_state(
                origin,
                expected_account_id,
                expected_device_id,
                &amk,
                &sealed,
            )
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(Self { inner })
        }

        #[wasm_bindgen(getter, js_name = accountId)]
        pub fn account_id(&self) -> String {
            self.inner.account_id().to_string()
        }

        #[wasm_bindgen(getter, js_name = deviceId)]
        pub fn device_id(&self) -> String {
            self.inner.device_id().to_string()
        }

        #[wasm_bindgen(getter, js_name = ownCredential)]
        pub fn own_credential(&self) -> String {
            self.inner.own_credential().to_string()
        }

        #[wasm_bindgen(getter, js_name = identityPubB64)]
        pub fn identity_pub_b64(&self) -> String {
            self.inner.identity_pub_b64()
        }

        #[wasm_bindgen(js_name = hasGroup)]
        pub fn has_group(&self, scope: &str) -> bool {
            self.inner.has_group(scope)
        }

        #[wasm_bindgen(js_name = hasPendingCommit)]
        pub fn has_pending_commit(&self, scope: &str) -> bool {
            self.inner.has_pending_commit(scope)
        }

        #[wasm_bindgen(js_name = generateKeyPackagesJson)]
        pub fn generate_key_packages_json(&self, count: usize) -> Result<String, JsValue> {
            let kps = self
                .inner
                .generate_key_packages(count)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&kps).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = createGroupJson)]
        pub fn create_group_json(&mut self, scope: &str) -> Result<String, JsValue> {
            let snap = self
                .inner
                .create_group(scope)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = stageSyncDevicesJson)]
        pub fn stage_sync_devices_json(
            &mut self,
            scope: &str,
            add_devices_json: &str,
            remove_credentials_json: &str,
        ) -> Result<String, JsValue> {
            let adds: Vec<crate::messaging::PendingDeviceKeyPackage> =
                serde_json::from_str(add_devices_json)
                    .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let removes: Vec<String> = serde_json::from_str(remove_credentials_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let res = self
                .inner
                .stage_sync_devices(scope, &adds, &removes)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&res).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = stageSelfUpdateJson)]
        pub fn stage_self_update_json(&mut self, scope: &str) -> Result<String, JsValue> {
            let staged = self
                .inner
                .stage_self_update(scope)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&staged).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = commitConfirmedJson)]
        pub fn commit_confirmed_json(&mut self, scope: &str) -> Result<String, JsValue> {
            let snap = self
                .inner
                .commit_confirmed(scope)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = clearPendingCommit)]
        pub fn clear_pending_commit(&mut self, scope: &str) -> Result<(), JsValue> {
            self.inner
                .clear_pending_commit(scope)
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = dropGroup)]
        pub fn drop_group(&mut self, scope: &str) {
            self.inner.drop_group_state(scope);
        }

        #[wasm_bindgen(js_name = joinFromWelcomeVerifiedJson)]
        pub fn join_from_welcome_verified_json(
            &mut self,
            expected_scope: &str,
            welcome_b64: &str,
            expected_keys_json: &str,
        ) -> Result<String, JsValue> {
            let expected: BTreeMap<String, String> = serde_json::from_str(expected_keys_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let snap = self
                .inner
                .join_from_welcome_verified(expected_scope, welcome_b64, &expected)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = processCommitVerifiedJson)]
        pub fn process_commit_verified_json(
            &mut self,
            scope: &str,
            commit_b64: &str,
            expected_keys_json: &str,
        ) -> Result<String, JsValue> {
            let expected: BTreeMap<String, String> = serde_json::from_str(expected_keys_json)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let snap = self
                .inner
                .process_commit_verified(scope, commit_b64, &expected)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = signDmToggle)]
        pub fn sign_dm_toggle(
            &self,
            scope: &str,
            enabled: bool,
            ts: f64,
        ) -> Result<String, JsValue> {
            self.inner
                .sign_dm_toggle(scope, enabled, ts.max(0.0) as u64)
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = verifyDmToggle)]
        pub fn verify_dm_toggle(
            &self,
            scope: &str,
            actor_account: &str,
            actor_device: &str,
            enabled: bool,
            ts: f64,
            sig_b64: &str,
            kt_fallback_pub_b64: Option<String>,
        ) -> bool {
            self.inner
                .verify_dm_toggle(
                    scope,
                    actor_account,
                    actor_device,
                    enabled,
                    ts.max(0.0) as u64,
                    sig_b64,
                    kt_fallback_pub_b64.as_deref(),
                )
                .is_ok()
        }

        #[wasm_bindgen(js_name = snapshotJson)]
        pub fn snapshot_json(&self, scope: &str) -> Result<String, JsValue> {
            let snap = self
                .inner
                .snapshot(scope)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&snap).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = encryptMessageJson)]
        pub fn encrypt_message_json(
            &self,
            scope: &str,
            plaintext: &str,
        ) -> Result<String, JsValue> {
            let env = self
                .inner
                .encrypt_message(scope, plaintext)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&env).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = decryptMessage)]
        pub fn decrypt_message(
            &self,
            scope: &str,
            sender_account: &str,
            envelope_json: &str,
        ) -> Result<String, JsValue> {
            let env: crate::messaging::EncryptedMessageEnvelope =
                serde_json::from_str(envelope_json)
                    .map_err(|e| JsValue::from_str(&e.to_string()))?;
            self.inner
                .decrypt_message(scope, sender_account, &env)
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = decryptMessageLive)]
        pub fn decrypt_message_live(
            &self,
            scope: &str,
            sender_account: &str,
            envelope_json: &str,
        ) -> Result<String, JsValue> {
            let env: crate::messaging::EncryptedMessageEnvelope =
                serde_json::from_str(envelope_json)
                    .map_err(|e| JsValue::from_str(&e.to_string()))?;
            self.inner
                .decrypt_message_live(scope, sender_account, &env)
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = exportKeyringJson)]
        pub fn export_keyring_json(&self) -> Result<String, JsValue> {
            self.inner
                .export_keyring_json()
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = mergeKeyringJson)]
        pub fn merge_keyring_json(&mut self, json: &str) -> Result<usize, JsValue> {
            self.inner
                .merge_keyring_json(json)
                .map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = exportEncryptedStateJson)]
        pub fn export_encrypted_state_json(
            &self,
            origin: &str,
            amk_b64: &str,
        ) -> Result<String, JsValue> {
            let amk = decode_amk_b64(amk_b64)?;
            let sealed = self
                .inner
                .export_encrypted_state(origin, &amk)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            serde_json::to_string(&sealed).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen(js_name = takeDroppedScopesJson)]
        pub fn take_dropped_scopes_json(&mut self) -> Result<String, JsValue> {
            let scopes = self.inner.take_dropped_scopes();
            serde_json::to_string(&scopes).map_err(|e| JsValue::from_str(&e.to_string()))
        }
    }

    #[wasm_bindgen(js_name = verifyKtSthJson)]
    pub fn verify_kt_sth_json(expected_origin: &str, sth_json: &str) -> Result<String, JsValue> {
        let sth: crate::kt::KtSignedTreeHead =
            serde_json::from_str(sth_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let root = crate::kt::verify_sth(expected_origin, &sth)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(crate::kt::encode_hex32(&root))
    }

    #[wasm_bindgen(js_name = verifyKtProofBundleJson)]
    pub fn verify_kt_proof_bundle_json(
        expected_origin: &str,
        expected_owner_id: &str,
        bundle_json: &str,
        previous_checkpoint_json: Option<String>,
    ) -> Result<String, JsValue> {
        let bundle: crate::kt::KtProofBundle =
            serde_json::from_str(bundle_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let prev: Option<crate::kt::KtCheckpoint> = match previous_checkpoint_json {
            Some(ref s) if !s.trim().is_empty() => {
                Some(serde_json::from_str(s).map_err(|e| JsValue::from_str(&e.to_string()))?)
            }
            _ => None,
        };
        let verified = crate::kt::verify_kt_proof_bundle(
            expected_origin,
            expected_owner_id,
            &bundle,
            prev.as_ref(),
        )
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
        serde_json::to_string(&verified).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    const SCOPE: &str = "rooftop-voice-v1:https://hub.rooftop.gg:ch-lounge";
    pub(crate) const HOUR: i64 = 3600;

    thread_local! {
        /// How many seconds the clock of the device at work is off, for what it offers.
        pub(crate) static CLOCK_OFF: std::cell::Cell<i64> = const { std::cell::Cell::new(0) };
    }

    /// Whoever opens the call, or enters it, may have a clock off by hours: it is what the others read that counts.
    #[test]
    fn a_call_goes_through_whatever_the_clocks_say() {
        for off in [-30 * 24 * HOUR, -14 * HOUR, -HOUR - 2, HOUR + 2, 14 * HOUR, 30 * 24 * HOUR] {
            for opener_is_off in [true, false] {
                CLOCK_OFF.set(if opener_is_off { off } else { 0 });
                let mut opener = VoiceMlsSession::new("m-opener", SCOPE).unwrap();
                opener.create_group().unwrap();
                CLOCK_OFF.set(if opener_is_off { 0 } else { off });
                let mut comer = VoiceMlsSession::new("m-comer", SCOPE).unwrap();
                CLOCK_OFF.set(0);
                let peer = PendingKeyPackage { id: "m-comer".into(), key_package: comer.key_package_b64().to_string() };
                let staged = opener.stage_sync_members(&[peer], &[]).unwrap();
                assert!(staged.rejected_ids.is_empty(), "let in with a clock {off} s off");
                let theirs = opener.commit_confirmed().unwrap();
                let commit = staged.commit.unwrap();
                let ours = comer.join_from_welcome(commit.welcome_b64.as_deref().unwrap()).unwrap();
                assert_eq!(ours.privacy_code, theirs.privacy_code);
            }
        }
    }

    #[test]
    fn xwing_three_party_join_remove_pcs_and_privacy_code_match() {
        let mut alice = VoiceMlsSession::new("m-alice", SCOPE).unwrap();
        let mut bob = VoiceMlsSession::new("m-bob", SCOPE).unwrap();
        let mut carol = VoiceMlsSession::new("m-carol", SCOPE).unwrap();

        // 1. Alice starts solo epoch 0
        let s0 = alice.create_group().unwrap();
        assert_eq!(s0.epoch, 0);
        assert_eq!(s0.key_index, 0);
        assert_eq!(s0.suite, VOICE_MLS_SUITE_ID);
        assert_eq!(s0.members, vec!["m-alice"]);
        assert_eq!(s0.sender_keys.len(), 1);
        assert_eq!(s0.sender_keys[0].key_bytes().unwrap().len(), 32);
        assert_eq!(s0.privacy_code.split(' ').count(), 6);

        // 2. Alice stages adding Bob and Carol in ONE atomic X-Wing commit
        let res1 = alice
            .stage_sync_members(
                &[
                    PendingKeyPackage { id: "m-bob".into(), key_package: bob.key_package_b64().to_string() },
                    PendingKeyPackage { id: "m-carol".into(), key_package: carol.key_package_b64().to_string() },
                ],
                &[],
            )
            .unwrap();
        let staged1 = res1.commit.expect("commit staged");
        assert_eq!(staged1.expected_epoch, 0);
        assert_eq!(staged1.added, vec!["m-bob", "m-carol"]);
        assert!(staged1.rejected_ids.is_empty());
        let welcome1 = staged1.welcome_b64.expect("welcome emitted");

        // Server confirms CAS -> Alice merges, Bob & Carol join from the same Welcome
        let a1 = alice.commit_confirmed().unwrap();
        let b1 = bob.join_from_welcome(&welcome1).unwrap();
        let c1 = carol.join_from_welcome(&welcome1).unwrap();

        assert_eq!(a1.epoch, 1);
        assert_eq!(a1.key_index, 1);
        assert_eq!(a1, b1);
        assert_eq!(b1, c1);
        assert_eq!(a1.members, vec!["m-alice", "m-bob", "m-carol"]);
        assert_ne!(a1.privacy_code, s0.privacy_code);
        assert_ne!(
            a1.sender_keys[0].key_b64,
            s0.sender_keys[0].key_b64,
            "epoch transition must rotate sender SFrame keys (forward secrecy)"
        );

        // Distinct sender keys per participant in the same epoch
        assert_ne!(a1.sender_keys[0].key_b64, a1.sender_keys[1].key_b64);
        assert_ne!(a1.sender_keys[1].key_b64, a1.sender_keys[2].key_b64);

        // 3. Carol leaves -> Bob (demonstrating committer handoff!) removes Carol in epoch 2
        let staged2 = bob
            .stage_sync_members(&[], &["m-carol".to_string()])
            .unwrap()
            .commit
            .expect("remove commit");
        assert_eq!(staged2.expected_epoch, 1);
        assert_eq!(staged2.removed, vec!["m-carol"]);
        assert!(staged2.welcome_b64.is_none());

        let b2 = bob.commit_confirmed().unwrap();
        let a2 = alice.process_commit(&staged2.commit_b64).unwrap();
        assert_eq!(a2.epoch, 2);
        assert_eq!(a2, b2);
        assert_eq!(a2.members, vec!["m-alice", "m-bob"]);
        // Removed Carol gets explicit RemovedFromGroup terminal error and is deactivated (no zombie group)
        assert!(matches!(
            carol.process_commit(&staged2.commit_b64),
            Err(CryptoError::RemovedFromGroup)
        ));
        assert!(!carol.is_active());
        assert_ne!(a2.sender_keys[0].key_b64, a1.sender_keys[0].key_b64);

        // 4. Bob re-joins with a fresh KeyPackage (simulating reconnect/rekey): old leaf replaced atomically
        let mut bob_rejoined = VoiceMlsSession::new("m-bob", SCOPE).unwrap();
        let staged3 = alice
            .stage_sync_members(
                &[PendingKeyPackage { id: "m-bob".into(), key_package: bob_rejoined.key_package_b64().to_string() }],
                &[],
            )
            .unwrap()
            .commit
            .expect("replace leaf commit");
        assert_eq!(staged3.removed, vec!["m-bob"]);
        assert_eq!(staged3.added, vec!["m-bob"]);
        let a3 = alice.commit_confirmed().unwrap();
        let b3 = bob_rejoined
            .join_from_welcome(staged3.welcome_b64.as_deref().unwrap())
            .unwrap();
        assert_eq!(a3.epoch, 3);
        assert_eq!(a3, b3);
        assert_eq!(a3.members, vec!["m-alice", "m-bob"]);

        // 5. Periodic PCS self-update rotates all keys without membership change
        let staged4 = alice.stage_self_update().unwrap();
        let a4 = alice.commit_confirmed().unwrap();
        let b4 = bob_rejoined.process_commit(&staged4.commit_b64).unwrap();
        assert_eq!(a4.epoch, 4);
        assert_eq!(a4, b4);
        assert_ne!(a4.sender_keys[0].key_b64, a3.sender_keys[0].key_b64);
    }

    #[test]
    fn rejects_cross_room_welcome_replay_and_invalid_key_packages_without_dos() {
        let mut alice = VoiceMlsSession::new("m-alice", SCOPE).unwrap();
        let mut bob_other_room =
            VoiceMlsSession::new("m-bob", "rooftop-voice-v1:https://evil.example:ch-lounge")
                .unwrap();
        let mut dave_valid = VoiceMlsSession::new("m-dave", SCOPE).unwrap();

        alice.create_group().unwrap();
        // Batch containing ONLY invalid/self-conflicting KeyPackages still reports rejected_ids with commit == None
        let rej_only = alice
            .stage_sync_members(
                &[
                    PendingKeyPackage { id: "m-alice".into(), key_package: dave_valid.key_package_b64().to_string() },
                    PendingKeyPackage { id: "m-only-bad".into(), key_package: "!!!".to_string() },
                ],
                &[],
            )
            .unwrap();
        assert!(rej_only.commit.is_none());
        assert_eq!(rej_only.rejected_ids, vec!["m-alice", "m-only-bad"]);

        let mut eve_forging_dave = VoiceMlsSession::new("m-dave", SCOPE).unwrap();
        let staged = alice
            .stage_sync_members(
                &[
                    PendingKeyPackage { id: "m-bad1".into(), key_package: "not-valid-base64!!!".to_string() },
                    PendingKeyPackage { id: "m-bad2".into(), key_package: B64.encode(b"garbage-mls-bytes") },
                    // Eve authenticated as m-eve tries to impersonate m-dave's BasicCredential -> MUST be rejected!
                    PendingKeyPackage { id: "m-eve".into(), key_package: eve_forging_dave.key_package_b64().to_string() },
                    PendingKeyPackage { id: "m-bob".into(), key_package: bob_other_room.key_package_b64().to_string() },
                    PendingKeyPackage { id: "m-dave".into(), key_package: dave_valid.key_package_b64().to_string() },
                ],
                &[],
            )
            .unwrap()
            .commit
            .expect("valid peers still added despite bad KeyPackages");

        // Garbage KPs AND Eve's forged-credential KP were isolated and rejected; valid peers succeeded in the same batch.
        assert_eq!(staged.rejected_ids, vec!["m-bad1", "m-bad2", "m-eve"]);
        assert_eq!(staged.added, vec!["m-bob", "m-dave"]);
        let welcome = staged.welcome_b64.unwrap();
        let a1 = alice.commit_confirmed().unwrap();

        // Eve CANNOT decrypt the welcome intended for Bob & Dave, and her spent/rejected KeyPackage rotates cleanly.
        let eve_kp_before = eve_forging_dave.key_package_b64().to_string();
        assert!(eve_forging_dave.join_from_welcome(&welcome).is_err());
        assert_ne!(eve_forging_dave.key_package_b64(), eve_kp_before);

        // Bob in a different server/room scope MUST reject the replayed Welcome and rotate his consumed KeyPackage!
        let bob_kp_before = bob_other_room.key_package_b64().to_string();
        let err = bob_other_room.join_from_welcome(&welcome).unwrap_err();
        assert!(matches!(err, CryptoError::GroupScopeMismatch));
        assert_ne!(bob_other_room.key_package_b64(), bob_kp_before);

        // Dave in the matching scope succeeds cleanly.
        let d1 = dave_valid.join_from_welcome(&welcome).unwrap();
        assert_eq!(a1, d1);
    }

    #[test]
    fn cas_conflict_clears_pending_commit_cleanly() {
        let mut alice = VoiceMlsSession::new("m-alice", SCOPE).unwrap();
        let mut bob = VoiceMlsSession::new("m-bob", SCOPE).unwrap();
        let mut carol = VoiceMlsSession::new("m-carol", SCOPE).unwrap();

        alice.create_group().unwrap();
        let s1 = alice
            .stage_sync_members(
                &[PendingKeyPackage { id: "m-bob".into(), key_package: bob.key_package_b64().to_string() }],
                &[],
            )
            .unwrap()
            .commit
            .unwrap();
        alice.commit_confirmed().unwrap();
        bob.join_from_welcome(s1.welcome_b64.as_deref().unwrap())
            .unwrap();

        // Both Alice and Bob stage competing commits at epoch 1
        let _alice_losing = alice.stage_self_update().unwrap();
        let bob_winning = bob
            .stage_sync_members(
                &[PendingKeyPackage { id: "m-carol".into(), key_package: carol.key_package_b64().to_string() }],
                &[],
            )
            .unwrap()
            .commit
            .unwrap();

        assert!(alice.has_pending_commit());
        // Incoming commit while a pending commit exists MUST NOT silently destroy Alice's pending commit!
        assert!(matches!(
            alice.process_commit(&bob_winning.commit_b64),
            Err(CryptoError::PendingCommitExists)
        ));
        assert!(alice.has_pending_commit());

        // Server rejects Alice (cas_conflict) -> Alice clears pending commit explicitly, then merges Bob's winning commit
        alice.clear_pending_commit().unwrap();
        assert!(!alice.has_pending_commit());
        let b2 = bob.commit_confirmed().unwrap();
        let a2 = alice.process_commit(&bob_winning.commit_b64).unwrap();
        let c2 = carol
            .join_from_welcome(bob_winning.welcome_b64.as_deref().unwrap())
            .unwrap();
        assert_eq!(a2.epoch, 2);
        assert_eq!(a2, b2);
        assert_eq!(b2, c2);
    }
}
