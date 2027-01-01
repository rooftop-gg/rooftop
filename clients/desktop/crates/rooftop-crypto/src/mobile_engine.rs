//! Shared persistent post-quantum E2EE messaging engine (`mls-xwing-dm-v1`) for native mobile
//! clients (iOS Swift C-FFI and Android Kotlin JNI).
//!
//! Covers:
//! - Persistent OpenMLS X-Wing (ML-KEM-768 + X25519) for Opt-in Encrypted 1:1/Group DMs and
//!   Opt-in Encrypted Private Channels.
//! - Account Key Vault (AMK + 55-char Crockford Base32 Recovery Key + optimistic CAS
//!   encrypted keyring sync + explicit vault unlock, lock-on-mismatch, & reset).
//! - Fail-closed Key Transparency (`rooftop-kt-v1` Ed25519 STH + RFC 6962 inclusion + append-only
//!   consistency) bound directly to MLS leaf signature keys before admission.
//! - Client-side AES-256-GCM + key-committing SHA-256 attachment encryption & decryption.
//! - OS Keychain / Keystore-encrypted local state file (`v2` AES-256-GCM envelope) with `0600`
//!   permissions, wiped cleanly on logout.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::CryptoError;
use crate::attachment::{decrypt_attachment, encrypt_attachment};
use crate::kt::{
    KtAsks, KtCheckpoint, KtLogLeaf, KtMember, KtProofBundle, KtSignedTreeHead, devices_before,
    kt_member, normalize_kt_origin, verify_kt_answer,
};
use crate::messaging::{
    DM_MLS_SUITE_ID, EncryptedMessageEnvelope as CryptoEnvelope, MessagingMlsClient,
    PendingDeviceKeyPackage,
};
use crate::vault::{
    SealedBlob, VaultKeyMode, ct_eq, generate_amk, generate_recovery_key, open_vault_blob,
    parse_recovery_key, seal_vault_blob, unwrap_amk, wrap_amk,
};

const KP_BATCH_SIZE: usize = 6;
const KP_REFILL_THRESHOLD: usize = 4;
const MAX_DECRYPT_CACHE: usize = 2_000;
const CAS_MAX_RETRIES: u8 = 4;
const INFLIGHT_OP_TTL: Duration = Duration::from_secs(15);
const RETRY_UNJOINED_SYNC_COOLDOWN: Duration = Duration::from_secs(30);

pub fn canonical_dm_conv_key(a: &str, b_or_group: &str) -> String {
    if a.starts_with("g:") {
        a.to_string()
    } else if b_or_group.starts_with("g:") {
        b_or_group.to_string()
    } else if a <= b_or_group {
        format!("{a}:{b_or_group}")
    } else {
        format!("{b_or_group}:{a}")
    }
}

pub fn dm_mls_scope(server_origin: &str, conv_key: &str) -> String {
    let normalized = normalize_kt_origin(server_origin);
    format!(
        "rooftop-dm-v1:{}:{normalized}:{}",
        normalized.len(),
        conv_key.trim()
    )
}

pub fn channel_mls_scope(server_origin: &str, channel_id: &str) -> String {
    let normalized = normalize_kt_origin(server_origin);
    format!(
        "rooftop-ch-v1:{}:{normalized}:{}",
        normalized.len(),
        channel_id.trim()
    )
}

/// Extract the Wire target (`peerAccountId`, `g:<groupId>`, or `channelId`) from a canonical scope.
pub fn target_from_scope(scope: &str, self_owner_id: &str) -> Option<String> {
    if let Some(rest) = scope.strip_prefix("rooftop-dm-v1:") {
        let (len_str, after_len) = rest.split_once(':')?;
        let origin_len: usize = len_str.parse().ok()?;
        if after_len.len() <= origin_len || after_len.as_bytes().get(origin_len) != Some(&b':') {
            return None;
        }
        let tail = &after_len[origin_len + 1..];
        if tail.starts_with("g:") {
            return (tail.len() > 2).then(|| tail.to_string());
        }
        let (a, b) = tail.split_once(':')?;
        if a.is_empty() || b.is_empty() || b.contains(':') {
            return None;
        }
        if a == self_owner_id {
            return Some(b.to_string());
        }
        if b == self_owner_id {
            return Some(a.to_string());
        }
        return None;
    }
    if let Some(rest) = scope.strip_prefix("rooftop-ch-v1:") {
        let (len_str, after_len) = rest.split_once(':')?;
        let origin_len: usize = len_str.parse().ok()?;
        if after_len.len() <= origin_len || after_len.as_bytes().get(origin_len) != Some(&b':') {
            return None;
        }
        let tail = &after_len[origin_len + 1..];
        return (!tail.is_empty()).then(|| tail.to_string());
    }
    None
}

pub fn encode_device_credential(owner_id: &str, device_id: &str) -> String {
    format!(
        "{}:{}:{}:{}",
        owner_id.len(),
        owner_id,
        device_id.len(),
        device_id
    )
}

fn partition_hash(origin: &str, owner_id: &str) -> String {
    let clean_origin = normalize_kt_origin(origin);
    let mut h = Sha256::new();
    h.update(b"rooftop-mobile-e2ee-v1:");
    h.update(clean_origin.len().to_string().as_bytes());
    h.update(b":");
    h.update(clean_origin.as_bytes());
    h.update(b":");
    h.update(owner_id.len().to_string().as_bytes());
    h.update(b":");
    h.update(owner_id.as_bytes());
    h.finalize().iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn atomic_write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create_dir_all: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let tmp = path.with_extension("tmp");
    let mut f = fs::File::create(&tmp).map_err(|e| format!("create tmp: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    f.write_all(bytes).map_err(|e| format!("write tmp: {e}"))?;
    f.sync_all().map_err(|e| format!("sync tmp: {e}"))?;
    drop(f);
    fs::rename(&tmp, path).map_err(|e| format!("rename tmp: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MobileVaultState {
    Initializing,
    Locked,
    Ready,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAttachmentDescriptor {
    pub id: String,
    pub key_b64: String,
    pub iv_b64: String,
    pub sha256_hex: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spoiler: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileDecryptedPayload {
    pub v: u8,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<MobileAttachmentDescriptor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit_msg_id: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileSessionInfo {
    pub scope: String,
    pub epoch: u64,
    pub suite: String,
    pub safety_code: String,
    pub device_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileKtStatus {
    pub verified: bool,
    pub tree_size: u64,
    pub consistency_verified: bool,
    pub device_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mismatch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileReadySend {
    pub target: String,
    pub envelope: CryptoEnvelope,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub file_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nonce: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edit_msg_id: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileBlockedError {
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nonce: Option<String>,
    /// What the apps report: a fixed word, never an id.
    #[serde(default)]
    pub code: String,
    pub message: String,
}

fn blocked_code(message: &str) -> &'static str {
    if message.contains("Key Transparency") {
        "kt_check_failed"
    } else if message.contains("revoked device") || message.contains("sync E2EE devices") {
        "device_sync_failed"
    } else if message.contains("aucun appareil") || message.contains("startup key") {
        "recipient_no_device"
    } else if message.starts_with("E2EE (") {
        "server_refused"
    } else {
        "mls_failed"
    }
}

/// What a Key Transparency alert is about. The apps choose their words, and what they report, from it alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KtAlertCode {
    /// A device joined the account since the last check: worth telling, not a fault.
    NewDevice,
    /// The log, its proof or a key does not match what was expected.
    Mismatch,
    /// The server gave no proof to check.
    ProofRefused,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MobileStepOutcome {
    #[serde(default)]
    pub outbound_ops: Vec<Value>,
    #[serde(default)]
    pub ready_sends: Vec<MobileReadySend>,
    #[serde(default)]
    pub blocked_errors: Vec<MobileBlockedError>,
    #[serde(default)]
    pub kt_alerts: Vec<String>,
    /// The code of each of `kt_alerts`, in the same order.
    #[serde(default)]
    pub kt_codes: Vec<KtAlertCode>,
    pub state_changed: bool,
}

impl MobileStepOutcome {
    fn kt_alert(&mut self, code: KtAlertCode, detail: String) {
        self.kt_alerts.push(detail);
        self.kt_codes.push(code);
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct MobileEnqueueSendReq {
    pub is_dm: bool,
    pub target: String,
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<MobileAttachmentDescriptor>,
    #[serde(default)]
    pub file_ids: Vec<String>,
    #[serde(default)]
    pub reply: Option<u64>,
    #[serde(default)]
    pub nonce: Option<String>,
    #[serde(default)]
    pub edit_msg_id: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MobileDecryptReq {
    pub is_dm: bool,
    pub target: String,
    pub sender_id: String,
    pub envelope: CryptoEnvelope,
    pub msg_id: u64,
    #[serde(default)]
    pub is_live: bool,
    #[serde(default)]
    pub is_edit: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MobileDecryptResp {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<MobileAttachmentDescriptor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unreadable_reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sync_op: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MobileStatusResp {
    pub vault_state: MobileVaultState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery_key: Option<String>,
    pub device_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<MobileSessionInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kt: Option<MobileKtStatus>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireVaultRecord {
    version: u64,
    #[serde(default)]
    wrapped_by_recovery: Option<SealedBlob>,
    #[serde(default)]
    keyring: Option<SealedBlob>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireDeviceBundle {
    owner_id: String,
    device_id: String,
    identity_pub: String,
    #[serde(default)]
    key_package: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireStoredEvent {
    epoch: u64,
    kind: String,
    sender_owner: String,
    sender_device: String,
    payload: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum WireServerOp {
    #[serde(rename_all = "camelCase")]
    DevicePublished {
        device_id: String,
        remaining_kps: usize,
    },
    #[serde(rename_all = "camelCase")]
    KpLow {
        device_id: String,
        remaining_kps: usize,
    },
    #[serde(rename_all = "camelCase")]
    DeviceRevoked {
        owner_id: String,
        device_id: String,
        #[serde(default)]
        scope: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    RejoinRequested {
        scope: String,
        target: String,
        owner_id: String,
        device_id: String,
    },
    #[serde(rename_all = "camelCase")]
    Devices {
        scope: String,
        target: String,
        group_epoch: Option<u64>,
        devices: Vec<WireDeviceBundle>,
        #[serde(default)]
        events: Vec<WireStoredEvent>,
        #[serde(default)]
        has_more: bool,
    },
    #[serde(rename_all = "camelCase")]
    CommitAck {
        scope: String,
        target: String,
        epoch: u64,
    },
    #[serde(rename_all = "camelCase")]
    CasConflict {
        scope: String,
        target: String,
        #[serde(default)]
        events: Vec<WireStoredEvent>,
    },
    #[serde(rename_all = "camelCase")]
    Commit {
        scope: String,
        target: String,
        epoch: u64,
        sender_owner: String,
        sender_device: String,
        commit: String,
    },
    #[serde(rename_all = "camelCase")]
    Welcome {
        scope: String,
        target: String,
        epoch: u64,
        sender_owner: String,
        sender_device: String,
        welcome: String,
        target_credential: String,
    },
    #[serde(rename_all = "camelCase")]
    SyncEvents {
        scope: String,
        target: String,
        #[serde(default)]
        events: Vec<WireStoredEvent>,
        #[serde(default)]
        has_more: bool,
        #[serde(default)]
        epoch_gap: bool,
    },
    Vault {
        vault: Option<WireVaultRecord>,
    },
    VaultConflict {
        vault: WireVaultRecord,
    },
    #[serde(rename_all = "camelCase")]
    KtProof {
        owner_id: String,
        sth: KtSignedTreeHead,
        #[serde(default)]
        from_tree_size: Option<u64>,
        #[serde(default)]
        consistency_proof: Vec<String>,
        #[serde(default)]
        leaves: Vec<KtLogLeaf>,
    },
    #[serde(rename_all = "camelCase")]
    E2eeError {
        code: String,
        #[serde(default)]
        detail: Option<String>,
        #[serde(default)]
        scope: Option<String>,
        #[serde(default)]
        op_name: Option<String>,
    },
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedMobileState {
    v: u8,
    origin: String,
    owner_id: String,
    device_id: String,
    amk_b64: Option<String>,
    recovery_key: Option<String>,
    vault_version: u64,
    sealed_client: Option<SealedBlob>,
    #[serde(default)]
    kt_checkpoint: Option<KtCheckpoint>,
    #[serde(default)]
    known_self_devices: Vec<String>,
    #[serde(default)]
    known_self_keys: BTreeMap<String, String>,
    /// Whether the account's own device list was ever verified. Absent from a state written by an older version.
    #[serde(default)]
    self_checked: Option<bool>,
}

/// Authenticated v2 on-disk envelope sealed with the OS Keychain / Keystore storage key so
/// neither `amk_b64` nor `recovery_key` nor MLS metadata ever sits in plaintext on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedMobileEnvelopeV2 {
    v: u8,
    origin: String,
    owner_id: String,
    sealed: SealedBlob,
}

#[derive(Debug, Clone)]
struct PendingDevicesGate {
    received_at: Instant,
    target: String,
    group_epoch: Option<u64>,
    devices: Vec<WireDeviceBundle>,
    waiting_owners: HashSet<String>,
}

#[derive(Debug, Clone)]
struct PendingEventsGate {
    target: String,
    events: Vec<WireStoredEvent>,
    waiting_owners: HashSet<String>,
    retried_owners: HashSet<String>,
    flush_after: bool,
}

#[derive(Debug, Clone)]
struct PendingSend {
    scope: String,
    target: String,
    text: String,
    attachments: Vec<MobileAttachmentDescriptor>,
    file_ids: Vec<String>,
    reply: Option<u64>,
    nonce: Option<String>,
    edit_msg_id: Option<u64>,
}

#[derive(Debug, Clone)]
struct PendingCommitMeta {
    is_bootstrap: bool,
    expected_epoch: u64,
    needs_rejoin_readd: bool,
    target: String,
    /// The connection dropped before the answer: a `sync` was asked to know whether the server took it.
    reconciling: bool,
}

pub struct MobileE2eeEngine {
    origin: String,
    owner_id: String,
    with_vault: bool,
    state_path: PathBuf,
    client: MessagingMlsClient,
    local_seal_key: [u8; 32],
    amk: Option<[u8; 32]>,
    recovery_key: Option<String>,
    vault_state: MobileVaultState,
    vault_version: u64,
    remote_vault: Option<WireVaultRecord>,
    keyring_dirty: bool,
    pending_sends: HashMap<String, Vec<PendingSend>>,
    inflight_fetch: HashMap<String, Instant>,
    inflight_commit: HashMap<String, PendingCommitMeta>,
    syncing_scopes: HashMap<String, Instant>,
    synced_scopes: HashSet<String>,
    last_sync_at: HashMap<String, Instant>,
    cas_retries: HashMap<String, u8>,
    rejoin_creds: HashMap<String, HashSet<String>>,
    decrypt_cache: HashMap<(String, String, u64, String, String), MobileDecryptedPayload>,
    seen_envelope_msg_ids: HashMap<(String, u64, String, String), u64>,
    preserved_attachments: HashMap<String, Vec<MobileAttachmentDescriptor>>,
    kt_checkpoint: Option<KtCheckpoint>,
    kt_expected_devices: HashMap<String, BTreeMap<String, String>>,
    kt_verified: HashMap<String, MobileKtStatus>,
    kt_verified_keys: HashMap<String, BTreeMap<String, String>>,
    kt_inflight: HashMap<String, Instant>,
    kt_asks: KtAsks,
    known_self_devices: HashSet<String>,
    /// The key each of the account's devices had when last seen in the log.
    known_self_keys: BTreeMap<String, String>,
    /// False until the account's own device list has been verified once. The reference is then what the log held before
    /// this device: whatever came after it alerts, however late the server let this first check happen.
    self_checked: bool,
    /// The server said, since the app started, that it published this device.
    self_published: bool,
    /// A list without this device, never published nor checked, was already asked for a second time.
    self_asked_again: bool,
    pending_devices_by_scope: HashMap<String, PendingDevicesGate>,
    pending_events_by_scope: HashMap<String, PendingEventsGate>,
}

impl MobileE2eeEngine {
    pub fn open(
        origin: &str,
        owner_id: &str,
        storage_dir: &str,
        device_prefix: &str,
        with_vault: bool,
    ) -> Result<Self, String> {
        Self::open_with_storage_key(origin, owner_id, storage_dir, device_prefix, with_vault, None)
    }

    pub fn open_with_storage_key(
        origin: &str,
        owner_id: &str,
        storage_dir: &str,
        device_prefix: &str,
        with_vault: bool,
        storage_key_b64: Option<&str>,
    ) -> Result<Self, String> {
        if origin.trim().is_empty() || owner_id.trim().is_empty() {
            return Err("origin and owner_id must be non-empty".into());
        }
        let clean_origin = normalize_kt_origin(origin);
        let dir = PathBuf::from(storage_dir);
        fs::create_dir_all(&dir).map_err(|e| format!("create storage dir: {e}"))?;
        let part = partition_hash(&clean_origin, owner_id);
        let state_path = dir.join(format!("e2ee-{part}.json"));

        // Require an OS Keychain / AndroidKeyStore-backed 32-byte sealing key in production so
        // mobile state never silently falls back to an unsealed sibling keyfile on disk.
        let local_seal_key: [u8; 32] = if let Some(k_b64) = storage_key_b64.filter(|s| !s.trim().is_empty()) {
            let raw = B64
                .decode(k_b64.trim())
                .map_err(|e| format!("invalid storage_key_b64: {e}"))?;
            raw.try_into()
                .map_err(|_| "storage_key_b64 must decode to 32 bytes".to_string())?
        } else {
            #[cfg(test)]
            {
                let key_path = dir.join(format!("e2ee-{part}.key"));
                if let Ok(raw) = fs::read(&key_path) {
                    if raw.len() == 32 {
                        <[u8; 32]>::try_from(raw).map_err(|_| "invalid keyfile length".to_string())?
                    } else {
                        let fresh = *generate_amk().map_err(|e| format!("csprng failed: {e}"))?;
                        atomic_write_private(&key_path, &fresh)?;
                        fresh
                    }
                } else {
                    let fresh = *generate_amk().map_err(|e| format!("csprng failed: {e}"))?;
                    atomic_write_private(&key_path, &fresh)?;
                    fresh
                }
            }
            #[cfg(not(test))]
            {
                return Err(
                    "OS keystore storage_key_b64 is required to seal local E2EE state".to_string(),
                );
            }
        };

        let mut loaded: Option<PersistedMobileState> = None;
        if state_path.exists() {
            let raw = fs::read(&state_path)
                .map_err(|e| format!("failed to read existing E2EE state: {e}"))?;
            if !raw.is_empty() {
                if let Ok(env_v2) = serde_json::from_slice::<PersistedMobileEnvelopeV2>(&raw) {
                    if env_v2.v != 2
                        || env_v2.origin != clean_origin
                        || env_v2.owner_id != owner_id
                    {
                        return Err(
                            "existing E2EE state metadata mismatch; refusing to overwrite identity"
                                .into(),
                        );
                    }
                    let plain = open_vault_blob(
                        &clean_origin,
                        owner_id,
                        "mobile-state-v2",
                        &local_seal_key,
                        &env_v2.sealed,
                    )
                    .map_err(|e| {
                        format!(
                            "failed to decrypt existing sealed E2EE state; refusing to overwrite identity: {e}"
                        )
                    })?;
                    let st: PersistedMobileState = serde_json::from_slice(&plain).map_err(|e| {
                        format!(
                            "failed to parse existing sealed E2EE state; refusing to overwrite identity: {e}"
                        )
                    })?;
                    if st.origin != clean_origin || st.owner_id != owner_id {
                        return Err(
                            "existing E2EE inner state mismatch; refusing to overwrite identity"
                                .into(),
                        );
                    }
                    loaded = Some(st);
                } else {
                    // Fail closed on any unsealed or legacy v1 plaintext state in production so a local file writer
                    // cannot downgrade keystore-sealed v2 state or inject an arbitrary AMK.
                    return Err(
                        "corrupt or unsealed E2EE state file; refusing to load or overwrite identity"
                            .into(),
                    );
                }
            }
        }

        let prefix = if device_prefix.trim().is_empty() {
            "mobile"
        } else {
            device_prefix.trim()
        };
        let device_id = match loaded
            .as_ref()
            .map(|s| s.device_id.clone())
            .filter(|d| !d.is_empty())
        {
            Some(existing) => existing,
            None => {
                let rnd = generate_amk().map_err(|e| format!("csprng failed: {e}"))?;
                let hex: String = rnd.iter().take(12).map(|b| format!("{b:02x}")).collect();
                format!("{prefix}-{hex}")
            }
        };

        let amk = loaded
            .as_ref()
            .and_then(|s| s.amk_b64.as_deref())
            .and_then(|b| B64.decode(b).ok())
            .and_then(|v| <[u8; 32]>::try_from(v).ok());
        let recovery_key = loaded.as_ref().and_then(|s| s.recovery_key.clone());
        let vault_version = loaded.as_ref().map(|s| s.vault_version).unwrap_or(0);
        let kt_checkpoint = loaded.as_mut().and_then(|s| s.kt_checkpoint.take());
        let mut known_self_devices: HashSet<String> = loaded
            .as_ref()
            .map(|s| s.known_self_devices.iter().cloned().collect())
            .unwrap_or_default();
        // A state written before `self_checked` existed: only the account's own proof left another device in it. A
        // checkpoint alone may come from a friend's; the log then says what came before this device.
        let self_checked = loaded.as_ref().is_some_and(|s| {
            s.self_checked
                .unwrap_or_else(|| known_self_devices.iter().any(|d| *d != device_id))
        });
        let known_self_keys = loaded
            .as_mut()
            .map(|s| std::mem::take(&mut s.known_self_keys))
            .unwrap_or_default();
        known_self_devices.insert(device_id.clone());

        let client = match loaded.as_ref().and_then(|s| s.sealed_client.as_ref()) {
            Some(blob) => MessagingMlsClient::import_encrypted_state(
                &clean_origin,
                owner_id,
                &device_id,
                &local_seal_key,
                blob,
            )
            .map_err(|e| {
                format!(
                    "failed to restore existing MLS client state; refusing to overwrite identity: {e}"
                )
            })?,
            None => MessagingMlsClient::new(owner_id, &device_id).map_err(|e| e.to_string())?,
        };

        let vault_state = if !with_vault || amk.is_some() {
            MobileVaultState::Ready
        } else {
            MobileVaultState::Initializing
        };

        let engine = Self {
            origin: clean_origin,
            owner_id: owner_id.to_string(),
            with_vault,
            state_path,
            client,
            local_seal_key,
            amk,
            recovery_key,
            vault_state,
            vault_version,
            remote_vault: None,
            keyring_dirty: false,
            pending_sends: HashMap::new(),
            inflight_fetch: HashMap::new(),
            inflight_commit: HashMap::new(),
            syncing_scopes: HashMap::new(),
            synced_scopes: HashSet::new(),
            last_sync_at: HashMap::new(),
            cas_retries: HashMap::new(),
            rejoin_creds: HashMap::new(),
            decrypt_cache: HashMap::new(),
            seen_envelope_msg_ids: HashMap::new(),
            preserved_attachments: HashMap::new(),
            kt_checkpoint,
            kt_expected_devices: HashMap::new(),
            kt_verified: HashMap::new(),
            kt_verified_keys: HashMap::new(),
            kt_inflight: HashMap::new(),
            kt_asks: KtAsks::default(),
            known_self_devices,
            known_self_keys,
            self_checked,
            self_published: false,
            self_asked_again: false,
            pending_devices_by_scope: HashMap::new(),
            pending_events_by_scope: HashMap::new(),
        };
        // Persist sealed v2 state on open.
        let _ = engine.persist_local();
        Ok(engine)
    }

    fn scope_for(&self, is_dm: bool, target: &str) -> String {
        if is_dm {
            dm_mls_scope(&self.origin, &canonical_dm_conv_key(&self.owner_id, target))
        } else {
            channel_mls_scope(&self.origin, target)
        }
    }

    fn persist_local(&self) -> Result<(), String> {
        let sealed_client = Some(
            self.client
                .export_encrypted_state(&self.origin, &self.local_seal_key)
                .map_err(|e| format!("export client state: {e}"))?,
        );
        let doc = PersistedMobileState {
            v: 2,
            origin: self.origin.clone(),
            owner_id: self.owner_id.clone(),
            device_id: self.client.device_id().to_string(),
            amk_b64: self.amk.map(|k| B64.encode(k)),
            recovery_key: self.recovery_key.clone(),
            vault_version: self.vault_version,
            sealed_client,
            kt_checkpoint: self.kt_checkpoint.clone(),
            known_self_devices: self.known_self_devices.iter().cloned().collect(),
            known_self_keys: self.known_self_keys.clone(),
            self_checked: Some(self.self_checked),
        };
        let plain = serde_json::to_vec(&doc).map_err(|e| format!("serialize state: {e}"))?;
        let sealed = seal_vault_blob(
            &self.origin,
            &self.owner_id,
            "mobile-state-v2",
            &self.local_seal_key,
            &plain,
        )
        .map_err(|e| format!("seal state: {e}"))?;
        let envelope = PersistedMobileEnvelopeV2 {
            v: 2,
            origin: self.origin.clone(),
            owner_id: self.owner_id.clone(),
            sealed,
        };
        let bytes = serde_json::to_vec(&envelope).map_err(|e| format!("serialize envelope: {e}"))?;
        atomic_write_private(&self.state_path, &bytes)
    }

    pub fn sign_dm_toggle(&self, target: &str, enabled: bool, ts: u64) -> Result<Value, String> {
        let scope = self.scope_for(true, target);
        let sig = self
            .client
            .sign_dm_toggle(&scope, enabled, ts)
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "device_id": self.client.device_id(),
            "ts": ts,
            "sig_b64": sig,
        }))
    }

    pub fn verify_dm_toggle(
        &self,
        target: &str,
        actor_account: &str,
        actor_device: &str,
        enabled: bool,
        ts: u64,
        sig_b64: &str,
    ) -> bool {
        let scope = self.scope_for(true, target);
        let kt_pub = self
            .kt_verified_keys
            .get(actor_account)
            .and_then(|m| m.get(actor_device))
            .map(|s| s.as_str());
        self.client
            .verify_dm_toggle(&scope, actor_account, actor_device, enabled, ts, sig_b64, kt_pub)
            .is_ok()
    }

    fn is_inflight(map: &mut HashMap<String, Instant>, key: &str) -> bool {
        if let Some(at) = map.get(key) {
            if at.elapsed() < INFLIGHT_OP_TTL {
                return true;
            }
            map.remove(key);
        }
        false
    }

    pub fn on_connected(&mut self) -> Vec<Value> {
        self.inflight_fetch.clear();
        self.syncing_scopes.clear();
        self.kt_inflight.clear();
        self.kt_asks.reconnected();
        let mut ops = Vec::new();
        if let Ok(kps) = self.client.generate_key_packages(KP_BATCH_SIZE) {
            let _ = self.persist_local();
            ops.push(json!({
                "op": "publish_device",
                "deviceId": self.client.device_id(),
                "identityPub": self.client.identity_pub_b64(),
                "keyPackages": kps,
            }));
        }
        if self.with_vault {
            ops.push(json!({ "op": "vault_get" }));
        }
        // What was asked on the last connection gets no answer any more: whatever waited for it is asked again.
        self.kt_expected_devices.clear();
        for meta in self.inflight_commit.values_mut() {
            meta.reconciling = true;
        }
        let unknown: Vec<String> = self.inflight_commit.keys().cloned().collect();
        for scope in unknown {
            ops.extend(self.ask_whether_commit_landed(&scope));
        }
        let mut to_fetch: BTreeMap<String, String> =
            self.pending_devices_by_scope.drain().map(|(scope, gate)| (scope, gate.target)).collect();
        for (scope, items) in &self.pending_sends {
            if let Some(item) = items.first() {
                to_fetch.insert(scope.clone(), item.target.clone());
            }
        }
        for (scope, target) in to_fetch {
            if !self.inflight_commit.contains_key(&scope) {
                self.inflight_fetch.insert(scope.clone(), Instant::now());
                ops.push(json!({ "op": "fetch_devices", "scope": scope, "target": target }));
            }
        }
        let owners: BTreeSet<String> =
            self.pending_events_by_scope.values().flat_map(|gate| gate.waiting_owners.iter().cloned()).collect();
        for owner_id in owners {
            ops.extend(self.queue_kt_proof_for_event(&owner_id));
        }
        ops
    }

    /// After a drop, asks what became of our commit. Nothing when the answer is still on its way.
    fn ask_whether_commit_landed(&mut self, scope: &str) -> Option<Value> {
        let meta = self.inflight_commit.get(scope).filter(|meta| meta.reconciling)?;
        if Self::is_inflight(&mut self.syncing_scopes, scope) {
            return None;
        }
        self.syncing_scopes.insert(scope.to_string(), Instant::now());
        Some(json!({
            "op": "sync",
            "scope": scope,
            "target": meta.target,
            "afterEpoch": if meta.is_bootstrap { -1 } else { meta.expected_epoch as i64 },
            "deviceId": self.client.device_id(),
        }))
    }

    pub fn request_device_sync(&mut self, is_dm: bool, target: &str) -> Option<Value> {
        let scope = self.scope_for(is_dm, target);
        if Self::is_inflight(&mut self.inflight_fetch, &scope) {
            return None;
        }
        self.inflight_fetch.insert(scope.clone(), Instant::now());
        Some(json!({
            "op": "fetch_devices",
            "scope": scope,
            "target": target,
        }))
    }

    pub fn enqueue_send(&mut self, req: MobileEnqueueSendReq) -> MobileStepOutcome {
        let mut out = MobileStepOutcome::default();
        self.ask_refused_again(Instant::now(), &mut out);
        let scope = self.scope_for(req.is_dm, &req.target);
        let attachments = if req.edit_msg_id.is_some() && req.attachments.is_empty() {
            let key = format!("{scope}:{}", req.edit_msg_id.unwrap());
            self.preserved_attachments.get(&key).cloned().unwrap_or_default()
        } else {
            req.attachments
        };
        let item = PendingSend {
            scope: scope.clone(),
            target: req.target.clone(),
            text: req.text,
            attachments,
            file_ids: req.file_ids,
            reply: req.reply,
            nonce: req.nonce,
            edit_msg_id: req.edit_msg_id,
        };
        let has_group = self.client.has_group(&scope);
        let has_rejoin = self.rejoin_creds.get(&scope).is_some_and(|s| !s.is_empty());
        // Block immediate send if any participant account (including our own) has a KT mismatch.
        if let Ok(snap) = self.client.snapshot(&scope) {
            for acc in &snap.accounts {
                if let Some(st) = self.kt_verified.get(acc) {
                    if !st.verified {
                        out.blocked_errors.push(MobileBlockedError {
                            target: item.target,
                            nonce: item.nonce,
                            code: "kt_check_failed".into(),
                            message: "Send blocked: Key Transparency mismatch".into(),
                        });
                        return out;
                    }
                }
            }
        }
        if has_group
            && !self.inflight_commit.contains_key(&scope)
            && !self.pending_devices_by_scope.contains_key(&scope)
            && !self.pending_events_by_scope.contains_key(&scope)
            && !self.pending_sends.contains_key(&scope)
            && !has_rejoin
        {
            match self.encrypt_payload(&item.scope, &item.text, &item.attachments, item.edit_msg_id) {
                Ok(env) => {
                    out.ready_sends.push(MobileReadySend {
                        target: item.target,
                        envelope: env,
                        file_ids: item.file_ids,
                        reply: item.reply,
                        nonce: item.nonce,
                        edit_msg_id: item.edit_msg_id,
                    });
                    return out;
                }
                Err(_) => {}
            }
        }
        // The app may hand over again, after a reconnection, a message that already waits here.
        let waiting = self.pending_sends.entry(scope.clone()).or_default();
        waiting.retain(|other| other.nonce.is_none() || other.nonce != item.nonce);
        waiting.push(item);
        // A proof that never came holds nothing back for ever: the devices are asked again.
        if self
            .pending_devices_by_scope
            .get(&scope)
            .is_some_and(|gate| gate.received_at.elapsed() >= INFLIGHT_OP_TTL)
        {
            self.pending_devices_by_scope.remove(&scope);
        }
        // The server may have refused to say what became of our commit: asked again, or this one would wait for ever.
        out.outbound_ops.extend(self.ask_whether_commit_landed(&scope));
        if !Self::is_inflight(&mut self.inflight_fetch, &scope)
            && !self.inflight_commit.contains_key(&scope)
            && !self.pending_devices_by_scope.contains_key(&scope)
        {
            self.inflight_fetch.insert(scope.clone(), Instant::now());
            out.outbound_ops.push(json!({
                "op": "fetch_devices",
                "scope": scope,
                "target": req.target,
            }));
        }
        out
    }

    fn encrypt_payload(
        &self,
        scope: &str,
        text: &str,
        attachments: &[MobileAttachmentDescriptor],
        edit_msg_id: Option<u64>,
    ) -> Result<CryptoEnvelope, String> {
        let payload = MobileDecryptedPayload {
            v: 1,
            text: text.to_string(),
            attachments: attachments.to_vec(),
            edit_msg_id,
        };
        let raw = serde_json::to_string(&payload).map_err(|e| format!("serialize payload: {e}"))?;
        self.client
            .encrypt_message(scope, &raw)
            .map_err(|e| e.to_string())
    }

    /// Marks a device the server says is revoked (`*`: all those of the account), even while a commit is in flight.
    fn mark_revoked(&mut self, scope: &str, owner_id: &str, device_id: &str) {
        let creds: Vec<String> = if device_id == "*" {
            let devices = self.client.snapshot(scope).map(|s| s.devices).unwrap_or_default();
            devices.into_iter().filter(|d| d.account_id == owner_id).map(|d| d.credential).collect()
        } else {
            vec![encode_device_credential(owner_id, device_id)]
        };
        let own = self.client.own_credential();
        let marked: Vec<String> = creds.into_iter().filter(|cred| *cred != own).collect();
        if !marked.is_empty() {
            self.rejoin_creds.entry(scope.to_string()).or_default().extend(marked);
        }
    }

    /// Forgets the marked devices that have left the conversation, and says if one is still there.
    fn marked_still_there(&mut self, scope: &str) -> bool {
        let Some(marked) = self.rejoin_creds.get_mut(scope) else {
            return false;
        };
        let devices = self.client.snapshot(scope).map(|s| s.devices).unwrap_or_default();
        marked.retain(|cred| devices.iter().any(|d| d.credential == *cred));
        if marked.is_empty() {
            self.rejoin_creds.remove(scope);
            return false;
        }
        true
    }

    /// Sends what waits, unless a device marked in `rejoin_creds` is still in the conversation: its devices are then asked for again, and the answer takes it out.
    fn flush_encrypted(&mut self, scope: &str, target: &str, out: &mut MobileStepOutcome) {
        if self.marked_still_there(scope) {
            if !Self::is_inflight(&mut self.inflight_fetch, scope) {
                self.inflight_fetch.insert(scope.to_string(), Instant::now());
                out.outbound_ops.push(json!({ "op": "fetch_devices", "scope": scope, "target": target }));
            }
            return;
        }
        self.cas_retries.remove(scope);
        let Some(items) = self.pending_sends.remove(scope) else {
            return;
        };
        for item in items {
            match self.encrypt_payload(&item.scope, &item.text, &item.attachments, item.edit_msg_id) {
                Ok(env) => out.ready_sends.push(MobileReadySend {
                    target: item.target,
                    envelope: env,
                    file_ids: item.file_ids,
                    reply: item.reply,
                    nonce: item.nonce,
                    edit_msg_id: item.edit_msg_id,
                }),
                Err(err) => out.blocked_errors.push(MobileBlockedError {
                    target: item.target,
                    nonce: item.nonce,
                    code: "mls_failed".into(),
                    message: format!("E2EE encrypt failed: {err}"),
                }),
            }
        }
    }

    fn fail_pending(&mut self, scope: &str, message: &str, out: &mut MobileStepOutcome) {
        let Some(items) = self.pending_sends.remove(scope) else {
            return;
        };
        for item in items {
            out.blocked_errors.push(MobileBlockedError {
                target: item.target,
                nonce: item.nonce,
                code: blocked_code(message).into(),
                message: message.to_string(),
            });
        }
    }

    fn queue_kt_proof(&mut self, owner_id: &str, expected: BTreeMap<String, String>) -> Option<Value> {
        if owner_id.is_empty() {
            return None;
        }
        self.kt_expected_devices.insert(owner_id.to_string(), expected);
        if Self::is_inflight(&mut self.kt_inflight, owner_id) {
            return None;
        }
        self.kt_inflight.insert(owner_id.to_string(), Instant::now());
        self.kt_asks.sent(owner_id, self.kt_checkpoint.as_ref());
        let mut op = json!({
            "op": "kt_proof",
            "ownerId": owner_id,
        });
        if let Some(cp) = &self.kt_checkpoint {
            op["fromTreeSize"] = json!(cp.tree_size);
        }
        Some(op)
    }

    fn queue_kt_proof_for_event(&mut self, owner_id: &str) -> Option<Value> {
        if owner_id.is_empty() || Self::is_inflight(&mut self.kt_inflight, owner_id) {
            return None;
        }
        self.kt_inflight.insert(owner_id.to_string(), Instant::now());
        self.kt_asks.sent(owner_id, self.kt_checkpoint.as_ref());
        let mut op = json!({
            "op": "kt_proof",
            "ownerId": owner_id,
        });
        if let Some(cp) = &self.kt_checkpoint {
            op["fromTreeSize"] = json!(cp.tree_size);
        }
        Some(op)
    }

    /// The phone has no clock here: what the server had no time for is asked again at the first call that comes late enough.
    fn ask_refused_again(&mut self, now: Instant, out: &mut MobileStepOutcome) {
        if let Some(owner_id) = self.kt_asks.to_ask_again(now) {
            out.outbound_ops.extend(self.queue_kt_proof_for_event(&owner_id));
        }
    }

    fn build_keyring_vault_put(&mut self) -> Option<Value> {
        if !self.with_vault || self.vault_state != MobileVaultState::Ready {
            return None;
        }
        let amk = self.amk?;
        let keyring_json = self.client.export_keyring_json().ok()?;
        let sealed = seal_vault_blob(
            &self.origin,
            &self.owner_id,
            "keyring-v1",
            &amk,
            keyring_json.as_bytes(),
        )
        .ok()?;
        self.keyring_dirty = false;
        Some(json!({
            "op": "vault_put",
            "expectedVersion": self.vault_version,
            "keyring": sealed,
        }))
    }

    fn kt_credential_map(&self) -> BTreeMap<String, String> {
        let mut map = BTreeMap::new();
        for (owner, devs) in &self.kt_verified_keys {
            for (dev_id, pub_b64) in devs {
                map.insert(encode_device_credential(owner, dev_id), pub_b64.clone());
            }
        }
        map
    }

    fn verified_pub_for(&self, owner_id: &str, device_id: &str) -> Option<String> {
        if owner_id == self.owner_id && device_id == self.client.device_id() {
            return Some(self.client.identity_pub_b64());
        }
        self.kt_verified_keys
            .get(owner_id)
            .and_then(|m| m.get(device_id))
            .cloned()
    }

    /// The conversations that still hold a device `owner_id` has left behind, with its credential. An error when one of them holds a device the log never had.
    fn audit_active_groups_against_kt(
        &self,
        owner_id: &str,
        verified_devices: &BTreeMap<String, String>,
        leaves: &[KtLogLeaf],
    ) -> Result<Vec<(String, String)>, String> {
        let own_cred = self.client.own_credential();
        let mut outdated = Vec::new();
        for scope in self.client.group_scopes() {
            let Ok(snap) = self.client.snapshot(&scope) else {
                continue;
            };
            for dev in &snap.devices {
                if dev.account_id != owner_id || dev.credential == own_cred {
                    continue;
                }
                match kt_member(leaves, verified_devices, &dev.device_id, &dev.signature_key_b64) {
                    KtMember::Current => {}
                    KtMember::Replaced | KtMember::Revoked => outdated.push((scope.clone(), dev.credential.clone())),
                    KtMember::Unknown => {
                        return Err(format!(
                            "MLS group leaf {owner_id}/{} was never in the Key Transparency log",
                            dev.device_id
                        ));
                    }
                }
            }
        }
        Ok(outdated)
    }

    /// Asks for the devices of the conversations that hold one left behind: the answer takes it out.
    fn take_out_outdated(&mut self, outdated: Vec<(String, String)>, out: &mut MobileStepOutcome) {
        for (scope, cred) in outdated {
            // No message leaves for this conversation until then, not even after the answer to a commit already sent.
            self.rejoin_creds.entry(scope.clone()).or_default().insert(cred);
            if self.inflight_commit.contains_key(&scope) || self.pending_devices_by_scope.contains_key(&scope) {
                continue;
            }
            let Some(target) = target_from_scope(&scope, &self.owner_id) else {
                continue;
            };
            if !Self::is_inflight(&mut self.inflight_fetch, &scope) {
                self.inflight_fetch.insert(scope.clone(), Instant::now());
                out.outbound_ops.push(json!({ "op": "fetch_devices", "scope": scope, "target": target }));
            }
        }
    }

    fn apply_events(
        &mut self,
        scope: &str,
        target: &str,
        events: &[WireStoredEvent],
        flush_after: bool,
        already_retried: Option<&HashSet<String>>,
        out: &mut MobileStepOutcome,
    ) -> bool {
        if events.is_empty() {
            return false;
        }
        let kt_map = self.kt_credential_map();
        let mut sorted: Vec<WireStoredEvent> = events.to_vec();
        sorted.sort_by_key(|e| (e.epoch, if e.kind == "welcome" { 0u8 } else { 1u8 }));
        let mut changed = false;
        for (idx, ev) in sorted.iter().enumerate() {
            let cur_epoch = self.client.snapshot(scope).ok().map(|s| s.epoch);
            let res: Option<Result<(), CryptoError>> = if ev.kind == "welcome" {
                if cur_epoch.is_none_or(|e| ev.epoch > e) {
                    Some(
                        self.client
                            .join_from_welcome_verified(scope, &ev.payload, &kt_map)
                            .map(|_| {
                                self.inflight_commit.remove(scope);
                                self.cas_retries.remove(scope);
                            }),
                    )
                } else {
                    None
                }
            } else if ev.kind == "commit" && cur_epoch.is_some_and(|e| ev.epoch == e + 1) {
                if ev.sender_owner == self.owner_id
                    && ev.sender_device == self.client.device_id()
                {
                    if self.client.has_pending_commit(scope) {
                        Some(self.client.commit_confirmed(scope).map(|_| {
                            self.inflight_commit.remove(scope);
                        }))
                    } else {
                        None
                    }
                } else {
                    Some(
                        self.client
                            .process_commit_verified(scope, &ev.payload, &kt_map)
                            .map(|_| ()),
                    )
                }
            } else {
                None
            };

            match res {
                Some(Ok(())) => {
                    changed = true;
                }
                Some(Err(CryptoError::KtVerificationRequired(missing_owners))) => {
                    let exhausted = missing_owners.iter().any(|o| {
                        already_retried.is_some_and(|r| r.contains(o))
                            || self.kt_verified.get(o).is_some_and(|s| !s.verified)
                    });
                    if exhausted {
                        let reason = format!(
                            "{target}: Welcome/Commit rejected (device missing from Key Transparency log for {})",
                            missing_owners.join(", ")
                        );
                        out.kt_alert(KtAlertCode::Mismatch, reason);
                        self.fail_pending(
                            scope,
                            "Send blocked: device key missing from Key Transparency log.",
                            out,
                        );
                    } else {
                        let remaining = sorted[idx..].to_vec();
                        let mut waiting = HashSet::new();
                        for owner in &missing_owners {
                            waiting.insert(owner.clone());
                            if let Some(kt_op) = self.queue_kt_proof_for_event(owner) {
                                out.outbound_ops.push(kt_op);
                            }
                        }
                        let mut retried = already_retried.cloned().unwrap_or_default();
                        if let Some(prev) = self.pending_events_by_scope.remove(scope) {
                            retried.extend(prev.retried_owners);
                        }
                        self.pending_events_by_scope.insert(
                            scope.to_string(),
                            PendingEventsGate {
                                target: target.to_string(),
                                events: remaining,
                                waiting_owners: waiting,
                                retried_owners: retried,
                                flush_after,
                            },
                        );
                    }
                    break;
                }
                Some(Err(CryptoError::InvalidRoster)) => {
                    let reason = format!(
                        "{target}: Welcome/Commit rejected (MLS key inconsistent with Key Transparency)"
                    );
                    out.kt_alert(KtAlertCode::Mismatch, reason);
                    self.fail_pending(
                        scope,
                        "Send blocked: MLS key rejected (Key Transparency mismatch).",
                        out,
                    );
                    break;
                }
                Some(Err(_)) | None => {}
            }
        }
        if changed {
            self.decrypt_cache.clear();
            let _ = self.persist_local();
        }
        changed
    }

    fn process_verified_devices(
        &mut self,
        scope: &str,
        target: &str,
        group_epoch: Option<u64>,
        devices: &[WireDeviceBundle],
        out: &mut MobileStepOutcome,
    ) {
        // Devices asked twice (before and after a reconnection): the answer to our commit sends what waits.
        if self.inflight_commit.contains_key(scope) {
            return;
        }
        let has_other_device = devices.iter().any(|d| d.owner_id != self.owner_id);
        let has_group = self.client.has_group(scope);
        if !has_other_device && !has_group && group_epoch.is_none() && scope.starts_with("rooftop-dm-v1:") {
            self.fail_pending(
                scope,
                "Le destinataire n'a aucun appareil E2EE actif.",
                out,
            );
            return;
        }

        if !has_group && group_epoch.is_none() {
            let mut to_add: Vec<PendingDeviceKeyPackage> = Vec::new();
            for d in devices {
                if d.key_package.is_none()
                    || (d.owner_id == self.owner_id && d.device_id == self.client.device_id())
                {
                    continue;
                }
                let Some(expected_pub) = self.verified_pub_for(&d.owner_id, &d.device_id) else {
                    self.fail_pending(
                        scope,
                        "Send blocked: device key missing from Key Transparency log.",
                        out,
                    );
                    return;
                };
                to_add.push(PendingDeviceKeyPackage {
                    account_id: d.owner_id.clone(),
                    device_id: d.device_id.clone(),
                    key_package: d.key_package.clone().unwrap(),
                    expected_identity_pub: Some(expected_pub),
                });
            }
            if has_other_device && to_add.is_empty() {
                self.fail_pending(
                    scope,
                    "No startup key available for the recipient.",
                    out,
                );
                return;
            }
            if self.client.create_group(scope).is_err() {
                self.fail_pending(scope, "MLS group init failed", out);
                return;
            }
            match self.client.stage_sync_devices(scope, &to_add, &[]) {
                Ok(sync) if sync.commit.is_some() && sync.rejected_credentials.is_empty() => {
                    let commit = sync.commit.unwrap();
                    self.inflight_commit.insert(
                        scope.to_string(),
                        PendingCommitMeta {
                            is_bootstrap: true,
                            expected_epoch: commit.expected_epoch,
                            needs_rejoin_readd: false,
                            target: target.to_string(),
                            reconciling: false,
                        },
                    );
                    out.outbound_ops.push(json!({
                        "op": "commit",
                        "scope": scope,
                        "target": target,
                        "expectedEpoch": commit.expected_epoch,
                        "commit": commit.commit_b64,
                        "welcome": commit.welcome_b64,
                        "addedCredentials": commit.added_credentials,
                        "removedCredentials": commit.removed_credentials,
                        "isBootstrap": true,
                    }));
                }
                Ok(sync) if !sync.rejected_credentials.is_empty() => {
                    self.client.drop_group_state(scope);
                    out.kt_alert(KtAlertCode::Mismatch, format!(
                        "{target}: MLS key rejected (does not match Key Transparency)"
                    ));
                    self.fail_pending(
                        scope,
                        "Send blocked: a recipient MLS key does not match Key Transparency.",
                        out,
                    );
                }
                _ => {
                    self.client.drop_group_state(scope);
                    self.fail_pending(scope, "MLS bootstrap commit failed", out);
                }
            }
            return;
        }

        if !has_group && group_epoch.is_some() {
            if !Self::is_inflight(&mut self.syncing_scopes, scope) {
                self.syncing_scopes.insert(scope.to_string(), Instant::now());
                out.outbound_ops.push(json!({
                    "op": "sync",
                    "scope": scope,
                    "target": target,
                    "afterEpoch": -1,
                    "deviceId": self.client.device_id(),
                }));
            }
            return;
        }

        let snap = match self.client.snapshot(scope) {
            Ok(s) => s,
            Err(_) => {
                self.fail_pending(scope, "Session E2EE indisponible.", out);
                return;
            }
        };
        let current_creds: HashSet<String> = snap
            .devices
            .iter()
            .map(|d| encode_device_credential(&d.account_id, &d.device_id))
            .collect();
        // Installed again: its old key goes out now, even when the new one has no KeyPackage to come back with yet.
        // Otherwise the next message would still be readable with the old key.
        let replaced: HashSet<String> = snap
            .devices
            .iter()
            .filter(|d| {
                d.credential != self.client.own_credential()
                    && self
                        .verified_pub_for(&d.account_id, &d.device_id)
                        .is_some_and(|key| key != d.signature_key_b64)
            })
            .map(|d| d.credential.clone())
            .collect();
        if !replaced.is_empty() {
            self.rejoin_creds.entry(scope.to_string()).or_default().extend(replaced.iter().cloned());
        }
        let desired_creds: HashSet<String> = devices
            .iter()
            .map(|d| encode_device_credential(&d.owner_id, &d.device_id))
            .collect();
        let creds_with_fresh_kp: HashSet<String> = devices
            .iter()
            .filter(|d| d.key_package.is_some())
            .map(|d| encode_device_credential(&d.owner_id, &d.device_id))
            .collect();

        let mut to_remove: Vec<String> = current_creds
            .iter()
            .filter(|c| !desired_creds.contains(*c) && *c != self.client.own_credential())
            .cloned()
            .collect();
        let mut had_rejoin_remove = false;
        if let Some(rejoins) = self.rejoin_creds.get(scope) {
            for cred in rejoins {
                if current_creds.contains(cred)
                    && cred != self.client.own_credential()
                    && (creds_with_fresh_kp.contains(cred) || replaced.contains(cred))
                    && !to_remove.contains(cred)
                {
                    to_remove.push(cred.clone());
                    had_rejoin_remove = true;
                }
            }
        }
        let mut to_add: Vec<PendingDeviceKeyPackage> = Vec::new();
        for d in devices {
            let cred = encode_device_credential(&d.owner_id, &d.device_id);
            if d.key_package.is_none()
                || current_creds.contains(&cred)
                || (d.owner_id == self.owner_id && d.device_id == self.client.device_id())
            {
                continue;
            }
            let Some(expected_pub) = self.verified_pub_for(&d.owner_id, &d.device_id) else {
                self.fail_pending(
                    scope,
                    "Send blocked: device key missing from Key Transparency log.",
                    out,
                );
                return;
            };
            to_add.push(PendingDeviceKeyPackage {
                account_id: d.owner_id.clone(),
                device_id: d.device_id.clone(),
                key_package: d.key_package.clone().unwrap(),
                expected_identity_pub: Some(expected_pub),
            });
        }

        if !to_add.is_empty() || !to_remove.is_empty() {
            match self.client.stage_sync_devices(scope, &to_add, &to_remove) {
                Ok(sync) if sync.rejected_credentials.is_empty() && sync.commit.is_some() => {
                    let commit = sync.commit.unwrap();
                    // It comes in with this commit: only a mark set from now on would ask for more.
                    if let Some(marked) = self.rejoin_creds.get_mut(scope) {
                        marked.retain(|cred| !commit.added_credentials.contains(cred));
                    }
                    self.inflight_commit.insert(
                        scope.to_string(),
                        PendingCommitMeta {
                            is_bootstrap: false,
                            expected_epoch: commit.expected_epoch,
                            needs_rejoin_readd: had_rejoin_remove,
                            target: target.to_string(),
                            reconciling: false,
                        },
                    );
                    out.outbound_ops.push(json!({
                        "op": "commit",
                        "scope": scope,
                        "target": target,
                        "expectedEpoch": commit.expected_epoch,
                        "commit": commit.commit_b64,
                        "welcome": commit.welcome_b64,
                        "addedCredentials": commit.added_credentials,
                        "removedCredentials": commit.removed_credentials,
                    }));
                    return;
                }
                Ok(sync) if !sync.rejected_credentials.is_empty() => {
                    let _ = self.client.clear_pending_commit(scope);
                    out.kt_alert(KtAlertCode::Mismatch, format!(
                        "{target}: MLS key rejected while syncing devices"
                    ));
                    self.fail_pending(
                        scope,
                        "Send blocked: MLS key rejected (Key Transparency mismatch).",
                        out,
                    );
                    return;
                }
                _ => {
                    // Fail closed if removing a revoked device or adding a device failed — NEVER
                    // fall through and encrypt to an old roster containing revoked devices!
                    let _ = self.client.clear_pending_commit(scope);
                    self.fail_pending(
                        scope,
                        if !to_remove.is_empty() {
                            "Send blocked: could not remove a revoked device from the E2EE group."
                        } else {
                            "Send blocked: could not sync E2EE devices."
                        },
                        out,
                    );
                    return;
                }
            }
        }

        // These devices are verified: who is marked and has nothing to come back with stays.
        self.rejoin_creds.remove(scope);
        self.flush_encrypted(scope, target, out);
    }

    pub fn handle_server_op(&mut self, op_json: &str) -> Result<MobileStepOutcome, String> {
        let op: WireServerOp =
            serde_json::from_str(op_json).map_err(|e| format!("parse server op: {e}"))?;
        let mut out = MobileStepOutcome::default();
        self.ask_refused_again(Instant::now(), &mut out);
        match op {
            WireServerOp::DevicePublished {
                device_id,
                remaining_kps,
            } => {
                if device_id == self.client.device_id() {
                    self.self_published = true;
                    if remaining_kps <= KP_REFILL_THRESHOLD {
                        if let Ok(kps) = self.client.generate_key_packages(KP_BATCH_SIZE) {
                            let _ = self.persist_local();
                            out.outbound_ops.push(json!({
                                "op": "publish_device",
                                "deviceId": self.client.device_id(),
                                "identityPub": self.client.identity_pub_b64(),
                                "keyPackages": kps,
                            }));
                        }
                    }
                    let mut own = BTreeMap::new();
                    own.insert(
                        self.client.device_id().to_string(),
                        self.client.identity_pub_b64().to_string(),
                    );
                    if let Some(kt_op) = self.queue_kt_proof(&self.owner_id.clone(), own) {
                        out.outbound_ops.push(kt_op);
                    }
                }
            }
            WireServerOp::KpLow {
                device_id,
                remaining_kps,
            } => {
                if device_id == self.client.device_id() && remaining_kps <= KP_REFILL_THRESHOLD {
                    if let Ok(kps) = self.client.generate_key_packages(KP_BATCH_SIZE) {
                        let _ = self.persist_local();
                        out.outbound_ops.push(json!({
                            "op": "publish_device",
                            "deviceId": self.client.device_id(),
                            "identityPub": self.client.identity_pub_b64(),
                            "keyPackages": kps,
                        }));
                    }
                }
            }
            WireServerOp::DeviceRevoked {
                owner_id,
                device_id,
                scope,
            } => {
                if owner_id == self.owner_id && device_id == self.client.device_id() {
                    return Ok(out);
                }
                let scopes_to_sync: Vec<String> = match scope {
                    Some(sc) => vec![sc],
                    None => self.client.scopes_containing_account(&owner_id),
                };
                for sc in scopes_to_sync {
                    if !self.client.has_group(&sc) {
                        continue;
                    }
                    self.mark_revoked(&sc, &owner_id, &device_id);
                    let Some(target) = target_from_scope(&sc, &self.owner_id) else {
                        continue;
                    };
                    if !Self::is_inflight(&mut self.inflight_fetch, &sc) {
                        self.inflight_fetch.insert(sc.clone(), Instant::now());
                        out.outbound_ops.push(json!({
                            "op": "fetch_devices",
                            "scope": sc,
                            "target": target,
                        }));
                    }
                }
            }
            WireServerOp::RejoinRequested {
                scope,
                target,
                owner_id,
                device_id,
            } => {
                if owner_id == self.owner_id && device_id == self.client.device_id() {
                    return Ok(out);
                }
                if !self.client.has_group(&scope) {
                    return Ok(out);
                }
                let cred = encode_device_credential(&owner_id, &device_id);
                self.rejoin_creds.entry(scope.clone()).or_default().insert(cred);
                if !Self::is_inflight(&mut self.inflight_fetch, &scope)
                    && !self.inflight_commit.contains_key(&scope)
                {
                    self.inflight_fetch.insert(scope.clone(), Instant::now());
                    out.outbound_ops.push(json!({
                        "op": "fetch_devices",
                        "scope": scope,
                        "target": target,
                    }));
                }
            }
            WireServerOp::Devices {
                scope,
                target,
                group_epoch,
                devices,
                events,
                has_more,
            } => {
                self.inflight_fetch.remove(&scope);
                if self.apply_events(&scope, &target, &events, false, None, &mut out) {
                    if let Some(put_op) = self.build_keyring_vault_put() {
                        out.outbound_ops.push(put_op);
                    } else if self.with_vault {
                        self.keyring_dirty = true;
                    }
                    out.state_changed = true;
                }
                if has_more {
                    let after_ep = self
                        .client
                        .snapshot(&scope)
                        .ok()
                        .map(|s| s.epoch as i64)
                        .unwrap_or(-1);
                    if !Self::is_inflight(&mut self.syncing_scopes, &scope) {
                        self.syncing_scopes.insert(scope.clone(), Instant::now());
                        out.outbound_ops.push(json!({
                            "op": "sync",
                            "scope": scope,
                            "target": target,
                            "afterEpoch": after_ep,
                            "deviceId": self.client.device_id(),
                        }));
                    }
                    return Ok(out);
                }

                // Gate device admission strictly behind Key Transparency verification for EVERY other
                // device — including other devices on our own account (prevents ghost self-device injection).
                let mut by_owner: HashMap<String, BTreeMap<String, String>> = HashMap::new();
                for d in &devices {
                    if !(d.owner_id == self.owner_id && d.device_id == self.client.device_id()) {
                        by_owner
                            .entry(d.owner_id.clone())
                            .or_default()
                            .insert(d.device_id.clone(), d.identity_pub.clone());
                    }
                }
                let mut waiting_owners: HashSet<String> = HashSet::new();
                for (peer_owner, expected) in by_owner {
                    if let Some(st) = self.kt_verified.get(&peer_owner) {
                        if !st.verified {
                            self.fail_pending(
                                &scope,
                                "Send blocked: Key Transparency check failed",
                                &mut out,
                            );
                            return Ok(out);
                        }
                    }
                    let all_verified = self.kt_verified_keys.get(&peer_owner).is_some_and(|known| {
                        expected.iter().all(|(dev_id, pub_k)| {
                            known
                                .get(dev_id)
                                .is_some_and(|k| ct_eq(k.as_bytes(), pub_k.trim().as_bytes()))
                        })
                    });
                    if !all_verified {
                        waiting_owners.insert(peer_owner.clone());
                        if let Some(kt_op) = self.queue_kt_proof(&peer_owner, expected) {
                            out.outbound_ops.push(kt_op);
                        }
                    }
                }
                if !waiting_owners.is_empty() {
                    self.pending_devices_by_scope.insert(
                        scope.clone(),
                        PendingDevicesGate {
                            received_at: Instant::now(),
                            target,
                            group_epoch,
                            devices,
                            waiting_owners,
                        },
                    );
                    return Ok(out);
                }
                self.process_verified_devices(&scope, &target, group_epoch, &devices, &mut out);
            }
            WireServerOp::CommitAck {
                scope,
                target,
                epoch,
            } => {
                let matches = self
                    .inflight_commit
                    .get(&scope)
                    .is_some_and(|m| m.expected_epoch.saturating_add(1) == epoch);
                if !matches {
                    return Ok(out);
                }
                let Some(meta) = self.inflight_commit.remove(&scope) else {
                    return Ok(out);
                };
                self.cas_retries.remove(&scope);
                if self.client.commit_confirmed(&scope).is_err() {
                    let _ = self.client.clear_pending_commit(&scope);
                    self.fail_pending(&scope, "E2EE commit confirm failed", &mut out);
                    out.state_changed = true;
                    return Ok(out);
                }
                self.decrypt_cache.clear();
                let _ = self.persist_local();
                if let Some(put_op) = self.build_keyring_vault_put() {
                    out.outbound_ops.push(put_op);
                } else if self.with_vault {
                    self.keyring_dirty = true;
                }
                let had_rejoin = self.rejoin_creds.get(&scope).is_some_and(|s| !s.is_empty());
                if meta.needs_rejoin_readd
                    && had_rejoin
                    && !Self::is_inflight(&mut self.inflight_fetch, &scope)
                {
                    self.inflight_fetch.insert(scope.clone(), Instant::now());
                    out.outbound_ops.push(json!({
                        "op": "fetch_devices",
                        "scope": scope,
                        "target": target,
                    }));
                }
                self.flush_encrypted(&scope, &target, &mut out);
                out.state_changed = true;
            }
            WireServerOp::CasConflict {
                scope,
                target,
                events,
                ..
            } => {
                let _ = self.client.clear_pending_commit(&scope);
                let was_bootstrap = self
                    .inflight_commit
                    .remove(&scope)
                    .map(|m| m.is_bootstrap)
                    .unwrap_or(false);
                if was_bootstrap
                    && self
                        .client
                        .snapshot(&scope)
                        .ok()
                        .is_none_or(|s| s.epoch == 0)
                {
                    self.client.drop_group_state(&scope);
                }
                if self.apply_events(&scope, &target, &events, false, None, &mut out) {
                    if let Some(put_op) = self.build_keyring_vault_put() {
                        out.outbound_ops.push(put_op);
                    } else if self.with_vault {
                        self.keyring_dirty = true;
                    }
                    out.state_changed = true;
                }
                let retries = {
                    let e = self.cas_retries.entry(scope.clone()).or_insert(0);
                    *e = e.saturating_add(1);
                    *e
                };
                if retries < CAS_MAX_RETRIES {
                    if !Self::is_inflight(&mut self.inflight_fetch, &scope) {
                        self.inflight_fetch.insert(scope.clone(), Instant::now());
                        out.outbound_ops.push(json!({
                            "op": "fetch_devices",
                            "scope": scope,
                            "target": target,
                        }));
                    }
                } else {
                    self.cas_retries.remove(&scope);
                    self.fail_pending(&scope, "E2EE CAS conflict retry limit reached", &mut out);
                }
            }
            WireServerOp::Commit {
                scope,
                target,
                epoch,
                sender_owner,
                sender_device,
                commit,
            } => {
                if sender_owner == self.owner_id && sender_device == self.client.device_id() {
                    return Ok(out);
                }
                let ev = WireStoredEvent {
                    epoch,
                    kind: "commit".into(),
                    sender_owner,
                    sender_device,
                    payload: commit,
                };
                if self.apply_events(&scope, &target, &[ev], false, None, &mut out) {
                    if let Some(put_op) = self.build_keyring_vault_put() {
                        out.outbound_ops.push(put_op);
                    } else if self.with_vault {
                        self.keyring_dirty = true;
                    }
                    out.state_changed = true;
                }
            }
            WireServerOp::Welcome {
                scope,
                target,
                epoch,
                sender_owner,
                sender_device,
                welcome,
                target_credential,
            } => {
                if target_credential != self.client.own_credential() {
                    return Ok(out);
                }
                let ev = WireStoredEvent {
                    epoch,
                    kind: "welcome".into(),
                    sender_owner,
                    sender_device,
                    payload: welcome,
                };
                if self.apply_events(&scope, &target, &[ev], true, None, &mut out) {
                    if let Some(put_op) = self.build_keyring_vault_put() {
                        out.outbound_ops.push(put_op);
                    } else if self.with_vault {
                        self.keyring_dirty = true;
                    }
                    if !self.pending_events_by_scope.contains_key(&scope) {
                        self.flush_encrypted(&scope, &target, &mut out);
                    }
                    out.state_changed = true;
                }
            }
            WireServerOp::SyncEvents {
                scope,
                target,
                events,
                has_more,
                epoch_gap,
                ..
            } => {
                self.syncing_scopes.remove(&scope);
                let mut rolled_back = false;
                if let Some(meta) = self.inflight_commit.get(&scope) {
                    if !meta.reconciling {
                        return Ok(out);
                    }
                    let ours_landed = !epoch_gap
                        && events.iter().any(|ev| {
                            ev.kind == "commit"
                                && ev.epoch == meta.expected_epoch + 1
                                && ev.sender_owner == self.owner_id
                                && ev.sender_device == self.client.device_id()
                        });
                    if !ours_landed {
                        rolled_back = true;
                        let is_bootstrap = meta.is_bootstrap;
                        self.inflight_commit.remove(&scope);
                        let _ = self.client.clear_pending_commit(&scope);
                        if is_bootstrap && self.client.snapshot(&scope).ok().is_none_or(|s| s.epoch == 0) {
                            self.client.drop_group_state(&scope);
                        }
                    }
                }
                if epoch_gap {
                    self.client.drop_group_state(&scope);
                    out.state_changed = true;
                }
                let before_epoch = self.client.snapshot(&scope).ok().map(|s| s.epoch);
                let has_pending_sends = self.pending_sends.contains_key(&scope);
                if self.apply_events(&scope, &target, &events, has_pending_sends, None, &mut out) {
                    if let Some(put_op) = self.build_keyring_vault_put() {
                        out.outbound_ops.push(put_op);
                    } else if self.with_vault {
                        self.keyring_dirty = true;
                    }
                    out.state_changed = true;
                }
                // The server never took our commit: nothing leaves before the devices are asked again.
                if rolled_back
                    && self.pending_sends.contains_key(&scope)
                    && !self.pending_events_by_scope.contains_key(&scope)
                {
                    if !has_more {
                        self.synced_scopes.insert(scope.clone());
                    }
                    self.inflight_fetch.insert(scope.clone(), Instant::now());
                    out.outbound_ops.push(json!({ "op": "fetch_devices", "scope": scope, "target": target }));
                    out.state_changed = true;
                    return Ok(out);
                }
                let after_epoch = self.client.snapshot(&scope).ok().map(|s| s.epoch);
                if has_more && after_epoch.is_some_and(|ae| before_epoch.is_none_or(|be| ae > be)) {
                    if let Some(ep) = after_epoch {
                        self.syncing_scopes.insert(scope.clone(), Instant::now());
                        out.outbound_ops.push(json!({
                            "op": "sync",
                            "scope": scope,
                            "target": target,
                            "afterEpoch": ep as i64,
                            "deviceId": self.client.device_id(),
                        }));
                    }
                } else {
                    if self.synced_scopes.insert(scope.clone()) {
                        out.state_changed = true;
                    }
                    if self.client.has_group(&scope)
                        && self.pending_sends.contains_key(&scope)
                        && !self.pending_events_by_scope.contains_key(&scope)
                    {
                        self.flush_encrypted(&scope, &target, &mut out);
                    }
                }
            }
            WireServerOp::Vault { vault } => {
                if !self.with_vault {
                    return Ok(out);
                }
                match vault {
                    None => {
                        let amk = match self.amk {
                            Some(k) => k,
                            None => *generate_amk().map_err(|e| format!("csprng failed: {e}"))?,
                        };
                        let rec = match &self.recovery_key {
                            Some(r) if !r.trim().is_empty() => r.clone(),
                            _ => generate_recovery_key()
                                .map_err(|e| format!("recovery key generation failed: {e}"))?,
                        };
                        let rec_bytes = parse_recovery_key(&rec)
                            .map_err(|e| format!("invalid recovery key: {e}"))?;
                        let wrapped = wrap_amk(
                            &self.origin,
                            &self.owner_id,
                            VaultKeyMode::Recovery,
                            &rec_bytes[..],
                            &amk,
                        )
                        .map_err(|e| format!("wrap amk failed: {e}"))?;
                        self.amk = Some(amk);
                        self.recovery_key = Some(rec);
                        self.vault_version = 0;
                        self.vault_state = MobileVaultState::Ready;
                        let _ = self.persist_local();
                        let keyring_blob = self
                            .client
                            .export_keyring_json()
                            .ok()
                            .and_then(|kj| {
                                seal_vault_blob(
                                    &self.origin,
                                    &self.owner_id,
                                    "keyring-v1",
                                    &amk,
                                    kj.as_bytes(),
                                )
                                .ok()
                            });
                        out.outbound_ops.push(json!({
                            "op": "vault_put",
                            "expectedVersion": 0,
                            "wrappedByRecovery": wrapped,
                            "keyring": keyring_blob,
                        }));
                        out.state_changed = true;
                    }
                    Some(v) => {
                        if v.version < self.vault_version {
                            // Ignore stale/rolled-back remote vault snapshots.
                            return Ok(out);
                        }
                        let is_newer_version = v.version > self.vault_version;
                        self.vault_version = v.version;
                        self.remote_vault = Some(v.clone());
                        if let Some(amk) = self.amk {
                            let mut amk_mismatch = false;
                            let mut merged_any = false;
                            let recovery_confirmed = match (
                                v.wrapped_by_recovery.as_ref(),
                                self.recovery_key.as_deref(),
                            ) {
                                (Some(wr), Some(local_rec)) => Some(
                                    parse_recovery_key(local_rec)
                                        .ok()
                                        .and_then(|rb| {
                                            unwrap_amk(
                                                &self.origin,
                                                &self.owner_id,
                                                VaultKeyMode::Recovery,
                                                &rb[..],
                                                wr,
                                            )
                                            .ok()
                                        })
                                        .is_some_and(|unwrapped| ct_eq(&*unwrapped, &amk)),
                                ),
                                _ => None,
                            };
                            if let Some(ref kb) = v.keyring {
                                match open_vault_blob(
                                    &self.origin,
                                    &self.owner_id,
                                    "keyring-v1",
                                    &amk,
                                    kb,
                                ) {
                                    Ok(plain) => {
                                        if let Ok(s) = std::str::from_utf8(&plain) {
                                            if let Ok(added) = self.client.merge_keyring_json(s) {
                                                if added > 0 {
                                                    self.decrypt_cache.clear();
                                                    merged_any = true;
                                                }
                                            }
                                        }
                                    }
                                    Err(_) => {
                                        // Only treat as remote vault rotation when version advanced
                                        // AND our local recovery wrapper does NOT confirm our AMK;
                                        // a corrupt keyring blob alone must never wipe a valid local AMK.
                                        if is_newer_version && recovery_confirmed != Some(true) {
                                            amk_mismatch = true;
                                        }
                                    }
                                }
                            } else if recovery_confirmed == Some(false) && is_newer_version {
                                amk_mismatch = true;
                            }
                            if amk_mismatch {
                                // Remote vault was reset or initialized with a different AMK: lock
                                // cleanly (matching Desktop) instead of overwriting the remote keyring!
                                self.amk = None;
                                self.recovery_key = None;
                                self.vault_state = MobileVaultState::Locked;
                                self.keyring_dirty = false;
                                let _ = self.persist_local();
                                out.state_changed = true;
                            } else {
                                self.vault_state = MobileVaultState::Ready;
                                let _ = self.persist_local();
                                if self.keyring_dirty {
                                    if let Some(put_op) = self.build_keyring_vault_put() {
                                        out.outbound_ops.push(put_op);
                                    }
                                }
                                if merged_any {
                                    out.state_changed = true;
                                }
                            }
                        } else {
                            self.vault_state = MobileVaultState::Locked;
                            let _ = self.persist_local();
                            out.state_changed = true;
                        }
                    }
                }
            }
            WireServerOp::VaultConflict { vault } => {
                if vault.version < self.vault_version {
                    return Ok(out);
                }
                let is_newer_version = vault.version > self.vault_version;
                self.vault_version = vault.version;
                self.remote_vault = Some(vault.clone());
                if let Some(amk) = self.amk {
                    let mut amk_mismatch = false;
                    let recovery_confirmed = match (
                        vault.wrapped_by_recovery.as_ref(),
                        self.recovery_key.as_deref(),
                    ) {
                        (Some(wr), Some(local_rec)) => Some(
                            parse_recovery_key(local_rec)
                                .ok()
                                .and_then(|rb| {
                                    unwrap_amk(
                                        &self.origin,
                                        &self.owner_id,
                                        VaultKeyMode::Recovery,
                                        &rb[..],
                                        wr,
                                    )
                                    .ok()
                                })
                                .is_some_and(|unwrapped| ct_eq(&*unwrapped, &amk)),
                        ),
                        _ => None,
                    };
                    if let Some(ref kb) = vault.keyring {
                        match open_vault_blob(
                            &self.origin,
                            &self.owner_id,
                            "keyring-v1",
                            &amk,
                            kb,
                        ) {
                            Ok(plain) => {
                                if let Ok(s) = std::str::from_utf8(&plain) {
                                    let _ = self.client.merge_keyring_json(s);
                                }
                            }
                            Err(_) => {
                                // Only treat as a remote vault rotation when version advanced and
                                // our local recovery wrapper does NOT confirm our AMK.
                                if is_newer_version && recovery_confirmed != Some(true) {
                                    amk_mismatch = true;
                                }
                            }
                        }
                    } else if recovery_confirmed == Some(false) && is_newer_version {
                        amk_mismatch = true;
                    }
                    if amk_mismatch {
                        self.amk = None;
                        self.recovery_key = None;
                        self.vault_state = MobileVaultState::Locked;
                        self.keyring_dirty = false;
                        let _ = self.persist_local();
                    } else {
                        let _ = self.persist_local();
                        if let Some(put_op) = self.build_keyring_vault_put() {
                            out.outbound_ops.push(put_op);
                        }
                    }
                }
                out.state_changed = true;
            }
            WireServerOp::KtProof {
                owner_id,
                sth,
                from_tree_size,
                consistency_proof,
                leaves,
            } => {
                self.kt_inflight.remove(&owner_id);
                let bundle = KtProofBundle {
                    owner_id: owner_id.clone(),
                    sth,
                    from_tree_size,
                    consistency_proof,
                    leaves,
                };
                let ask = self.kt_asks.answered(&bundle);
                match verify_kt_answer(
                    &self.origin,
                    &bundle,
                    ask.as_ref(),
                    self.kt_checkpoint.as_ref(),
                ) {
                    // What waits for this account keeps waiting.
                    Ok(None) => out.outbound_ops.extend(self.queue_kt_proof_for_event(&owner_id)),
                    Ok(Some(verified)) => {
                        let expected = self.kt_expected_devices.remove(&owner_id);
                        let mut mismatch = None;
                        let mut code = KtAlertCode::Mismatch;
                        if let Some(exp) = &expected {
                            for (dev_id, pub_key) in exp {
                                if verified.active_devices.get(dev_id) != Some(pub_key) {
                                    mismatch = Some(format!(
                                        "device {dev_id} key missing or mismatched in KT log"
                                    ));
                                    break;
                                }
                            }
                        }
                        let mut outdated = Vec::new();
                        if mismatch.is_none() {
                            match self.audit_active_groups_against_kt(
                                &owner_id,
                                &verified.active_devices,
                                &bundle.leaves,
                            ) {
                                Ok(found) => outdated = found,
                                Err(reason) => mismatch = Some(reason),
                            }
                        }
                        let own_device = self.client.device_id().to_string();
                        let before_us = (owner_id == self.owner_id)
                            .then(|| devices_before(&bundle.leaves, &own_device))
                            .flatten();
                        if mismatch.is_none() && owner_id == self.owner_id {
                            if before_us.is_none() {
                                if !(self.self_published || self.self_checked) {
                                    // The answer may have crossed our publication, or that one was lost: publish and
                                    // ask once more, in that order. What waits for this account keeps waiting.
                                    // An answer to what was asked before that says nothing more.
                                    let publish = !self.self_asked_again;
                                    if publish || ask.is_some_and(|ask| ask.before_publishing_again) {
                                        self.self_asked_again = true;
                                        if publish {
                                            self.kt_asks.publishing_again(&owner_id);
                                        }
                                        if let Some(Ok(kps)) =
                                            publish.then(|| self.client.generate_key_packages(KP_BATCH_SIZE))
                                        {
                                            let _ = self.persist_local();
                                            out.outbound_ops.push(json!({
                                                "op": "publish_device",
                                                "deviceId": self.client.device_id(),
                                                "identityPub": self.client.identity_pub_b64(),
                                                "keyPackages": kps,
                                            }));
                                        }
                                        out.outbound_ops
                                            .extend(self.queue_kt_proof(&owner_id, expected.unwrap_or_default()));
                                        return Ok(out);
                                    }
                                    // Refused (too many devices) or hidden: the phone cannot tell, so it says so.
                                    code = KtAlertCode::ProofRefused;
                                }
                                mismatch = Some("this device is missing from KT log".into());
                            } else if verified
                                .active_devices
                                .get(&own_device)
                                .is_some_and(|key| *key != self.client.identity_pub_b64())
                            {
                                mismatch = Some("this device's key was replaced in KT log".into());
                            }
                        }
                        if mismatch.is_none() {
                            // Self-monitoring: detect any unexpected/unrecognized device committed on our own account.
                            if let Some(before_us) = before_us {
                                if !self.self_checked {
                                    self.known_self_devices.extend(before_us.keys().cloned());
                                    self.known_self_keys.extend(before_us);
                                }
                                let unknown_self: Vec<String> = verified
                                    .active_devices
                                    .keys()
                                    .filter(|d| !self.known_self_devices.contains(*d))
                                    .cloned()
                                    .collect();
                                if !unknown_self.is_empty() {
                                    out.kt_alert(KtAlertCode::NewDevice, format!(
                                        "New device detected on your account in Key Transparency: {}",
                                        unknown_self.join(", ")
                                    ));
                                }
                                if verified.active_devices.iter().any(|(d, key)| {
                                    self.known_self_keys.get(d).is_some_and(|known| known != key)
                                }) {
                                    out.kt_alert(
                                        KtAlertCode::Mismatch,
                                        "The key of a device on your account changed in Key Transparency".into(),
                                    );
                                }
                                self.known_self_devices
                                    .extend(verified.active_devices.keys().cloned());
                                self.known_self_keys.extend(verified.active_devices.clone());
                                self.self_checked = true;
                            }
                            self.kt_checkpoint = Some(verified.checkpoint.clone());
                            self.kt_verified_keys
                                .insert(owner_id.clone(), verified.active_devices.clone());
                            let _ = self.persist_local();
                            self.kt_verified.insert(
                                owner_id.clone(),
                                MobileKtStatus {
                                    verified: true,
                                    tree_size: verified.checkpoint.tree_size,
                                    consistency_verified: verified.consistency_verified,
                                    device_count: verified.active_devices.len(),
                                    mismatch: None,
                                },
                            );
                            // Before anything that waited is replayed: a message may leave then.
                            self.take_out_outdated(outdated, &mut out);
                            // 1. Replay any deferred Welcomes/Commits awaiting this owner's KT proof FIRST
                            //    so subsequent device sync sees the joined group instead of bootstrapping twice.
                            let ready_event_scopes: Vec<String> = self
                                .pending_events_by_scope
                                .iter_mut()
                                .filter_map(|(sc, gate)| {
                                    if gate.waiting_owners.remove(&owner_id) {
                                        gate.retried_owners.insert(owner_id.clone());
                                    }
                                    gate.waiting_owners.is_empty().then(|| sc.clone())
                                })
                                .collect();
                            for sc in ready_event_scopes {
                                if let Some(gate) = self.pending_events_by_scope.remove(&sc) {
                                    let changed = self.apply_events(
                                        &sc,
                                        &gate.target,
                                        &gate.events,
                                        gate.flush_after,
                                        Some(&gate.retried_owners),
                                        &mut out,
                                    );
                                    if changed {
                                        if let Some(put_op) = self.build_keyring_vault_put() {
                                            out.outbound_ops.push(put_op);
                                        } else if self.with_vault {
                                            self.keyring_dirty = true;
                                        }
                                        if gate.flush_after
                                            && !self.pending_events_by_scope.contains_key(&sc)
                                            && self.client.has_group(&sc)
                                        {
                                            self.flush_encrypted(&sc, &gate.target, &mut out);
                                        }
                                    }
                                }
                            }
                            // 2. Resume any device sync gated on this owner's KT proof.
                            let ready_scopes: Vec<String> = self
                                .pending_devices_by_scope
                                .iter_mut()
                                .filter_map(|(sc, gate)| {
                                    gate.waiting_owners.remove(&owner_id);
                                    gate.waiting_owners.is_empty().then(|| sc.clone())
                                })
                                .collect();
                            for sc in ready_scopes {
                                if let Some(gate) = self.pending_devices_by_scope.remove(&sc) {
                                    self.process_verified_devices(
                                        &sc,
                                        &gate.target,
                                        gate.group_epoch,
                                        &gate.devices,
                                        &mut out,
                                    );
                                }
                            }
                        } else {
                            let reason = mismatch.unwrap();
                            self.kt_verified_keys.remove(&owner_id);
                            self.kt_verified.insert(
                                owner_id.clone(),
                                MobileKtStatus {
                                    verified: false,
                                    tree_size: verified.checkpoint.tree_size,
                                    consistency_verified: verified.consistency_verified,
                                    device_count: verified.active_devices.len(),
                                    mismatch: Some(reason.clone()),
                                },
                            );
                            out.kt_alert(code, format!("{owner_id}: {reason}"));
                            self.fail_gated_scopes_for_owner(&owner_id, &mut out);
                        }
                        out.state_changed = true;
                    }
                    Err(err) => {
                        let reason = err.to_string();
                        self.kt_verified_keys.remove(&owner_id);
                        self.kt_verified.insert(
                            owner_id.clone(),
                            MobileKtStatus {
                                verified: false,
                                tree_size: self
                                    .kt_checkpoint
                                    .as_ref()
                                    .map(|c| c.tree_size)
                                    .unwrap_or(0),
                                consistency_verified: false,
                                device_count: 0,
                                mismatch: Some(reason.clone()),
                            },
                        );
                        out.kt_alert(KtAlertCode::Mismatch, format!("{owner_id}: {reason}"));
                        self.fail_gated_scopes_for_owner(&owner_id, &mut out);
                        out.state_changed = true;
                    }
                }
            }
            WireServerOp::E2eeError {
                code,
                detail,
                scope,
                op_name,
            } => {
                let msg = detail
                    .as_deref()
                    .map(|d| format!("E2EE ({code}): {d}"))
                    .unwrap_or_else(|| format!("E2EE ({code})"));
                if op_name.as_deref() == Some("kt_proof") && code == "rate_limited" {
                    // Too many questions at once says nothing of the account: neither refused nor accepted. Without a
                    // clock to ask again on time, what waited to leave is given back rather than held.
                    if let Some(owner_id) = self.kt_asks.too_many(Instant::now()) {
                        self.kt_inflight.remove(&owner_id);
                        let mut held: HashSet<String> = HashSet::new();
                        self.pending_devices_by_scope.retain(|scope, gate| {
                            let waits = gate.waiting_owners.contains(&owner_id);
                            if waits {
                                held.insert(scope.clone());
                            }
                            !waits
                        });
                        for (scope, gate) in &self.pending_events_by_scope {
                            if gate.waiting_owners.contains(&owner_id) {
                                held.insert(scope.clone());
                            }
                        }
                        for scope in held {
                            self.fail_pending(&scope, "Send blocked: could not sync E2EE devices.", &mut out);
                        }
                    }
                } else if op_name.as_deref() == Some("kt_proof") {
                    let failed_owners: Vec<String> = self.kt_inflight.drain().map(|(o, _)| o).collect();
                    for owner_id in failed_owners {
                        self.kt_verified_keys.remove(&owner_id);
                        self.kt_verified.insert(
                            owner_id.clone(),
                            MobileKtStatus {
                                verified: false,
                                tree_size: self
                                    .kt_checkpoint
                                    .as_ref()
                                    .map(|c| c.tree_size)
                                    .unwrap_or(0),
                                consistency_verified: false,
                                device_count: 0,
                                mismatch: Some(msg.clone()),
                            },
                        );
                        out.kt_alert(KtAlertCode::ProofRefused, format!("{owner_id}: {msg}"));
                        self.fail_gated_scopes_for_owner(&owner_id, &mut out);
                    }
                }
                if let Some(sc) = scope {
                    self.inflight_fetch.remove(&sc);
                    self.syncing_scopes.remove(&sc);
                    self.pending_devices_by_scope.remove(&sc);
                    self.pending_events_by_scope.remove(&sc);
                    if let Some(meta) = self.inflight_commit.remove(&sc) {
                        if op_name.as_deref() == Some("commit") {
                            let _ = self.client.clear_pending_commit(&sc);
                            if meta.is_bootstrap
                                && self.client.snapshot(&sc).ok().is_none_or(|s| s.epoch == 0)
                            {
                                self.client.drop_group_state(&sc);
                            }
                        } else {
                            self.inflight_commit.insert(sc.clone(), meta);
                        }
                    }
                    self.fail_pending(&sc, &msg, &mut out);
                }
                out.state_changed = true;
            }
            WireServerOp::Unknown => {}
        }
        Ok(out)
    }

    fn fail_gated_scopes_for_owner(
        &mut self,
        owner_id: &str,
        out: &mut MobileStepOutcome,
    ) {
        let mut blocked_scopes: HashSet<String> = self
            .pending_devices_by_scope
            .iter()
            .filter(|(_, gate)| gate.waiting_owners.contains(owner_id))
            .map(|(sc, _)| sc.clone())
            .collect();
        for (sc, gate) in &self.pending_events_by_scope {
            if gate.waiting_owners.contains(owner_id) {
                blocked_scopes.insert(sc.clone());
            }
        }
        for sc in blocked_scopes {
            self.pending_devices_by_scope.remove(&sc);
            self.pending_events_by_scope.remove(&sc);
            self.fail_pending(
                &sc,
                "Send blocked: Key Transparency verification failed",
                out,
            );
        }
    }

    pub fn decrypt_envelope(&mut self, req: MobileDecryptReq) -> MobileDecryptResp {
        let scope = self.scope_for(req.is_dm, &req.target);
        let cache_key = (
            scope.clone(),
            req.sender_id.clone(),
            req.msg_id,
            req.envelope.iv_b64.clone(),
            req.envelope.ct_b64.clone(),
        );
        if let Some(cached) = self.decrypt_cache.get(&cache_key) {
            return MobileDecryptResp {
                ok: true,
                text: Some(cached.text.clone()),
                attachments: cached.attachments.clone(),
                unreadable_reason: None,
                sync_op: None,
            };
        }
        // Anti-replay: reject a previously observed ciphertext envelope replayed under a different msg_id.
        let env_fp = (
            scope.clone(),
            req.envelope.epoch,
            req.envelope.sender_device.clone(),
            req.envelope.iv_b64.clone(),
        );
        if let Some(&first_id) = self.seen_envelope_msg_ids.get(&env_fp) {
            if first_id != req.msg_id {
                return MobileDecryptResp {
                    ok: false,
                    text: None,
                    attachments: Vec::new(),
                    unreadable_reason: Some("replay_rejected"),
                    sync_op: None,
                };
            }
        }
        let dec_res = if req.is_live {
            self.client
                .decrypt_message_live(&scope, &req.sender_id, &req.envelope)
        } else {
            self.client
                .decrypt_message(&scope, &req.sender_id, &req.envelope)
        };
        if let Ok(plain) = dec_res {
            if let Ok(parsed) = serde_json::from_str::<MobileDecryptedPayload>(&plain) {
                // Anti-edit-swap:
                // - Any edit event (`is_edit`) MUST carry `edit_msg_id == Some(msg_id)` (rejects swapping
                //   a regular message or an edit of another message as an edit of `msg_id`).
                // - A brand-new live message (`is_live && !is_edit`) MUST NOT carry `edit_msg_id`.
                // - A historical message (`!is_live && !is_edit`) may carry `edit_msg_id == Some(msg_id)`
                //   if it was previously edited, or `None`, but NEVER another message's ID.
                let edit_binding_ok = if req.is_live && req.is_edit {
                    parsed.edit_msg_id == Some(req.msg_id)
                } else if req.is_live {
                    parsed.edit_msg_id.is_none()
                } else {
                    parsed.edit_msg_id.is_none_or(|id| id == req.msg_id)
                };
                if !edit_binding_ok {
                    return MobileDecryptResp {
                        ok: false,
                        text: None,
                        attachments: Vec::new(),
                        unreadable_reason: Some("edit_mismatch_rejected"),
                        sync_op: None,
                    };
                }
                if self.seen_envelope_msg_ids.len() >= MAX_DECRYPT_CACHE * 2 {
                    self.seen_envelope_msg_ids.clear();
                }
                self.seen_envelope_msg_ids.insert(env_fp, req.msg_id);
                if !parsed.attachments.is_empty() {
                    self.preserved_attachments
                        .insert(format!("{scope}:{}", req.msg_id), parsed.attachments.clone());
                }
                if self.decrypt_cache.len() >= MAX_DECRYPT_CACHE {
                    self.decrypt_cache.clear();
                }
                self.decrypt_cache.insert(cache_key, parsed.clone());
                return MobileDecryptResp {
                    ok: true,
                    text: Some(parsed.text),
                    attachments: parsed.attachments,
                    unreadable_reason: None,
                    sync_op: None,
                };
            }
        }

        let cur_epoch = self.client.snapshot(&scope).ok().map(|s| s.epoch);
        let is_past_epoch = cur_epoch.is_some_and(|e| req.envelope.epoch <= e);
        let sync_op = if !is_past_epoch
            && !Self::is_inflight(&mut self.syncing_scopes, &scope)
            && self
                .last_sync_at
                .get(&scope)
                .is_none_or(|t| t.elapsed() >= RETRY_UNJOINED_SYNC_COOLDOWN)
        {
            self.syncing_scopes.insert(scope.clone(), Instant::now());
            self.last_sync_at.insert(scope.clone(), Instant::now());
            Some(json!({
                "op": "sync",
                "scope": scope,
                "target": req.target,
                "afterEpoch": cur_epoch.map(|e| e as i64).unwrap_or(-1),
                "deviceId": self.client.device_id(),
            }))
        } else {
            None
        };

        let reason = if is_past_epoch {
            if self.with_vault && self.vault_state == MobileVaultState::Locked {
                "pre_join_vault_locked"
            } else {
                "pre_join_no_key"
            }
        } else if cur_epoch.is_none() && self.synced_scopes.contains(&scope) {
            if self.with_vault && self.vault_state == MobileVaultState::Locked {
                "pre_join_vault_locked"
            } else {
                "waiting_for_peer_invite"
            }
        } else {
            "syncing"
        };

        MobileDecryptResp {
            ok: false,
            text: None,
            attachments: Vec::new(),
            unreadable_reason: Some(reason),
            sync_op,
        }
    }

    pub fn status(&self, is_dm: bool, target: &str) -> MobileStatusResp {
        let session = if target.is_empty() {
            None
        } else {
            let scope = self.scope_for(is_dm, target);
            self.client.snapshot(&scope).ok().map(|s| MobileSessionInfo {
                scope,
                epoch: s.epoch,
                suite: DM_MLS_SUITE_ID.to_string(),
                safety_code: s.safety_code,
                device_count: s.devices.len(),
            })
        };
        let kt = if is_dm && !target.is_empty() && !target.starts_with("g:") {
            self.kt_verified.get(target).cloned()
        } else {
            None
        };
        MobileStatusResp {
            vault_state: self.vault_state,
            recovery_key: self.recovery_key.clone(),
            device_id: self.client.device_id().to_string(),
            session,
            kt,
        }
    }

    pub fn unlock_with_recovery_key(&mut self, recovery_key: &str) -> Result<Vec<Value>, String> {
        let remote = self
            .remote_vault
            .as_ref()
            .ok_or_else(|| "no remote vault loaded".to_string())?;
        let wrapped = remote
            .wrapped_by_recovery
            .as_ref()
            .ok_or_else(|| "remote vault has no recovery slot".to_string())?;
        let rec_bytes = parse_recovery_key(recovery_key).map_err(|e| e.to_string())?;
        let amk = unwrap_amk(
            &self.origin,
            &self.owner_id,
            VaultKeyMode::Recovery,
            &rec_bytes[..],
            wrapped,
        )
        .map_err(|e| e.to_string())?;
        if let Some(ref kb) = remote.keyring {
            let plain = open_vault_blob(&self.origin, &self.owner_id, "keyring-v1", &amk, kb)
                .map_err(|e| e.to_string())?;
            let s = std::str::from_utf8(&plain).map_err(|e| e.to_string())?;
            let _ = self.client.merge_keyring_json(s);
        }
        self.amk = Some(*amk);
        self.recovery_key = Some(recovery_key.trim().to_string());
        self.vault_state = MobileVaultState::Ready;
        self.decrypt_cache.clear();
        let _ = self.persist_local();
        let mut ops = Vec::new();
        if self.keyring_dirty {
            if let Some(put_op) = self.build_keyring_vault_put() {
                ops.push(put_op);
            }
        }
        Ok(ops)
    }

    pub fn reset_vault(&mut self) -> Result<(String, Vec<Value>), String> {
        let amk = generate_amk().map_err(|e| e.to_string())?;
        let rec = generate_recovery_key().map_err(|e| e.to_string())?;
        let rec_bytes = parse_recovery_key(&rec).map_err(|e| e.to_string())?;
        let wrapped = wrap_amk(
            &self.origin,
            &self.owner_id,
            VaultKeyMode::Recovery,
            &rec_bytes[..],
            &amk,
        )
        .map_err(|e| e.to_string())?;
        let keyring_blob = self
            .client
            .export_keyring_json()
            .ok()
            .and_then(|kj| {
                seal_vault_blob(&self.origin, &self.owner_id, "keyring-v1", &amk, kj.as_bytes())
                    .ok()
            });
        let expected_version = self
            .remote_vault
            .as_ref()
            .map(|v| v.version)
            .unwrap_or(self.vault_version);
        self.amk = Some(*amk);
        self.recovery_key = Some(rec.clone());
        self.vault_state = MobileVaultState::Ready;
        self.keyring_dirty = false;
        let _ = self.persist_local();
        let op = json!({
            "op": "vault_put",
            "expectedVersion": expected_version,
            "prfCredId": null,
            "wrappedByPrf": null,
            "wrappedByRecovery": wrapped,
            "keyring": keyring_blob,
        });
        Ok((rec, vec![op]))
    }

    pub fn wipe_on_logout(&mut self) {
        let _ = fs::remove_file(&self.state_path);
        let _ = fs::remove_file(self.state_path.with_extension("key"));
        self.amk = None;
        self.recovery_key = None;
        self.remote_vault = None;
        self.decrypt_cache.clear();
        self.seen_envelope_msg_ids.clear();
        self.preserved_attachments.clear();
        self.pending_sends.clear();
        self.pending_devices_by_scope.clear();
        self.pending_events_by_scope.clear();
        self.kt_checkpoint = None;
        self.kt_verified.clear();
        self.kt_verified_keys.clear();
        self.known_self_devices.clear();
        self.known_self_keys.clear();
        self.self_checked = false;
        self.self_published = false;
        self.self_asked_again = false;
    }

    pub fn encrypt_attachment_b64(plaintext_b64: &str) -> Result<Value, String> {
        let bytes = B64
            .decode(plaintext_b64.trim())
            .map_err(|e| format!("base64 decode: {e}"))?;
        let enc = encrypt_attachment(&bytes).map_err(|e| e.to_string())?;
        Ok(json!({
            "ciphertext_b64": B64.encode(enc.ciphertext),
            "key_b64": enc.meta.key_b64,
            "iv_b64": enc.meta.iv_b64,
            "sha256_hex": enc.meta.sha256_hex,
            "plaintext_size": enc.meta.plaintext_size,
        }))
    }

    pub fn decrypt_attachment_b64(
        ciphertext_b64: &str,
        key_b64: &str,
        iv_b64: &str,
        sha256_hex: &str,
    ) -> Result<String, String> {
        let bytes = B64
            .decode(ciphertext_b64.trim())
            .map_err(|e| format!("base64 decode: {e}"))?;
        let plain = decrypt_attachment(&bytes, key_b64, iv_b64, sha256_hex)
            .map_err(|e| e.to_string())?;
        Ok(B64.encode(plain))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kt::{encode_hex32, kt_leaf_preimage, kt_sth_transcript, merkle_leaf_hash};
    use openmls_basic_credential::SignatureKeyPair;
    use openmls_traits::signatures::Signer as _;
    use openmls_traits::types::SignatureScheme;

    fn make_single_leaf_kt_proof(
        origin: &str,
        owner_id: &str,
        device_id: &str,
        identity_pub: &str,
    ) -> Value {
        let kt_signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
        let kt_pub_b64 = B64.encode(kt_signer.to_public_vec());
        let ts = 1_798_000_000_000u64;
        let pre = kt_leaf_preimage(origin, 0, ts, "publish", owner_id, device_id, identity_pub);
        let leaf_hash = merkle_leaf_hash(&pre);
        let root_hex = encode_hex32(&leaf_hash);
        let transcript = kt_sth_transcript(origin, 1, ts, &root_hex);
        let sig = kt_signer.sign(&transcript).unwrap();
        json!({
            "op": "kt_proof",
            "ownerId": owner_id,
            "sth": {
                "v": 1,
                "origin": origin,
                "treeSize": 1,
                "rootHashHex": root_hex,
                "timestamp": ts,
                "ktPubB64": kt_pub_b64,
                "sigB64": B64.encode(sig),
            },
            "consistencyProof": [],
            "leaves": [{
                "leafIndex": 0,
                "ts": ts,
                "ownerId": owner_id,
                "deviceId": device_id,
                "event": "publish",
                "identityPub": identity_pub,
                "leafHashHex": root_hex,
                "inclusionProof": [],
            }]
        })
    }

    #[test]
    fn mobile_engine_two_device_dm_vault_recovery_and_attachment_roundtrip() {
        let tmp = std::env::temp_dir().join(format!(
            "rooftop-mobile-engine-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let origin = "https://hub.rooftop.gg";
        let storage_key = B64.encode(*generate_amk().unwrap());
        let mut alice = MobileE2eeEngine::open_with_storage_key(
            origin,
            "acc-a",
            tmp.join("a").to_str().unwrap(),
            "ios",
            true,
            Some(&storage_key),
        )
        .unwrap();
        let mut bob = MobileE2eeEngine::open(
            origin,
            "acc-b",
            tmp.join("b").to_str().unwrap(),
            "android",
            true,
        )
        .unwrap();

        let alice_ops = alice.on_connected();
        let bob_ops = bob.on_connected();
        assert_eq!(alice_ops.len(), 2);
        assert_eq!(bob_ops.len(), 2);
        let bob_kp = bob_ops[0]["keyPackages"][0].as_str().unwrap().to_string();

        // Vault init (no remote vault yet -> creates AMK + 55-char recovery key + vault_put).
        let alice_v0 = alice
            .handle_server_op(&json!({ "op": "vault", "vault": null }).to_string())
            .unwrap();
        assert_eq!(alice.status(true, "").vault_state, MobileVaultState::Ready);
        let rec_key = alice.status(true, "").recovery_key.unwrap();
        assert!(rec_key.len() >= 55);
        let wrapped_rec = alice_v0.outbound_ops[0]["wrappedByRecovery"].clone();

        // #6: On-disk v2 state file must NEVER contain plaintext recovery_key or amk_b64!
        let disk_raw = fs::read_to_string(&alice.state_path).unwrap();
        assert!(!disk_raw.contains(&rec_key));
        assert!(!disk_raw.contains("amk_b64"));

        // Alice queues encrypted DM -> emits FetchDevices.
        let send_out = alice.enqueue_send(MobileEnqueueSendReq {
            is_dm: true,
            target: "acc-b".into(),
            text: "salut mobile xwing".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            nonce: Some("n-1".into()),
            edit_msg_id: None,
        });
        let scope = send_out.outbound_ops[0]["scope"].as_str().unwrap().to_string();
        assert_eq!(send_out.outbound_ops[0]["op"], "fetch_devices");

        // Server returns Bob's bundle -> Alice MUST gate on KT proof BEFORE staging commit!
        let dev_out = alice
            .handle_server_op(
                &json!({
                    "op": "devices",
                    "scope": scope,
                    "target": "acc-b",
                    "groupEpoch": null,
                    "devices": [
                        {
                            "ownerId": "acc-a",
                            "deviceId": alice.client.device_id(),
                            "identityPub": alice.client.identity_pub_b64(),
                            "remainingKps": 12
                        },
                        {
                            "ownerId": "acc-b",
                            "deviceId": bob.client.device_id(),
                            "identityPub": bob.client.identity_pub_b64(),
                            "keyPackage": bob_kp,
                            "remainingKps": 11
                        }
                    ],
                    "events": []
                })
                .to_string(),
            )
            .unwrap();
        assert_eq!(dev_out.outbound_ops.len(), 1);
        assert_eq!(dev_out.outbound_ops[0]["op"], "kt_proof");
        assert!(dev_out.ready_sends.is_empty());

        // Server supplies valid Ed25519 KT proof for Bob -> Alice now stages epoch-1 commit & Welcome!
        let kt_proof = make_single_leaf_kt_proof(
            origin,
            "acc-b",
            bob.client.device_id(),
            &bob.client.identity_pub_b64(),
        );
        let kt_out = alice.handle_server_op(&kt_proof.to_string()).unwrap();
        assert_eq!(kt_out.outbound_ops[0]["op"], "commit");
        let welcome_b64 = kt_out.outbound_ops[0]["welcome"].as_str().unwrap().to_string();

        // Server acks epoch 1 -> Alice emits encrypted message & sealed keyring vault_put.
        let ack_out = alice
            .handle_server_op(
                &json!({ "op": "commit_ack", "scope": scope, "target": "acc-b", "epoch": 1 })
                    .to_string(),
            )
            .unwrap();
        assert_eq!(ack_out.ready_sends.len(), 1);
        let env = ack_out.ready_sends[0].envelope.clone();
        let sealed_keyring = ack_out.outbound_ops[0]["keyring"].clone();

        // Bob receives Welcome BEFORE KT proof -> C1: Bob MUST NOT join yet, MUST request Alice's KT proof!
        let w_out = bob
            .handle_server_op(
                &json!({
                    "op": "welcome",
                    "scope": scope,
                    "target": "acc-a",
                    "epoch": 1,
                    "senderOwner": "acc-a",
                    "senderDevice": alice.client.device_id(),
                    "welcome": welcome_b64,
                    "targetCredential": bob.client.own_credential()
                })
                .to_string(),
            )
            .unwrap();
        assert!(!w_out.state_changed, "must NOT join Welcome before KT proof");
        assert!(bob.status(true, "acc-a").session.is_none());
        assert_eq!(w_out.outbound_ops.len(), 1);
        assert_eq!(w_out.outbound_ops[0]["op"], "kt_proof");
        assert_eq!(w_out.outbound_ops[0]["ownerId"], "acc-a");

        // Server supplies Alice's valid KT proof -> Bob replays Welcome, joins epoch 1 with matching Safety Code!
        let alice_kt = make_single_leaf_kt_proof(
            origin,
            "acc-a",
            alice.client.device_id(),
            &alice.client.identity_pub_b64(),
        );
        let bob_kt_out = bob.handle_server_op(&alice_kt.to_string()).unwrap();
        assert!(bob_kt_out.state_changed);
        assert_eq!(
            alice.status(true, "acc-b").session.unwrap().safety_code,
            bob.status(true, "acc-a").session.unwrap().safety_code
        );

        let dec = bob.decrypt_envelope(MobileDecryptReq {
            is_dm: true,
            target: "acc-a".into(),
            sender_id: "acc-a".into(),
            envelope: env.clone(),
            msg_id: 42,
            is_live: true,
            is_edit: false,
        });
        assert!(dec.ok);
        assert_eq!(dec.text.as_deref(), Some("salut mobile xwing"));

        // #11: Replaying the exact same envelope under a different msg_id is rejected!
        let replay = bob.decrypt_envelope(MobileDecryptReq {
            is_dm: true,
            target: "acc-a".into(),
            sender_id: "acc-a".into(),
            envelope: env.clone(),
            msg_id: 99,
            is_live: true,
            is_edit: false,
        });
        assert!(!replay.ok);
        assert_eq!(replay.unreadable_reason, Some("replay_rejected"));

        // #8: target_from_scope handles both 1:1 DM sort orders, groups, and channels + account-wide revocation!
        assert_eq!(target_from_scope(&scope, "acc-a").as_deref(), Some("acc-b"));
        assert_eq!(target_from_scope(&scope, "acc-b").as_deref(), Some("acc-a"));
        let grp_scope = dm_mls_scope(origin, "g:team-1");
        assert_eq!(target_from_scope(&grp_scope, "acc-a").as_deref(), Some("g:team-1"));
        let rev_out = bob
            .handle_server_op(
                &json!({ "op": "device_revoked", "ownerId": "acc-a", "deviceId": alice.client.device_id() })
                    .to_string(),
            )
            .unwrap();
        assert_eq!(rev_out.outbound_ops.len(), 1);
        assert_eq!(rev_out.outbound_ops[0]["op"], "fetch_devices");
        assert_eq!(rev_out.outbound_ops[0]["target"], "acc-a");

        // #7: Remote vault with a DIFFERENT AMK locks mobile cleanly instead of overwriting remote vault!
        let other_amk = generate_amk().unwrap();
        let other_keyring = seal_vault_blob(origin, "acc-a", "keyring-v1", &other_amk, b"{}").unwrap();
        alice.keyring_dirty = true;
        let mismatch_out = alice
            .handle_server_op(
                &json!({
                    "op": "vault",
                    "vault": { "version": 5, "keyring": other_keyring, "updatedAt": 2 }
                })
                .to_string(),
            )
            .unwrap();
        assert_eq!(alice.status(true, "").vault_state, MobileVaultState::Locked);
        assert!(mismatch_out.outbound_ops.is_empty(), "must NEVER overwrite remote vault on AMK mismatch");

        // Fresh 2nd iPhone for Alice: sees locked vault -> unlocks with Recovery Key -> decrypts!
        let mut alice2 = MobileE2eeEngine::open(
            origin,
            "acc-a",
            tmp.join("a2").to_str().unwrap(),
            "ios",
            true,
        )
        .unwrap();
        alice2
            .handle_server_op(
                &json!({
                    "op": "vault",
                    "vault": {
                        "version": 2,
                        "wrappedByRecovery": wrapped_rec,
                        "keyring": sealed_keyring,
                        "updatedAt": 1
                    }
                })
                .to_string(),
            )
            .unwrap();
        assert_eq!(alice2.status(true, "").vault_state, MobileVaultState::Locked);
        alice2.unlock_with_recovery_key(&rec_key).unwrap();
        assert_eq!(alice2.status(true, "").vault_state, MobileVaultState::Ready);
        let dec2 = alice2.decrypt_envelope(MobileDecryptReq {
            is_dm: true,
            target: "acc-b".into(),
            sender_id: "acc-a".into(),
            envelope: env,
            msg_id: 42,
            is_live: false,
            is_edit: false,
        });
        assert!(dec2.ok);
        assert_eq!(dec2.text.as_deref(), Some("salut mobile xwing"));

        // Client-side encrypted attachment roundtrip via Base64 helper.
        let raw_b64 = B64.encode(b"secret mobile bytes 2027");
        let enc = MobileE2eeEngine::encrypt_attachment_b64(&raw_b64).unwrap();
        let plain_b64 = MobileE2eeEngine::decrypt_attachment_b64(
            enc["ciphertext_b64"].as_str().unwrap(),
            enc["key_b64"].as_str().unwrap(),
            enc["iv_b64"].as_str().unwrap(),
            enc["sha256_hex"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(plain_b64, raw_b64);

        alice.wipe_on_logout();
        bob.wipe_on_logout();
        alice2.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    /// The names the iPhone and Android read (`E2eeSignedToggle`, `E2eeSignedToggleDto`): under others, both drop the
    /// signature without a word and the change leaves unsigned.
    #[test]
    fn mobile_engine_names_a_signed_toggle_as_the_phones_read_it() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let tmp = std::env::temp_dir().join(format!("rooftop-mobile-toggle-test-{nanos}"));
        let alice = MobileE2eeEngine::open("https://hub.rooftop.gg", "acc-a", tmp.to_str().unwrap(), "ios", false).unwrap();
        let signed = alice.sign_dm_toggle("acc-b", true, 1_798_000_000_000).unwrap();
        assert_eq!(signed["device_id"], alice.client.device_id());
        assert!(signed["sig_b64"].as_str().is_some_and(|sig| !sig.is_empty()));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn a_blocked_send_names_no_device_nor_account() {
        let tmp = std::env::temp_dir().join(format!("rooftop-mobile-blocked-{}", std::process::id()));
        let mut alice = MobileE2eeEngine::open(TestKtLog::ORIGIN, "acc-a", tmp.to_str().unwrap(), "ios", false).unwrap();
        let send = |text: &str| MobileEnqueueSendReq {
            is_dm: true,
            target: "acc-b".into(),
            text: text.into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            nonce: None,
            edit_msg_id: None,
        };
        let scope = alice.enqueue_send(send("one")).outbound_ops[0]["scope"].clone();
        let bundle = json!({ "ownerId": "acc-b", "deviceId": "desktop-bob", "identityPub": "PUB_BOB" });
        let devices = json!({ "op": "devices", "scope": scope, "target": "acc-b", "groupEpoch": null, "devices": [bundle] });
        let asked = alice.handle_server_op(&devices.to_string()).unwrap();
        let mut log = TestKtLog::new();
        log.publish("acc-b", "desktop-bob", "PUB_OTHER");
        let mut blocked = alice.handle_server_op(&log.answer(&asked.outbound_ops).to_string()).unwrap().blocked_errors;
        alice.enqueue_send(send("two"));
        blocked.extend(alice.handle_server_op(&devices.to_string()).unwrap().blocked_errors);
        assert_eq!(blocked.len(), 2);
        for error in blocked {
            assert_eq!(error.code, "kt_check_failed");
            assert!(!error.message.contains("acc-") && !error.message.contains("desktop-"), "{}", error.message);
        }
        alice.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    /// A Key Transparency log as the server keeps it: every entry of every account, in one signed tree.
    struct TestKtLog {
        signer: SignatureKeyPair,
        leaves: Vec<crate::kt::KtLogLeaf>,
    }

    impl TestKtLog {
        const ORIGIN: &'static str = "https://hub.rooftop.gg";

        fn new() -> Self {
            Self { signer: SignatureKeyPair::new(SignatureScheme::ED25519).unwrap(), leaves: vec![] }
        }

        fn publish(&mut self, owner_id: &str, device_id: &str, identity_pub: &str) {
            let index = self.leaves.len() as u64;
            let pre = kt_leaf_preimage(Self::ORIGIN, index, index, "publish", owner_id, device_id, identity_pub);
            self.leaves.push(crate::kt::KtLogLeaf {
                leaf_index: index,
                ts: index,
                owner_id: owner_id.into(),
                device_id: device_id.into(),
                event: "publish".into(),
                identity_pub: identity_pub.into(),
                leaf_hash_hex: encode_hex32(&merkle_leaf_hash(&pre)),
                inclusion_proof: vec![],
            });
        }

        fn revoke(&mut self, owner_id: &str, device_id: &str) {
            let index = self.leaves.len() as u64;
            let pre = kt_leaf_preimage(Self::ORIGIN, index, index, "revoke", owner_id, device_id, "");
            self.leaves.push(crate::kt::KtLogLeaf {
                leaf_index: index,
                ts: index,
                owner_id: owner_id.into(),
                device_id: device_id.into(),
                event: "revoke".into(),
                identity_pub: String::new(),
                leaf_hash_hex: encode_hex32(&merkle_leaf_hash(&pre)),
                inclusion_proof: vec![],
            });
        }

        /// Answers the `kt_proof` the engine asked for among `ops`.
        fn answer(&self, ops: &[Value]) -> Value {
            let op = ops.iter().find(|op| op["op"] == "kt_proof").expect("the engine asks for a proof");
            let owner_id = op["ownerId"].as_str().unwrap();
            let from = op["fromTreeSize"].as_u64();
            let hashes: Vec<[u8; 32]> =
                self.leaves.iter().map(|l| crate::kt::decode_hex32(&l.leaf_hash_hex).unwrap()).collect();
            let size = hashes.len() as u64;
            let root_hex = encode_hex32(&crate::kt::tests::mth(&hashes));
            let sig = self.signer.sign(&kt_sth_transcript(Self::ORIGIN, size, 1, &root_hex)).unwrap();
            let consistency: Vec<String> = from.filter(|f| *f < size).map_or(vec![], |f| {
                crate::kt::tests::build_consistency(f as usize, &hashes, true).iter().map(encode_hex32).collect()
            });
            let leaves: Vec<_> = self
                .leaves
                .iter()
                .filter(|l| l.owner_id == owner_id)
                .cloned()
                .map(|mut l| {
                    l.inclusion_proof = crate::kt::tests::build_inclusion(l.leaf_index as usize, &hashes)
                        .iter()
                        .map(encode_hex32)
                        .collect();
                    l
                })
                .collect();
            json!({
                "op": "kt_proof",
                "ownerId": owner_id,
                "sth": {
                    "v": 1,
                    "origin": Self::ORIGIN,
                    "treeSize": size,
                    "rootHashHex": root_hex,
                    "timestamp": 1,
                    "ktPubB64": B64.encode(self.signer.to_public_vec()),
                    "sigB64": B64.encode(sig),
                },
                "fromTreeSize": from,
                "consistencyProof": consistency,
                "leaves": leaves,
            })
        }
    }

    struct TestPhone {
        dir: PathBuf,
        storage_key: String,
    }

    impl TestPhone {
        fn new(name: &str) -> Self {
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            Self {
                dir: std::env::temp_dir().join(format!("rooftop-mobile-{name}-{nanos}")),
                storage_key: B64.encode(*generate_amk().unwrap()),
            }
        }

        fn open(&self) -> MobileE2eeEngine {
            let dir = self.dir.to_str().unwrap();
            MobileE2eeEngine::open_with_storage_key(TestKtLog::ORIGIN, "acc-a", dir, "ios", false, Some(&self.storage_key))
                .unwrap()
        }

        /// Puts the state on disk back to what the version before `self_checked` wrote.
        fn forget_what_older_versions_did_not_write(&self, engine: &MobileE2eeEngine) {
            let file = fs::read(&engine.state_path).unwrap();
            let mut envelope: PersistedMobileEnvelopeV2 = serde_json::from_slice(&file).unwrap();
            let key = engine.local_seal_key;
            let plain = open_vault_blob(&engine.origin, "acc-a", "mobile-state-v2", &key, &envelope.sealed).unwrap();
            let mut state: Value = serde_json::from_slice(&plain).unwrap();
            state.as_object_mut().unwrap().remove("self_checked").unwrap();
            state.as_object_mut().unwrap().remove("known_self_keys").unwrap();
            let plain = serde_json::to_vec(&state).unwrap();
            envelope.sealed = seal_vault_blob(&engine.origin, "acc-a", "mobile-state-v2", &key, &plain).unwrap();
            fs::write(&engine.state_path, serde_json::to_vec(&envelope).unwrap()).unwrap();
        }
    }

    impl Drop for TestPhone {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    /// The phone comes online: it publishes itself, then checks its own account.
    fn check_own_account(engine: &mut MobileE2eeEngine, log: &mut TestKtLog) -> MobileStepOutcome {
        engine.on_connected();
        let (device, key) = (engine.client.device_id().to_string(), engine.client.identity_pub_b64());
        if !log.leaves.iter().any(|l| l.device_id == device) {
            log.publish("acc-a", &device, &key);
        }
        let published = json!({ "op": "device_published", "deviceId": device, "remainingKps": 50 });
        let out = engine.handle_server_op(&published.to_string()).unwrap();
        engine.handle_server_op(&log.answer(&out.outbound_ops).to_string()).unwrap()
    }

    #[test]
    fn a_new_install_takes_the_account_devices_as_its_reference() {
        let phone = TestPhone::new("kt-install");
        let mut log = TestKtLog::new();
        log.publish("acc-a", "native-old", "PUB_OLD");
        log.publish("acc-b", "native-bob", "PUB_BOB");
        let mut engine = phone.open();
        // Someone else's list checked first says nothing of ours.
        let ask = engine.queue_kt_proof_for_event("acc-b").unwrap();
        engine.handle_server_op(&log.answer(&[ask]).to_string()).unwrap();
        drop(engine);

        let mut engine = phone.open();
        let first = check_own_account(&mut engine, &mut log);
        assert_eq!(first.kt_alerts, Vec::<String>::new());
        assert!(engine.kt_verified["acc-a"].verified);

        // Coming back, with or without a restart, stays quiet.
        assert!(check_own_account(&mut engine, &mut log).kt_alerts.is_empty());
        drop(engine);
        let mut engine = phone.open();
        assert!(check_own_account(&mut engine, &mut log).kt_alerts.is_empty());

        // A device added since is said, once.
        log.publish("acc-a", "native-new", "PUB_NEW");
        let added = check_own_account(&mut engine, &mut log);
        assert_eq!(added.kt_codes, [KtAlertCode::NewDevice]);
        assert!(added.kt_alerts[0].contains("native-new") && !added.kt_alerts[0].contains("native-old"));
        assert!(check_own_account(&mut engine, &mut log).kt_alerts.is_empty());

        // So is a known device whose key is replaced.
        log.publish("acc-a", "native-old", "PUB_OTHER");
        assert_eq!(check_own_account(&mut engine, &mut log).kt_codes, [KtAlertCode::Mismatch]);
        assert!(check_own_account(&mut engine, &mut log).kt_alerts.is_empty());
    }

    #[test]
    fn a_state_from_an_older_version_keeps_its_reference() {
        // Checked before: the reference stays, and a device added since still alerts.
        let phone = TestPhone::new("kt-upgrade");
        let mut log = TestKtLog::new();
        let mut engine = phone.open();
        check_own_account(&mut engine, &mut log);
        phone.forget_what_older_versions_did_not_write(&engine);
        log.publish("acc-a", "native-new", "PUB_NEW");
        let mut engine = phone.open();
        assert_eq!(check_own_account(&mut engine, &mut log).kt_codes, [KtAlertCode::NewDevice]);
        phone.forget_what_older_versions_did_not_write(&engine);
        let mut engine = phone.open();
        assert!(check_own_account(&mut engine, &mut log).kt_alerts.is_empty());

        // Never checked: the first list is the reference.
        let phone = TestPhone::new("kt-upgrade-unchecked");
        phone.forget_what_older_versions_did_not_write(&phone.open());
        let mut engine = phone.open();
        assert!(check_own_account(&mut engine, &mut log).kt_alerts.is_empty());
        log.publish("acc-a", "native-newer", "PUB_NEWER");
        assert_eq!(check_own_account(&mut engine, &mut log).kt_codes, [KtAlertCode::NewDevice]);
    }

    /// The server chooses when it answers: it cannot make a device added meanwhile pass for an older one.
    #[test]
    fn a_first_check_kept_waiting_still_tells_what_came_after_this_device() {
        let phone = TestPhone::new("kt-late");
        let mut log = TestKtLog::new();
        log.publish("acc-a", "native-old", "PUB_OLD");
        log.publish("acc-a", "native-rekeyed", "PUB_BEFORE");
        let mut engine = phone.open();
        let (own, key) = (engine.client.device_id().to_string(), engine.client.identity_pub_b64());
        log.publish("acc-a", &own, &key);
        log.publish("acc-a", "native-ghost", "PUB_GHOST");
        // Said again for this very device, it would seem to have come last: only its first time counts.
        log.publish("acc-a", &own, &key);
        for _ in 0..3 {
            engine.on_connected();
            drop(engine);
            engine = phone.open();
        }
        let late = check_own_account(&mut engine, &mut log);
        assert_eq!(late.kt_codes, [KtAlertCode::NewDevice]);
        assert!(late.kt_alerts[0].contains("native-ghost") && !late.kt_alerts[0].contains("native-old"));
        assert!(check_own_account(&mut engine, &mut log).kt_codes.is_empty());

        // An older device whose key was replaced after us is no new device.
        let phone = TestPhone::new("kt-late-key");
        let mut engine = phone.open();
        log.publish("acc-a", engine.client.device_id(), &engine.client.identity_pub_b64());
        log.publish("acc-a", "native-rekeyed", "PUB_AFTER");
        assert_eq!(check_own_account(&mut engine, &mut log).kt_codes, [KtAlertCode::Mismatch]);
    }

    #[test]
    fn a_list_without_this_device_is_no_reference() {
        let phone = TestPhone::new("kt-absent");
        let mut log = TestKtLog::new();
        log.publish("acc-a", "native-old", "PUB_OLD");
        let mut engine = phone.open();
        // Not published yet: nothing to say, nothing to accept nor remember. It publishes, then asks again.
        let ask = engine.queue_kt_proof_for_event("acc-a").unwrap();
        let early = engine.handle_server_op(&log.answer(&[ask]).to_string()).unwrap();
        assert!(early.kt_codes.is_empty());
        let asked: Vec<_> = early.outbound_ops.iter().map(|op| op["op"].as_str().unwrap()).collect();
        assert_eq!(asked, ["publish_device", "kt_proof"]);
        assert!(!engine.kt_verified.contains_key("acc-a") && !engine.kt_verified_keys.contains_key("acc-a"));
        assert!(!engine.self_checked && !engine.known_self_devices.contains("native-old"));
        // The publication is answered first, then a list with us.
        let (own, key) = (engine.client.device_id().to_string(), engine.client.identity_pub_b64());
        log.publish("acc-a", &own, &key);
        let published = json!({ "op": "device_published", "deviceId": own, "remainingKps": 50 });
        engine.handle_server_op(&published.to_string()).unwrap();
        let answer = log.answer(&early.outbound_ops).to_string();
        assert!(engine.handle_server_op(&answer).unwrap().kt_codes.is_empty());
        assert!(engine.kt_verified["acc-a"].verified && engine.self_checked);

        // Published: a list without us, sent unasked, is refused and forgets nothing.
        let mut hidden = log.answer(&[json!({ "op": "kt_proof", "ownerId": "acc-a" })]);
        hidden["leaves"].as_array_mut().unwrap().retain(|l| l["deviceId"] != own.as_str());
        hidden["fromTreeSize"] = json!(log.leaves.len());
        assert_eq!(engine.handle_server_op(&hidden.to_string()).unwrap().kt_codes, [KtAlertCode::Mismatch]);
        hidden["leaves"] = json!([]);
        assert_eq!(engine.handle_server_op(&hidden.to_string()).unwrap().kt_codes, [KtAlertCode::Mismatch]);
        assert!(check_own_account(&mut engine, &mut log).kt_codes.is_empty());
        log.publish("acc-a", "native-ghost", "PUB_GHOST");
        assert_eq!(check_own_account(&mut engine, &mut log).kt_codes, [KtAlertCode::NewDevice]);
    }

    /// The server keeps quiet about our publication, or refuses it, and shows another device of the account.
    #[test]
    fn a_device_the_log_never_held_accepts_no_other_device_of_the_account() {
        let phone = TestPhone::new("kt-ghost");
        let mut log = TestKtLog::new();
        let ghost = MessagingMlsClient::new("acc-a", "native-ghost").unwrap();
        log.publish("acc-a", "native-ghost", &ghost.identity_pub_b64());
        let scope = "rooftop-dm-v1:test";
        // Restarting changes nothing: it neither accepts the device nor goes mute.
        for _ in 0..2 {
            let mut engine = phone.open();
            engine.on_connected();
            engine.pending_sends.insert(scope.into(), vec![PendingSend {
                scope: scope.into(),
                target: "acc-b".into(),
                text: "secret".into(),
                attachments: vec![],
                file_ids: vec![],
                reply: None,
                nonce: Some("n-1".into()),
                edit_msg_id: None,
            }]);
            let devices = json!({
                "op": "devices", "scope": scope, "target": "acc-b", "groupEpoch": null, "events": [], "hasMore": false,
                "devices": [{
                    "ownerId": "acc-a", "deviceId": "native-ghost", "identityPub": ghost.identity_pub_b64(),
                    "keyPackage": ghost.generate_key_packages(1).unwrap()[0], "remainingKps": 5,
                }],
            });
            let asks = engine.handle_server_op(&devices.to_string()).unwrap().outbound_ops;
            let again = engine.handle_server_op(&log.answer(&asks).to_string()).unwrap();
            assert!(again.kt_codes.is_empty() && again.blocked_errors.is_empty());
            let refused = json!({ "op": "e2ee_error", "code": "device_limit", "opName": "publish_device" });
            engine.handle_server_op(&refused.to_string()).unwrap();
            let told = engine.handle_server_op(&log.answer(&again.outbound_ops).to_string()).unwrap();
            assert_eq!(told.kt_codes, [KtAlertCode::ProofRefused]);
            assert_eq!(told.blocked_errors.len(), 1);
            assert!(!engine.client.has_group(scope) && !engine.kt_verified["acc-a"].verified);
            assert!(!engine.kt_verified_keys.contains_key("acc-a") && !engine.self_checked);
        }
        // Not for ever: published at last, the account is checked as usual.
        let mut engine = phone.open();
        for _ in 0..2 {
            let ask = engine.queue_kt_proof_for_event("acc-a").into_iter().collect::<Vec<_>>();
            let ask = if ask.is_empty() { vec![json!({ "op": "kt_proof", "ownerId": "acc-a" })] } else { ask };
            engine.handle_server_op(&log.answer(&ask).to_string()).unwrap();
        }
        assert!(!engine.kt_verified["acc-a"].verified);
        assert!(check_own_account(&mut engine, &mut log).kt_codes.is_empty());
        assert!(engine.kt_verified["acc-a"].verified && engine.self_checked);
    }

    /// Our first publication got lost, and a friend's proof lands between our two questions.
    #[test]
    fn a_proof_overtaken_by_a_friends_is_asked_again_and_accepted_only_from_there() {
        for rewritten in [false, true] {
            let phone = TestPhone::new("kt-overtaken");
            let mut log = TestKtLog::new();
            log.publish("acc-a", "native-old", "PUB_OLD");
            log.publish("acc-b", "native-bob", "PUB_BOB");
            let mut engine = phone.open();
            engine.on_connected();
            let ask = engine.queue_kt_proof_for_event("acc-a").unwrap();
            let friend = engine.queue_kt_proof_for_event("acc-b").unwrap();
            let again = engine.handle_server_op(&log.answer(&[ask]).to_string()).unwrap().outbound_ops;
            engine.handle_server_op(&log.answer(&[friend]).to_string()).unwrap();
            let seen = engine.kt_checkpoint.clone().unwrap();
            if rewritten {
                // The same server, another past: the question left before the friend's proof cannot show it.
                log.leaves.clear();
                log.publish("acc-a", "native-old", "PUB_OLD");
                log.publish("acc-b", "native-bob", "PUB_EVIL");
            }
            let (own, key) = (engine.client.device_id().to_string(), engine.client.identity_pub_b64());
            log.publish("acc-a", &own, &key);
            let published = json!({ "op": "device_published", "deviceId": own, "remainingKps": 50 });
            engine.handle_server_op(&published.to_string()).unwrap();

            let overtaken = engine.handle_server_op(&log.answer(&again).to_string()).unwrap();
            assert!(overtaken.kt_codes.is_empty());
            assert!(!engine.kt_verified.contains_key("acc-a") && !engine.self_checked);
            assert_eq!(engine.kt_checkpoint.as_ref(), Some(&seen));
            assert_eq!(overtaken.outbound_ops[0]["fromTreeSize"], json!(seen.tree_size));
            let last = engine.handle_server_op(&log.answer(&overtaken.outbound_ops).to_string()).unwrap();
            if rewritten {
                assert_eq!(last.kt_codes, [KtAlertCode::Mismatch]);
                assert!(!engine.kt_verified["acc-a"].verified && !engine.self_checked);
            } else {
                assert!(last.kt_codes.is_empty() && last.outbound_ops.is_empty());
                assert!(engine.kt_verified["acc-a"].verified && engine.self_checked);
                // A proof that starts from elsewhere than what was asked is no crossing: it alerts at once.
                log.publish("acc-b", "native-bob-2", "PUB_BOB_2");
                let ask = engine.queue_kt_proof_for_event("acc-b").unwrap();
                assert_eq!(ask["fromTreeSize"], json!(3));
                let elsewhere = log.answer(&[json!({ "op": "kt_proof", "ownerId": "acc-b", "fromTreeSize": 2 })]);
                let told = engine.handle_server_op(&elsewhere.to_string()).unwrap();
                assert_eq!(told.kt_codes, [KtAlertCode::Mismatch]);
                assert!(told.outbound_ops.is_empty());
            }
        }
    }

    /// On a slow network a question is asked twice: both answers may predate our second publication.
    #[test]
    fn an_answer_older_than_our_second_publication_is_no_refusal() {
        for hidden in [false, true] {
            let phone = TestPhone::new("kt-slow");
            let mut log = TestKtLog::new();
            log.publish("acc-a", "native-old", "PUB_OLD");
            let mut engine = phone.open();
            engine.on_connected();
            let first = engine.queue_kt_proof_for_event("acc-a").unwrap();
            engine.kt_inflight.clear(); // 15 seconds later
            let second = engine.queue_kt_proof_for_event("acc-a").unwrap();
            let late = [log.answer(&[first]), log.answer(&[second])];
            let again = engine.handle_server_op(&late[0].to_string()).unwrap();
            assert!(again.kt_codes.is_empty());
            let old = engine.handle_server_op(&late[1].to_string()).unwrap();
            assert!(old.kt_codes.is_empty() && !engine.kt_verified.contains_key("acc-a"));
            assert!(old.outbound_ops.iter().all(|op| op["op"] == "kt_proof"), "published again only once");
            if hidden {
                // The answer to what was asked after it, still without us.
                let told = engine.handle_server_op(&log.answer(&again.outbound_ops).to_string()).unwrap();
                assert_eq!(told.kt_codes, [KtAlertCode::ProofRefused]);
                continue;
            }
            let (own, key) = (engine.client.device_id().to_string(), engine.client.identity_pub_b64());
            log.publish("acc-a", &own, &key);
            let published = json!({ "op": "device_published", "deviceId": own, "remainingKps": 50 });
            engine.handle_server_op(&published.to_string()).unwrap();
            for ops in [again.outbound_ops, old.outbound_ops] {
                assert!(engine.handle_server_op(&log.answer(&ops).to_string()).unwrap().kt_codes.is_empty());
            }
            assert!(engine.kt_verified["acc-a"].verified && engine.self_checked);
        }
    }

    /// What the phone says and hears of one friend, `acc-b`, who has one device.
    struct TestFriend {
        client: MessagingMlsClient,
        scope: String,
    }

    impl TestFriend {
        fn new(log: &mut TestKtLog) -> Self {
            let client = MessagingMlsClient::new("acc-b", "native-bob").unwrap();
            log.publish("acc-b", "native-bob", &client.identity_pub_b64());
            Self { client, scope: dm_mls_scope(TestKtLog::ORIGIN, &canonical_dm_conv_key("acc-a", "acc-b")) }
        }

        fn write(&self, engine: &mut MobileE2eeEngine, nonce: &str) -> MobileStepOutcome {
            engine.enqueue_send(MobileEnqueueSendReq {
                is_dm: true,
                target: "acc-b".into(),
                text: nonce.into(),
                attachments: vec![],
                file_ids: vec![],
                reply: None,
                nonce: Some(nonce.into()),
                edit_msg_id: None,
            })
        }

        fn devices(&self, engine: &mut MobileE2eeEngine) -> MobileStepOutcome {
            let key_package = self.client.generate_key_packages(1).unwrap().remove(0);
            engine.handle_server_op(&json!({
                "op": "devices", "scope": self.scope, "target": "acc-b", "groupEpoch": null, "events": [],
                "devices": [{
                    "ownerId": "acc-b", "deviceId": "native-bob", "identityPub": self.client.identity_pub_b64(),
                    "keyPackage": key_package, "remainingKps": 5,
                }],
            }).to_string()).unwrap()
        }

        /// The server took the commit: the nonces that leave.
        fn ack(&self, engine: &mut MobileE2eeEngine) -> Vec<String> {
            let ack = json!({ "op": "commit_ack", "scope": self.scope, "target": "acc-b", "epoch": 1 });
            left(engine.handle_server_op(&ack.to_string()).unwrap())
        }
    }

    fn left(out: MobileStepOutcome) -> Vec<String> {
        assert!(out.blocked_errors.is_empty() && out.kt_codes.is_empty());
        out.ready_sends.into_iter().map(|send| send.nonce.unwrap()).collect()
    }

    fn names(ops: &[Value]) -> Vec<&str> {
        ops.iter().map(|op| op["op"].as_str().unwrap()).collect()
    }

    #[test]
    fn a_send_that_waited_for_a_proof_leaves_once_after_a_reconnection() {
        let phone = TestPhone::new("kt-cut");
        let mut log = TestKtLog::new();
        let bob = TestFriend::new(&mut log);
        let mut engine = phone.open();
        engine.on_connected();
        assert_eq!(names(&bob.write(&mut engine, "n-1").outbound_ops), ["fetch_devices"]);
        assert_eq!(names(&bob.devices(&mut engine).outbound_ops), ["kt_proof"]);

        // The connection drops before the proof. The app hands the same message over again.
        assert_eq!(names(&engine.on_connected()), ["publish_device", "fetch_devices"]);
        assert!(bob.write(&mut engine, "n-1").outbound_ops.is_empty());
        let asked = bob.devices(&mut engine).outbound_ops;
        assert_eq!(names(&asked), ["kt_proof"]);
        // The first answer may be to the question of before the drop: it is asked once more.
        let again = engine.handle_server_op(&log.answer(&asked).to_string()).unwrap().outbound_ops;
        assert_eq!(names(&again), ["kt_proof"]);
        let proven = engine.handle_server_op(&log.answer(&again).to_string()).unwrap();
        assert_eq!(names(&proven.outbound_ops), ["commit"]);
        // The devices asked before the drop are answered too: our commit is not undone.
        assert!(bob.devices(&mut engine).outbound_ops.is_empty());
        assert_eq!(bob.ack(&mut engine), ["n-1"]);
        assert_eq!(left(bob.write(&mut engine, "n-2")), ["n-2"]);
    }

    #[test]
    fn a_send_that_waited_for_its_commit_leaves_once_after_a_reconnection() {
        for landed in [true, false] {
            let phone = TestPhone::new("kt-cut-commit");
            let mut log = TestKtLog::new();
            let bob = TestFriend::new(&mut log);
            let mut engine = phone.open();
            engine.on_connected();
            bob.write(&mut engine, "n-1");
            let asked = bob.devices(&mut engine).outbound_ops;
            let commit = engine.handle_server_op(&log.answer(&asked).to_string()).unwrap().outbound_ops.remove(0);
            assert_eq!(names(&engine.on_connected()), ["publish_device", "sync"]);
            // Handed over again while the answer is on its way, nothing more is asked.
            assert!(bob.write(&mut engine, "n-1").outbound_ops.is_empty());
            // The server refuses to answer: the message is given back, and the next try asks again, once.
            let refused = json!({ "op": "e2ee_error", "code": "rate_limited", "scope": bob.scope, "opName": "sync" });
            let refused = engine.handle_server_op(&refused.to_string()).unwrap();
            assert!(refused.outbound_ops.is_empty() && refused.ready_sends.is_empty());
            assert_eq!(refused.blocked_errors[0].nonce.as_deref(), Some("n-1"));
            let again = bob.write(&mut engine, "n-1");
            assert_eq!(names(&again.outbound_ops), ["sync"]);
            assert_eq!(again.outbound_ops[0]["afterEpoch"], -1);
            assert!(again.ready_sends.is_empty() && bob.write(&mut engine, "n-1").outbound_ops.is_empty());
            let events = if landed {
                json!([{
                    "id": 1, "scope": bob.scope, "epoch": 1, "kind": "commit", "senderOwner": "acc-a",
                    "senderDevice": engine.client.device_id(), "payload": commit["commit"], "createdAt": 1,
                }])
            } else {
                json!([])
            };
            let synced = json!({
                "op": "sync_events", "scope": bob.scope, "target": "acc-b", "currentEpoch": null, "events": events,
                "hasMore": false, "epochGap": false,
            });
            let synced = engine.handle_server_op(&synced.to_string()).unwrap();
            if landed {
                assert_eq!(left(synced), ["n-1"]);
                continue;
            }
            assert!(synced.ready_sends.is_empty(), "nothing leaves in a group the server does not know");
            assert_eq!(names(&synced.outbound_ops), ["fetch_devices"]);
            assert_eq!(names(&bob.devices(&mut engine).outbound_ops), ["commit"]);
            assert_eq!(bob.ack(&mut engine), ["n-1"]);
        }
    }

    #[test]
    fn a_proof_that_never_comes_does_not_hold_the_next_send() {
        let phone = TestPhone::new("kt-never");
        let mut log = TestKtLog::new();
        let bob = TestFriend::new(&mut log);
        let mut engine = phone.open();
        engine.on_connected();
        bob.write(&mut engine, "n-1");
        bob.devices(&mut engine);
        assert!(bob.write(&mut engine, "n-2").outbound_ops.is_empty());
        let before = Instant::now() - INFLIGHT_OP_TTL;
        engine.pending_devices_by_scope.get_mut(&bob.scope).unwrap().received_at = before;
        engine.kt_inflight.insert("acc-b".into(), before);
        assert_eq!(names(&bob.write(&mut engine, "n-3").outbound_ops), ["fetch_devices"]);
        let asked = bob.devices(&mut engine).outbound_ops;
        engine.handle_server_op(&log.answer(&asked).to_string()).unwrap();
        assert_eq!(bob.ack(&mut engine), ["n-1", "n-2", "n-3"]);
    }

    /// Eight friends at once while the log grows: the server refuses what is too much, and says nothing of them by that.
    #[test]
    fn too_many_proofs_at_once_accuse_no_one_and_are_asked_again_later() {
        let phone = TestPhone::new("kt-burst");
        let mut log = TestKtLog::new();
        let friends: Vec<MessagingMlsClient> =
            (0..8).map(|i| MessagingMlsClient::new(&format!("acc-f{i}"), "native-f").unwrap()).collect();
        for (i, friend) in friends.iter().enumerate() {
            log.publish(&format!("acc-f{i}"), "native-f", &friend.identity_pub_b64());
        }
        let scope = dm_mls_scope(TestKtLog::ORIGIN, "g:team");
        let mut engine = phone.open();
        engine.on_connected();
        let write = |engine: &mut MobileE2eeEngine| {
            engine.enqueue_send(MobileEnqueueSendReq {
                is_dm: true,
                target: "g:team".into(),
                text: "salut".into(),
                attachments: vec![],
                file_ids: vec![],
                reply: None,
                nonce: Some("n-1".into()),
                edit_msg_id: None,
            })
        };
        let devices = || {
            let bundles: Vec<Value> = friends
                .iter()
                .enumerate()
                .map(|(i, friend)| json!({
                    "ownerId": format!("acc-f{i}"), "deviceId": "native-f", "identityPub": friend.identity_pub_b64(),
                    "keyPackage": friend.generate_key_packages(1).unwrap()[0], "remainingKps": 5,
                }))
                .collect();
            json!({ "op": "devices", "scope": scope, "target": "g:team", "groupEpoch": null, "events": [], "devices": bundles })
                .to_string()
        };
        assert_eq!(names(&write(&mut engine).outbound_ops), ["fetch_devices"]);
        let mut asked: std::collections::VecDeque<Value> =
            engine.handle_server_op(&devices()).unwrap().outbound_ops.into();
        assert_eq!(asked.len(), 8);
        let (mut answered, mut given_back) = (0, 0);
        while let Some(ask) = asked.pop_front() {
            let answer = if answered < 10 { log.answer(&[ask]) } else {
                json!({ "op": "e2ee_error", "code": "rate_limited", "opName": "kt_proof" })
            };
            answered += 1;
            if answered == 1 {
                log.publish("acc-z", "native-z", "PUB_Z");
            }
            let out = engine.handle_server_op(&answer.to_string()).unwrap();
            assert!(out.kt_codes.is_empty() && out.ready_sends.is_empty());
            given_back += out.blocked_errors.len();
            asked.extend(out.outbound_ops);
        }
        assert_eq!(answered, 15, "a refusal is not asked again at once");
        assert_eq!(given_back, 1);
        assert!(engine.kt_verified.values().all(|status| status.verified));
        let missing = 8 - engine.kt_verified.len();
        assert!(missing > 0, "nothing refused is accepted");

        // Later, one at a time.
        let later = Instant::now() + Duration::from_secs(11);
        let mut out = MobileStepOutcome::default();
        engine.ask_refused_again(Instant::now(), &mut out);
        assert!(out.outbound_ops.is_empty());
        engine.ask_refused_again(later, &mut out);
        engine.ask_refused_again(later, &mut out);
        assert_eq!(names(&out.outbound_ops), ["kt_proof"]);
        engine.handle_server_op(&log.answer(&out.outbound_ops).to_string()).unwrap();
        // Sent again, only what is still missing is asked for.
        write(&mut engine);
        let asked = engine.handle_server_op(&devices()).unwrap().outbound_ops;
        assert_eq!(asked.len(), missing - 1);
        let mut commits = vec![];
        for ask in asked {
            commits.extend(engine.handle_server_op(&log.answer(&[ask]).to_string()).unwrap().outbound_ops);
        }
        assert_eq!(names(&commits), ["commit"]);
        let ack = json!({ "op": "commit_ack", "scope": scope, "target": "g:team", "epoch": 1 });
        assert_eq!(left(engine.handle_server_op(&ack.to_string()).unwrap()), ["n-1"]);
    }

    /// A friend's device is gone while our commit for another one is on its way: the commit does not take it out, so what
    /// waits stays until the next one does.
    #[test]
    fn a_device_gone_during_a_commit_reads_nothing_after_the_ack() {
        // Told by the log or by the server, with the answer to our commit, or its trace after a reconnection.
        for (told_by_the_log, reconnected) in [(true, false), (false, false), (true, true), (false, true)] {
            let phone = TestPhone::new("kt-gone-in-flight");
            let mut log = TestKtLog::new();
            let bob = TestFriend::new(&mut log);
            let mut engine = phone.open();
            bob.write(&mut engine, "n-1");
            let asked = bob.devices(&mut engine).outbound_ops;
            engine.handle_server_op(&log.answer(&asked).to_string()).unwrap();
            assert_eq!(bob.ack(&mut engine), ["n-1"]);
            let old = encode_device_credential("acc-b", "native-bob");

            // Bob adds a tablet: our commit for it is in flight, and a message waits behind it.
            let tablet = MessagingMlsClient::new("acc-b", "native-tab").unwrap();
            log.publish("acc-b", "native-tab", &tablet.identity_pub_b64());
            let asked = engine.queue_kt_proof_for_event("acc-b").unwrap();
            engine.handle_server_op(&log.answer(&[asked]).to_string()).unwrap();
            let bundle = |client: &MessagingMlsClient, device_id: &str, key_package: Option<String>| {
                json!({
                    "ownerId": "acc-b", "deviceId": device_id, "identityPub": client.identity_pub_b64(),
                    "keyPackage": key_package, "remainingKps": 0,
                })
            };
            let listed = |epoch: u64, devices: Vec<Value>| {
                json!({
                    "op": "devices", "scope": bob.scope, "target": "acc-b", "groupEpoch": epoch, "events": [],
                    "devices": devices,
                })
                .to_string()
            };
            let ack = |epoch: u64| json!({ "op": "commit_ack", "scope": bob.scope, "target": "acc-b", "epoch": epoch });
            let key_package = tablet.generate_key_packages(1).unwrap().remove(0);
            let both = vec![
                bundle(&bob.client, "native-bob", None),
                bundle(&tablet, "native-tab", Some(key_package)),
            ];
            let adds = engine.handle_server_op(&listed(1, both)).unwrap();
            assert_eq!(names(&adds.outbound_ops), ["commit"]);
            assert!(bob.write(&mut engine, "n-2").ready_sends.is_empty());

            // The first phone is revoked before the answer.
            log.revoke("acc-b", "native-bob");
            if told_by_the_log {
                let asked = engine.queue_kt_proof_for_event("acc-b").unwrap();
                let told = engine.handle_server_op(&log.answer(&[asked]).to_string()).unwrap();
                assert!(told.kt_codes.is_empty() && told.ready_sends.is_empty());
                assert!(told.outbound_ops.is_empty(), "the answer to our commit asks");
            } else {
                let revoked = json!({ "op": "device_revoked", "ownerId": "acc-b", "deviceId": "native-bob" });
                let told = engine.handle_server_op(&revoked.to_string()).unwrap();
                assert!(told.ready_sends.is_empty());
                engine.inflight_fetch.clear();
            }

            let landed = if reconnected {
                engine.on_connected();
                json!({
                    "op": "sync_events", "scope": bob.scope, "target": "acc-b", "currentEpoch": 2, "hasMore": false,
                    "events": [{
                        "id": 1, "scope": bob.scope, "epoch": 2, "kind": "commit", "senderOwner": "acc-a",
                        "senderDevice": engine.client.device_id(), "payload": adds.outbound_ops[0]["commit"], "createdAt": 1,
                    }],
                })
            } else {
                ack(2)
            };
            let acked = engine.handle_server_op(&landed.to_string()).unwrap();
            assert!(acked.ready_sends.is_empty(), "the revoked phone would read it");
            assert_eq!(names(&acked.outbound_ops), ["fetch_devices"]);

            let evicts = engine.handle_server_op(&listed(2, vec![bundle(&tablet, "native-tab", None)])).unwrap();
            assert!(evicts.ready_sends.is_empty());
            let evicts = if names(&evicts.outbound_ops) == ["kt_proof"] {
                engine.handle_server_op(&log.answer(&evicts.outbound_ops).to_string()).unwrap()
            } else {
                evicts
            };
            assert_eq!(names(&evicts.outbound_ops), ["commit"]);
            assert_eq!(evicts.outbound_ops[0]["removedCredentials"], json!([old]));
            // Told once more while the commit that takes it out is in flight: that one is enough.
            engine.take_out_outdated(vec![(bob.scope.clone(), old.clone())], &mut MobileStepOutcome::default());
            assert_eq!(left(engine.handle_server_op(&ack(3).to_string()).unwrap()), ["n-2"]);
            assert!(engine.rejoin_creds.is_empty());
            assert!(engine.client.snapshot(&bob.scope).unwrap().devices.iter().all(|d| d.credential != old));
        }
    }

    /// A friend changes phone, or installs the app again: the old one stays in the conversation until someone takes it
    /// out, and the log already says it is gone.
    #[test]
    fn a_friend_who_changes_phone_is_no_tampering() {
        for reinstalled in [false, true] {
            let phone = TestPhone::new("kt-new-phone");
            let mut log = TestKtLog::new();
            let bob = TestFriend::new(&mut log);
            let mut engine = phone.open();
            bob.write(&mut engine, "n-1");
            let asked = bob.devices(&mut engine).outbound_ops;
            engine.handle_server_op(&log.answer(&asked).to_string()).unwrap();
            assert_eq!(bob.ack(&mut engine), ["n-1"]);

            let device_id = if reinstalled { "native-bob" } else { "native-bob-2" };
            let again = MessagingMlsClient::new("acc-b", device_id).unwrap();
            if !reinstalled {
                log.revoke("acc-b", "native-bob");
            }
            log.publish("acc-b", device_id, &again.identity_pub_b64());
            let asked = engine.queue_kt_proof_for_event("acc-b").unwrap();
            let told = engine.handle_server_op(&log.answer(&[asked]).to_string()).unwrap();
            assert!(told.kt_codes.is_empty(), "{:?}", told.kt_alerts);
            assert!(engine.kt_verified["acc-b"].verified);
            // The old phone is on its way out: the devices of the conversation are asked for.
            assert_eq!(names(&told.outbound_ops), ["fetch_devices"]);
            // It goes out before the next message, even with no KeyPackage yet for the new one.
            assert!(bob.write(&mut engine, "n-2").ready_sends.is_empty());
            let listed = json!({
                "op": "devices", "scope": bob.scope, "target": "acc-b", "groupEpoch": 1, "events": [],
                "devices": [{
                    "ownerId": "acc-b", "deviceId": device_id, "identityPub": again.identity_pub_b64(),
                    "keyPackage": null, "remainingKps": 0,
                }],
            });
            let evicts = engine.handle_server_op(&listed.to_string()).unwrap();
            assert!(evicts.ready_sends.is_empty());
            assert_eq!(names(&evicts.outbound_ops), ["commit"]);
            let old = encode_device_credential("acc-b", "native-bob");
            assert_eq!(evicts.outbound_ops[0]["removedCredentials"], json!([old]));
            let ack = json!({ "op": "commit_ack", "scope": bob.scope, "target": "acc-b", "epoch": 2 });
            let acked = engine.handle_server_op(&ack.to_string()).unwrap();
            assert_eq!(acked.ready_sends.len(), 1);
            assert!(engine.client.snapshot(&bob.scope).unwrap().devices.iter().all(|d| d.credential != old));
        }

        // A device the log never held is still told.
        let phone = TestPhone::new("kt-ghost-leaf");
        let mut log = TestKtLog::new();
        let bob = TestFriend::new(&mut log);
        let mut engine = phone.open();
        bob.write(&mut engine, "n-1");
        let asked = bob.devices(&mut engine).outbound_ops;
        engine.handle_server_op(&log.answer(&asked).to_string()).unwrap();
        bob.ack(&mut engine);
        engine.kt_checkpoint = None;
        let mut hidden = TestKtLog::new();
        hidden.publish("acc-b", "native-other", "PUB_OTHER");
        let asked = engine.queue_kt_proof_for_event("acc-b").unwrap();
        let told = engine.handle_server_op(&hidden.answer(&[asked]).to_string()).unwrap();
        assert_eq!(told.kt_codes, [KtAlertCode::Mismatch]);
    }

    /// The app keeps for the next connection what it could not send: a question of the last one may still be answered.
    #[test]
    fn an_answer_to_a_question_from_before_the_drop_neither_alerts_nor_counts() {
        for rewritten in [false, true] {
            let phone = TestPhone::new("kt-requeued");
            let mut log = TestKtLog::new();
            log.publish("acc-b", "native-bob", "PUB_BOB");
            log.publish("acc-c", "native-carl", "PUB_CARL");
            let mut engine = phone.open();
            engine.on_connected();
            let kept = [
                engine.queue_kt_proof_for_event("acc-b").unwrap(),
                engine.queue_kt_proof_for_event("acc-a").unwrap(),
            ];
            let carl = engine.queue_kt_proof_for_event("acc-c").unwrap();
            engine.handle_server_op(&log.answer(&[carl]).to_string()).unwrap();
            // Published once already, unanswered: our absence from the list would be taken for a refusal.
            engine.self_asked_again = true;
            let seen = engine.kt_checkpoint.clone();

            engine.on_connected();
            if rewritten {
                log.leaves.clear();
                log.publish("acc-b", "native-bob", "PUB_EVIL");
                log.publish("acc-c", "native-carl", "PUB_EVIL");
            }
            log.publish("acc-z", "native-z", "PUB_Z");
            let mut again = vec![];
            for ask in kept {
                let out = engine.handle_server_op(&log.answer(&[ask]).to_string()).unwrap();
                assert!(out.kt_codes.is_empty(), "{:?}", out.kt_alerts);
                again.extend(out.outbound_ops);
            }
            assert_eq!(names(&again), ["kt_proof", "kt_proof"]);
            assert!(!engine.kt_verified.contains_key("acc-b") && !engine.kt_verified.contains_key("acc-a"));
            assert_eq!(engine.kt_checkpoint, seen);
            let bob = engine.handle_server_op(&log.answer(&again[..1]).to_string()).unwrap();
            assert_eq!(bob.kt_codes, if rewritten { vec![KtAlertCode::Mismatch] } else { vec![] });
            assert_eq!(engine.kt_verified["acc-b"].verified, !rewritten);
        }

        // One that does not hold, or a log that shrank, alerts at once.
        for shrunk in [false, true] {
            let phone = TestPhone::new("kt-requeued-bad");
            let mut log = TestKtLog::new();
            log.publish("acc-b", "native-bob", "PUB_BOB");
            log.publish("acc-c", "native-carl", "PUB_CARL");
            let mut engine = phone.open();
            engine.on_connected();
            let kept = engine.queue_kt_proof_for_event("acc-b").unwrap();
            let carl = engine.queue_kt_proof_for_event("acc-c").unwrap();
            engine.handle_server_op(&log.answer(&[carl]).to_string()).unwrap();
            engine.on_connected();
            if shrunk {
                log.leaves.truncate(1);
            }
            let mut answer = log.answer(&[kept]);
            if !shrunk {
                answer["leaves"][0]["identityPub"] = json!("PUB_FORGED");
            }
            let told = engine.handle_server_op(&answer.to_string()).unwrap();
            assert_eq!(told.kt_codes, [KtAlertCode::Mismatch]);
        }
    }

    /// The version before kept a friend's checkpoint while the account's own check had been refused.
    #[test]
    fn an_older_state_with_only_a_friend_checked_is_not_taken_for_checked() {
        let phone = TestPhone::new("kt-upgrade-friend");
        let mut log = TestKtLog::new();
        log.publish("acc-b", "native-bob", "PUB_BOB");
        log.publish("acc-a", "native-old", "PUB_OLD");
        let mut engine = phone.open();
        let ask = engine.queue_kt_proof_for_event("acc-b").unwrap();
        engine.handle_server_op(&log.answer(&[ask]).to_string()).unwrap();
        assert!(engine.kt_checkpoint.is_some());
        phone.forget_what_older_versions_did_not_write(&engine);
        let mut engine = phone.open();
        let (own, key) = (engine.client.device_id().to_string(), engine.client.identity_pub_b64());
        log.publish("acc-a", &own, &key);
        log.publish("acc-a", "native-ghost", "PUB_GHOST");
        let told = check_own_account(&mut engine, &mut log);
        assert_eq!(told.kt_codes, [KtAlertCode::NewDevice]);
        assert!(told.kt_alerts[0].contains("native-ghost") && !told.kt_alerts[0].contains("native-old"));
    }

    #[test]
    fn a_first_check_still_alerts_on_a_real_mismatch() {
        // The log holds another key for this very device.
        let phone = TestPhone::new("kt-first-key");
        let mut log = TestKtLog::new();
        let mut engine = phone.open();
        log.publish("acc-a", engine.client.device_id(), "PUB_ATTACKER");
        assert_eq!(check_own_account(&mut engine, &mut log).kt_codes, [KtAlertCode::Mismatch]);
        assert!(!engine.kt_verified["acc-a"].verified && !engine.self_checked);
        // The same when the server first made it wait for its other devices only.
        let ask = engine.queue_kt_proof("acc-a", BTreeMap::new()).unwrap();
        assert_eq!(engine.handle_server_op(&log.answer(&[ask]).to_string()).unwrap().kt_codes, [KtAlertCode::Mismatch]);

        // A list that does not match its own proof.
        let phone = TestPhone::new("kt-first-proof");
        let mut engine = phone.open();
        let mut log = TestKtLog::new();
        log.publish("acc-a", engine.client.device_id(), &engine.client.identity_pub_b64());
        log.leaves[0].device_id = "native-forged".into();
        let ask = engine.queue_kt_proof("acc-a", BTreeMap::new()).unwrap();
        assert_eq!(engine.handle_server_op(&log.answer(&[ask]).to_string()).unwrap().kt_codes, [KtAlertCode::Mismatch]);
        assert!(!engine.self_checked);

        // A history rewritten after the reference, by the same server then by another key.
        let phone = TestPhone::new("kt-rewritten");
        let mut engine = phone.open();
        let mut log = TestKtLog::new();
        log.publish("acc-b", "native-bob", "PUB_BOB");
        assert!(check_own_account(&mut engine, &mut log).kt_alerts.is_empty());
        let mut rewritten = TestKtLog { signer: log.signer, leaves: vec![] };
        rewritten.publish("acc-b", "native-bob", "PUB_EVIL");
        rewritten.publish("acc-a", engine.client.device_id(), &engine.client.identity_pub_b64());
        assert_eq!(check_own_account(&mut engine, &mut rewritten).kt_codes, [KtAlertCode::Mismatch]);
        rewritten.signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
        assert_eq!(check_own_account(&mut engine, &mut rewritten).kt_codes, [KtAlertCode::Mismatch]);
    }

    #[test]
    fn mobile_engine_blocks_send_when_kt_key_does_not_match_mls_key_package() {
        let tmp = std::env::temp_dir().join(format!(
            "rooftop-mobile-kt-block-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let origin = "https://hub.rooftop.gg";
        let mut alice = MobileE2eeEngine::open(origin, "acc-a", tmp.join("a").to_str().unwrap(), "ios", false).unwrap();
        let bob_real = MessagingMlsClient::new("acc-b", "dev-bob").unwrap();
        let bob_attacker = MessagingMlsClient::new("acc-b", "dev-bob").unwrap();
        let attacker_kp = bob_attacker.generate_key_packages(1).unwrap().pop().unwrap();

        let send_out = alice.enqueue_send(MobileEnqueueSendReq {
            is_dm: true,
            target: "acc-b".into(),
            text: "top secret".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            nonce: Some("n-atk".into()),
            edit_msg_id: None,
        });
        let scope = send_out.outbound_ops[0]["scope"].as_str().unwrap().to_string();

        // Malicious server serves Bob's real KT identityPub alongside attacker's KeyPackage with Bob's credential!
        let _ = alice
            .handle_server_op(
                &json!({
                    "op": "devices",
                    "scope": scope,
                    "target": "acc-b",
                    "groupEpoch": null,
                    "devices": [{
                        "ownerId": "acc-b",
                        "deviceId": "dev-bob",
                        "identityPub": bob_real.identity_pub_b64(),
                        "keyPackage": attacker_kp,
                        "remainingKps": 5
                    }],
                    "events": []
                })
                .to_string(),
            )
            .unwrap();
        let kt_proof = make_single_leaf_kt_proof(origin, "acc-b", "dev-bob", &bob_real.identity_pub_b64());
        let out = alice.handle_server_op(&kt_proof.to_string()).unwrap();
        assert!(out.outbound_ops.is_empty(), "must NOT stage commit for mismatched KP");
        assert!(out.ready_sends.is_empty());
        assert_eq!(out.blocked_errors.len(), 1);
        assert!(!out.kt_alerts.is_empty());
        // The names the phones read (`E2eeStepOutcomeDto`, `E2eeStepOutcome`): the old one stays beside the new.
        let wire = serde_json::to_value(&out).unwrap();
        assert!(wire["kt_alerts"][0].is_string());
        assert_eq!(wire["kt_codes"], json!(["mismatch"]));
        assert_eq!(wire["blocked_errors"][0]["code"], "kt_check_failed");

        alice.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn mobile_engine_blocks_c1_forged_welcome_e1_ghost_self_device_m3_edit_swap_and_corrupt_state() {
        let tmp = std::env::temp_dir().join(format!(
            "rooftop-mobile-r2-hardening-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let origin = "https://hub.rooftop.gg";
        let storage_key = B64.encode(*generate_amk().unwrap());
        let mut alice = MobileE2eeEngine::open_with_storage_key(
            origin,
            "acc-a",
            tmp.join("a").to_str().unwrap(),
            "ios",
            false,
            Some(&storage_key),
        )
        .unwrap();
        let alice_ops = alice.on_connected();
        let alice_kp = alice_ops[0]["keyPackages"][0].as_str().unwrap().to_string();

        // Low: corrupting the existing sealed state file MUST fail closed (Err), never overwrite identity!
        let bad_dir = tmp.join("corrupt");
        let _ = MobileE2eeEngine::open_with_storage_key(
            origin,
            "acc-c",
            bad_dir.to_str().unwrap(),
            "ios",
            false,
            Some(&storage_key),
        )
        .unwrap();
        let corrupt_file = fs::read_dir(&bad_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .find(|e| e.path().extension().and_then(|s| s.to_str()) == Some("json"))
            .unwrap()
            .path();
        fs::write(&corrupt_file, b"{corrupt-not-json").unwrap();
        assert!(
            MobileE2eeEngine::open_with_storage_key(
                origin,
                "acc-c",
                bad_dir.to_str().unwrap(),
                "ios",
                false,
                Some(&storage_key),
            )
            .is_err(),
            "corrupt state file MUST fail closed instead of regenerating identity"
        );
        // Wrong storage key on valid v2 envelope MUST also fail closed!
        let wrong_key = B64.encode(*generate_amk().unwrap());
        assert!(
            MobileE2eeEngine::open_with_storage_key(
                origin,
                "acc-a",
                tmp.join("a").to_str().unwrap(),
                "ios",
                false,
                Some(&wrong_key),
            )
            .is_err()
        );

        // C1: Malicious server creates a forged Welcome containing Bob + ghost device `acc-b:d-evil`,
        // sends it with an arbitrary bogus `senderOwner: "unknown"` while Alice has a pending send!
        let bob_real = MessagingMlsClient::new("acc-b", "d-bob-real").unwrap();
        let mut bob_evil = MessagingMlsClient::new("acc-b", "d-evil").unwrap();
        let scope = dm_mls_scope(origin, &canonical_dm_conv_key("acc-a", "acc-b"));
        let bob_real_kp = bob_real.generate_key_packages(1).unwrap().pop().unwrap();
        bob_evil.create_group(&scope).unwrap();
        let forged_commit = bob_evil
            .stage_sync_devices(
                &scope,
                &[
                    PendingDeviceKeyPackage {
                        account_id: "acc-b".into(),
                        device_id: "d-bob-real".into(),
                        key_package: bob_real_kp,
                        expected_identity_pub: Some(bob_real.identity_pub_b64()),
                    },
                    PendingDeviceKeyPackage {
                        account_id: "acc-a".into(),
                        device_id: alice.client.device_id().into(),
                        key_package: alice_kp,
                        expected_identity_pub: Some(alice.client.identity_pub_b64()),
                    },
                ],
                &[],
            )
            .unwrap()
            .commit
            .unwrap();
        let forged_welcome = forged_commit.welcome_b64.unwrap();

        let _ = alice.enqueue_send(MobileEnqueueSendReq {
            is_dm: true,
            target: "acc-b".into(),
            text: "secret must never leak".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            nonce: Some("n-c1".into()),
            edit_msg_id: None,
        });
        let w_out = alice
            .handle_server_op(
                &json!({
                    "op": "welcome",
                    "scope": scope,
                    "target": "acc-b",
                    "epoch": 1,
                    "senderOwner": "unknown-forged-sender",
                    "senderDevice": "d-bogus",
                    "welcome": forged_welcome,
                    "targetCredential": alice.client.own_credential()
                })
                .to_string(),
            )
            .unwrap();
        assert!(w_out.ready_sends.is_empty(), "MUST NOT flush sends on unverified Welcome");
        assert!(alice.status(true, "acc-b").session.is_none());
        assert_eq!(w_out.outbound_ops[0]["op"], "kt_proof");
        assert_eq!(w_out.outbound_ops[0]["ownerId"], "acc-b");

        // Server supplies Bob's real KT proof (which only has d-bob-real, NOT d-evil) -> Alice MUST reject
        // the forged Welcome permanently, emit KT alert, fail the pending send, and never join!
        let bob_kt = make_single_leaf_kt_proof(origin, "acc-b", "d-bob-real", &bob_real.identity_pub_b64());
        let kt_out = alice.handle_server_op(&bob_kt.to_string()).unwrap();
        assert!(kt_out.ready_sends.is_empty());
        assert!(alice.status(true, "acc-b").session.is_none());
        assert!(!kt_out.kt_alerts.is_empty());
        assert_eq!(kt_out.blocked_errors.len(), 1);

        // Ghost self-device check: malicious server injects `{ ownerId: "acc-a", deviceId: "d-ghost-self" }`
        // into `Devices` for Alice's own account! Mobile MUST gate on `acc-a` KT proof and block it!
        let alice_ghost = MessagingMlsClient::new("acc-a", "d-ghost-self").unwrap();
        let ghost_kp = alice_ghost.generate_key_packages(1).unwrap().pop().unwrap();
        let bob_real_kp2 = bob_real.generate_key_packages(1).unwrap().pop().unwrap();
        let _ = alice.enqueue_send(MobileEnqueueSendReq {
            is_dm: true,
            target: "acc-b".into(),
            text: "must not encrypt to ghost self device".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            nonce: Some("n-e1".into()),
            edit_msg_id: None,
        });
        let e1_dev_out = alice
            .handle_server_op(
                &json!({
                    "op": "devices",
                    "scope": scope,
                    "target": "acc-b",
                    "groupEpoch": null,
                    "devices": [
                        {
                            "ownerId": "acc-a",
                            "deviceId": alice.client.device_id(),
                            "identityPub": alice.client.identity_pub_b64(),
                            "remainingKps": 11
                        },
                        {
                            "ownerId": "acc-a",
                            "deviceId": "d-ghost-self",
                            "identityPub": alice_ghost.identity_pub_b64(),
                            "keyPackage": ghost_kp,
                            "remainingKps": 5
                        },
                        {
                            "ownerId": "acc-b",
                            "deviceId": "d-bob-real",
                            "identityPub": bob_real.identity_pub_b64(),
                            "keyPackage": bob_real_kp2,
                            "remainingKps": 5
                        }
                    ],
                    "events": []
                })
                .to_string(),
            )
            .unwrap();
        // Alice must request KT proof for her OWN account (`acc-a`) before staging ANY commit!
        assert!(e1_dev_out.outbound_ops.iter().any(|op| op["op"] == "kt_proof" && op["ownerId"] == "acc-a"));
        assert!(!e1_dev_out.outbound_ops.iter().any(|op| op["op"] == "commit"));

        // M3: Live edit without `edit_msg_id` (swapping a regular message as an edit) MUST be rejected!
        alice.client.create_group(&scope).unwrap();
        let regular_env = alice.encrypt_payload(&scope, "ordinary message", &[], None).unwrap();
        let edit_env = alice.encrypt_payload(&scope, "real edit", &[], Some(77)).unwrap();
        let bad_edit = alice.decrypt_envelope(MobileDecryptReq {
            is_dm: true,
            target: "acc-b".into(),
            sender_id: "acc-a".into(),
            envelope: regular_env,
            msg_id: 77,
            is_live: true,
            is_edit: true,
        });
        assert!(!bad_edit.ok);
        assert_eq!(bad_edit.unreadable_reason, Some("edit_mismatch_rejected"));
        // Matching live edit succeeds, AND historical reload of that edited message (`is_live: false, is_edit: false`) ALSO succeeds!
        let good_edit = alice.decrypt_envelope(MobileDecryptReq {
            is_dm: true,
            target: "acc-b".into(),
            sender_id: "acc-a".into(),
            envelope: edit_env.clone(),
            msg_id: 77,
            is_live: true,
            is_edit: true,
        });
        assert!(good_edit.ok);
        assert_eq!(good_edit.text.as_deref(), Some("real edit"));
        alice.decrypt_cache.clear();
        let hist_edit = alice.decrypt_envelope(MobileDecryptReq {
            is_dm: true,
            target: "acc-b".into(),
            sender_id: "acc-a".into(),
            envelope: edit_env.clone(),
            msg_id: 77,
            is_live: false,
            is_edit: false,
        });
        assert!(hist_edit.ok);
        // Swapping edit of msg 77 into msg 88 in history MUST be rejected!
        let swap_hist = alice.decrypt_envelope(MobileDecryptReq {
            is_dm: true,
            target: "acc-b".into(),
            sender_id: "acc-a".into(),
            envelope: edit_env,
            msg_id: 88,
            is_live: false,
            is_edit: false,
        });
        assert!(!swap_hist.ok);

        alice.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn mobile_engine_rejects_unsealed_legacy_v1_state_and_flags_kt_omitted_active_leaf() {
        let tmp = std::env::temp_dir().join(format!(
            "rooftop-mobile-sec-{}",
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let _ = fs::create_dir_all(&tmp);
        let seal_key_b64 = B64.encode([0x42u8; 32]);
        let mut alice = MobileE2eeEngine::open_with_storage_key(
            "https://sec.rooftop.test",
            "acc-a",
            tmp.to_str().unwrap(),
            "ios",
            false,
            Some(&seal_key_b64),
        )
        .unwrap();
        // 1. Tamper persisted state back to unsealed v1 JSON: reopening MUST fail closed.
        let path = alice.state_path.clone();
        let fake_v1 = serde_json::json!({ "v": 1, "mls": {} });
        fs::write(&path, serde_json::to_vec(&fake_v1).unwrap()).unwrap();
        let reopened = MobileE2eeEngine::open_with_storage_key(
            "https://sec.rooftop.test",
            "acc-a",
            tmp.to_str().unwrap(),
            "ios",
            false,
            Some(&seal_key_b64),
        );
        assert!(reopened.is_err(), "unsealed legacy v1 state must fail closed");

        // 2. Active MLS leaf omitted from verified KT device set must be flagged by audit_active_groups_against_kt.
        let scope = alice.scope_for(true, "acc-b");
        let bob = MessagingMlsClient::new("acc-b", "d-bob-ghost").unwrap();
        let bob_kp = bob.generate_key_packages(1).unwrap().remove(0);
        alice.client.create_group(&scope).unwrap();
        let staged = alice
            .client
            .stage_sync_devices(
                &scope,
                &[PendingDeviceKeyPackage {
                    account_id: "acc-b".into(),
                    device_id: "d-bob-ghost".into(),
                    key_package: bob_kp,
                    expected_identity_pub: Some(bob.identity_pub_b64()),
                }],
                &[],
            )
            .unwrap()
            .commit
            .unwrap();
        let _ = staged;
        alice.client.commit_confirmed(&scope).unwrap();
        let omitted = alice.audit_active_groups_against_kt("acc-b", &BTreeMap::new(), &[]);
        assert!(omitted.is_err(), "active leaf absent from KT verified_devices must be flagged");

        alice.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }
}
