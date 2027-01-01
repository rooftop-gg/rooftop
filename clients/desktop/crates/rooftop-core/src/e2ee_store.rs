//! Native Desktop persistent post-quantum E2EE messaging manager (`mls-xwing-dm-v1`),
//! owner-only local OpenMLS state persistence (`0600` on Unix; `%LOCALAPPDATA%` on Windows,
//! kept out of Roaming `%APPDATA%`; note the local state file currently stores `amk_b64` and
//! `recovery_key` alongside `sealed_client` until OS keychain / Windows DPAPI wrapping ships),
//! Account Key Vault (Recovery Key backup/restore), client-side AES-256-GCM attachments, and
//! SQLite FTS5 on-device decrypted search.
//!
//! 100% open-core & self-host compatible: keys and SQLite storage are strictly partitioned by
//! `(server_origin, owner_id)` inside the OS private local data/config directory and removed on logout.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub use crate::e2ee_search::{LocalFtsSearchIndex, LocalSearchHit};
use crate::e2ee_search::tighten_perms;
use crate::e2ee::{
    E2eeAttachmentDescriptor, E2eeClientOp, E2eeDecryptedMessage, E2eeMlsStoredEvent,
    E2eeServerOp, E2eeVaultRecord, EncryptedMessageEnvelope, SealedVaultBlob,
    encode_device_credential,
};
use rooftop_crypto::CryptoError;
use rooftop_crypto::kt::{KtAsks, KtLogLeaf, KtMember, devices_before, kt_member, verify_kt_answer};
pub use rooftop_crypto::mobile_engine::KtAlertCode;
use rooftop_crypto::attachment::{decrypt_attachment, encrypt_attachment};
use rooftop_crypto::messaging::{
    EncryptedMessageEnvelope as CryptoEnvelope, MessagingMlsClient, PendingDeviceKeyPackage,
};
use rooftop_crypto::vault::{
    SealedBlob, VaultKeyMode, generate_amk, generate_recovery_key, open_vault_blob,
    parse_recovery_key, seal_vault_blob, unwrap_amk, wrap_amk,
};

const KP_BATCH_SIZE: usize = 6;
const KP_REFILL_THRESHOLD: usize = 4;
const MAX_DECRYPT_CACHE: usize = 4_000;
const MAX_ATTACHMENT_CACHE_BYTES: usize = 64 * 1024 * 1024;
/// Said of a send stopped by an alert: the reason itself holds account and device ids. The app puts it in the language read.
pub const KT_BLOCKED: &str = "Send blocked: Key Transparency verification failed.";
const CAS_MAX_RETRIES: u8 = 4;
const INFLIGHT_OP_TTL: Duration = Duration::from_secs(15);
const RETRY_UNJOINED_SYNC_COOLDOWN: Duration = Duration::from_secs(30);

fn partition_hash(origin: &str, owner_id: &str) -> String {
    let clean_origin = origin.trim().to_ascii_lowercase();
    let clean_origin = clean_origin.trim_end_matches('/');
    let mut h = Sha256::new();
    h.update(b"rooftop-native-e2ee-v1:");
    h.update(clean_origin.len().to_string().as_bytes());
    h.update(b":");
    h.update(clean_origin.as_bytes());
    h.update(b":");
    h.update(owner_id.len().to_string().as_bytes());
    h.update(b":");
    h.update(owner_id.as_bytes());
    let digest = h.finalize();
    digest.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn default_e2ee_dir() -> Result<PathBuf> {
    // On Windows use LocalAppData (never Roaming AppData) so local keys and decrypted search DB
    // never sync onto domain/roaming-profile servers.
    #[cfg(windows)]
    let base = crate::store::data_root()
        .ok_or_else(|| anyhow!("OS local app data directory unavailable for private E2EE store"))?;
    #[cfg(not(windows))]
    let base = crate::store::config_root()
        .ok_or_else(|| anyhow!("OS user config directory unavailable for private E2EE store"))?;
    Ok(base.join("rooftop").join("e2ee"))
}

fn atomic_write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).context("create e2ee dir")?;
        tighten_perms(parent, true);
    }
    let tmp = path.with_extension("tmp");
    {
        let mut f = fs::File::create(&tmp).context("create tmp e2ee state")?;
        tighten_perms(&tmp, false);
        f.write_all(bytes).context("write tmp e2ee state")?;
        f.sync_all().context("sync tmp e2ee state")?;
    }
    fs::rename(&tmp, path).context("atomic rename e2ee state")?;
    tighten_perms(path, false);
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        if let Ok(dir) = fs::File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    Ok(())
}

fn to_crypto_blob(b: &SealedVaultBlob) -> SealedBlob {
    SealedBlob {
        v: b.v,
        iv_b64: b.iv_b64.clone(),
        ct_b64: b.ct_b64.clone(),
    }
}

fn from_crypto_blob(b: SealedBlob) -> SealedVaultBlob {
    SealedVaultBlob {
        v: b.v,
        iv_b64: b.iv_b64,
        ct_b64: b.ct_b64,
    }
}

fn to_crypto_env(e: &EncryptedMessageEnvelope) -> CryptoEnvelope {
    CryptoEnvelope {
        v: e.v,
        suite: e.suite.clone(),
        epoch: e.epoch,
        sender_device: e.sender_device.clone(),
        iv_b64: e.iv_b64.clone(),
        ct_b64: e.ct_b64.clone(),
        sig_b64: e.sig_b64.clone(),
    }
}

fn from_crypto_env(e: CryptoEnvelope) -> EncryptedMessageEnvelope {
    EncryptedMessageEnvelope {
        v: e.v,
        suite: e.suite,
        epoch: e.epoch,
        sender_device: e.sender_device,
        iv_b64: e.iv_b64,
        ct_b64: e.ct_b64,
        sig_b64: e.sig_b64,
    }
}

fn decode_amk(amk_b64: &str) -> Result<[u8; 32]> {
    let raw = B64.decode(amk_b64).context("decode amk_b64")?;
    raw.try_into().map_err(|_| anyhow!("amk must be 32 bytes"))
}

fn random_device_id() -> Result<String> {
    let raw = generate_amk().map_err(|e| anyhow!("csprng device id failed: {e}"))?;
    let hex: String = raw.iter().take(12).map(|b| format!("{b:02x}")).collect();
    Ok(format!("desktop-{hex}"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeVaultState {
    Initializing,
    Ready,
    Locked,
}

/// Honest classification of why an E2EE message envelope is currently unreadable on this device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum E2eeUnreadableReason {
    /// Actively syncing keys or waiting for initial vault/group state to load.
    Syncing,
    /// Message predates this device's epoch; unlocking the account's Key Vault may restore history.
    PreJoinVaultLocked,
    /// Message predates this device's epoch and its historical key is absent on this device.
    PreJoinNoKey,
    /// This device has not yet been welcomed into the group; waiting for an online device or member.
    WaitingForPeerInvite,
    /// Local E2EE key store failed to initialize on disk.
    StoreUnavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedNativeBundle {
    device_id: String,
    amk_b64: String,
    sealed_client: SealedBlob,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recovery_key: Option<String>,
    #[serde(default)]
    vault_version: u64,
    #[serde(default)]
    vault_unlocked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kt_checkpoint: Option<rooftop_crypto::kt::KtCheckpoint>,
    #[serde(default)]
    known_self_devices: BTreeMap<String, String>,
    /// Whether the account's own list was ever verified. Absent from a state written by an older version.
    #[serde(default)]
    self_checked: Option<bool>,
    #[serde(default)]
    pinned_dm_e2ee: BTreeSet<String>,
    #[serde(default)]
    pinned_encrypted_channels: BTreeSet<String>,
    #[serde(default)]
    last_dm_toggle_ts: BTreeMap<String, u64>,
}

#[derive(Debug, Clone)]
struct PendingDevicesPayload {
    target: String,
    group_epoch: Option<u64>,
    devices: Vec<crate::e2ee::E2eeDeviceBundle>,
    events: Vec<E2eeMlsStoredEvent>,
    received_at: Instant,
    /// The server had too many questions at once: its proof comes later than usual.
    proof_delayed: bool,
}

#[derive(Debug, Clone)]
struct PendingEventsGate {
    target: String,
    events: Vec<E2eeMlsStoredEvent>,
    waiting_owners: HashSet<String>,
    retried_owners: HashSet<String>,
    flush_after: bool,
}

/// Verified Key Transparency status for one account on this server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeKtStatus {
    pub verified: bool,
    pub tree_size: u64,
    pub consistency_verified: bool,
    pub device_count: usize,
    pub mismatch: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PendingOutboundE2ee {
    pub scope: String,
    pub target: String,
    pub text: String,
    pub attachments: Vec<E2eeAttachmentDescriptor>,
    pub file_ids: Vec<String>,
    pub reply: Option<u64>,
    pub quiet: bool,
    pub nonce: Option<String>,
    pub persona: Option<crate::profiles::MessagePersona>,
    pub edit_msg_id: Option<u64>,
    pub require_e2ee: bool,
}

#[derive(Debug, Clone)]
pub struct ReadyEncryptedSend {
    pub target: String,
    pub envelope: EncryptedMessageEnvelope,
    pub file_ids: Vec<String>,
    pub reply: Option<u64>,
    pub quiet: bool,
    pub nonce: Option<String>,
    pub edit_msg_id: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct LegacyPlaintextFallback {
    pub target: String,
    pub text: String,
    pub file_ids: Vec<String>,
    pub reply: Option<u64>,
    pub quiet: bool,
    pub nonce: Option<String>,
    pub persona: Option<crate::profiles::MessagePersona>,
    pub edit_msg_id: Option<u64>,
}

#[derive(Debug, Default)]
pub struct E2eeStepOutcome {
    pub outbound_ops: Vec<E2eeClientOp>,
    pub ready_sends: Vec<ReadyEncryptedSend>,
    pub legacy_fallbacks: Vec<LegacyPlaintextFallback>,
    /// `(target, optional_outbox_nonce, user_facing_reason)` so callers can both toast and refuse pending outbox nonces.
    pub blocked_errors: Vec<(String, Option<String>, String)>,
    /// `(owner_id, code, reason)` cryptographic Key Transparency verification alerts (equivocation / key mismatch).
    pub kt_alerts: Vec<(String, KtAlertCode, String)>,
    pub state_changed: bool,
}

#[derive(Debug, Clone)]
pub struct NativeSessionInfo {
    pub scope: String,
    pub epoch: u64,
    pub suite: String,
    pub safety_code: String,
    pub device_count: usize,
}

#[derive(Debug, Clone)]
struct PendingCommitMeta {
    target: String,
    expected_epoch: u64,
    is_bootstrap: bool,
    needs_rejoin_readd: bool,
    started_at: Instant,
    reconciling: bool,
    reconcile_attempts: u8,
}

/// Complete native Rust E2EE messaging, vault, attachment, and FTS5 search manager
/// for one `(origin, owner_id)` identity (one instance for Home, one per Place server).
pub struct NativeE2eeManager {
    origin: String,
    owner_id: String,
    with_vault: bool,
    state_path: PathBuf,
    client: MessagingMlsClient,
    amk_b64: String,
    recovery_key: Option<String>,
    remote_vault: Option<E2eeVaultRecord>,
    vault_state: NativeVaultState,
    vault_unlocked: bool,
    fresh_device: bool,
    pub search: LocalFtsSearchIndex,
    decrypt_cache: HashMap<String, E2eeDecryptedMessage>,
    last_attachments: HashMap<String, Vec<E2eeAttachmentDescriptor>>,
    attachment_descriptors: HashMap<String, E2eeAttachmentDescriptor>,
    attachment_bytes_cache: HashMap<String, Vec<u8>>,
    attachment_cache_total_bytes: usize,
    pending_sends: HashMap<String, Vec<PendingOutboundE2ee>>,
    inflight_fetch: HashMap<String, Instant>,
    inflight_commit: HashMap<String, PendingCommitMeta>,
    cas_retries: HashMap<String, u8>,
    scope_targets: HashMap<String, String>,
    syncing_scopes: HashMap<String, Instant>,
    synced_scopes: HashSet<String>,
    last_sync_at: HashMap<String, Instant>,
    vault_push_retries: u8,
    pending_recovery_wrap: Option<SealedVaultBlob>,
    vault_init_started_at: Option<Instant>,
    vault_init_retries: u8,
    vault_init_failed: bool,
    keyring_dirty: bool,
    keyring_push_inflight_at: Option<Instant>,
    keyring_push_expected_iv: Option<String>,
    last_keyring_retry_at: Option<Instant>,
    last_kp_low_refill_at: Option<Instant>,
    persist_dirty: bool,
    rejoin_creds: HashMap<String, std::collections::HashSet<String>>,
    kt_checkpoint: Option<rooftop_crypto::kt::KtCheckpoint>,
    kt_status: HashMap<String, NativeKtStatus>,
    kt_expected_devices: HashMap<String, Vec<(String, String)>>,
    kt_verified_keys: HashMap<String, BTreeMap<String, String>>,
    kt_inflight: HashMap<String, Instant>,
    kt_asks: KtAsks,
    known_self_devices: BTreeMap<String, String>,
    self_checked: bool,
    /// The server said, since the app started, that it published this device.
    self_published: bool,
    /// A list without this device, never published nor checked, was already asked for a second time.
    self_asked_again: bool,
    pinned_dm_e2ee: BTreeSet<String>,
    pinned_encrypted_channels: BTreeSet<String>,
    last_dm_toggle_ts: BTreeMap<String, u64>,
    pending_devices_by_scope: HashMap<String, PendingDevicesPayload>,
    pending_events_by_scope: HashMap<String, PendingEventsGate>,
    seen_envelope_msg_ids: HashMap<String, u64>,
}

fn target_from_scope(scope: &str, owner_id: &str) -> Option<String> {
    let rest = scope
        .strip_prefix("rooftop-dm-v1:")
        .or_else(|| scope.strip_prefix("rooftop-ch-v1:"))?;
    let (len_str, after_len) = rest.split_once(':')?;
    let origin_bytes: usize = len_str.parse().ok()?;
    if origin_bytes == 0 || after_len.len() < origin_bytes + 2 {
        return None;
    }
    if after_len.as_bytes().get(origin_bytes) != Some(&b':') {
        return None;
    }
    let tail = after_len.get(origin_bytes + 1..)?;
    if scope.starts_with("rooftop-ch-v1:") {
        return (!tail.is_empty()).then(|| tail.to_string());
    }
    if tail.starts_with("g:") {
        return Some(tail.to_string());
    }
    let (a, b) = tail.split_once(':')?;
    let target = if a == owner_id { b } else { a };
    (!target.is_empty()).then(|| target.to_string())
}

/// Extracts deduplicated human-readable platform labels (`Web`, `Desktop`, `iOS`, `Android`)
/// from a `NewDevice` KT reason string without ever exposing raw device IDs.
pub fn kt_device_platforms_from_reason(reason: &str) -> Vec<&'static str> {
    let mut out = Vec::new();
    let lower = reason.to_ascii_lowercase();
    for token in lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_') {
        let label = if token.starts_with("web-") {
            Some("Web")
        } else if token.starts_with("desktop-") {
            Some("Desktop")
        } else if token.starts_with("ios-") {
            Some("iOS")
        } else if token.starts_with("android-") {
            Some("Android")
        } else {
            None
        };
        if let Some(l) = label {
            if !out.contains(&l) {
                out.push(l);
            }
        }
    }
    out
}

impl NativeE2eeManager {
    /// Read-only check for locally pinned encrypted channels on `(origin, owner_id)` without
    /// creating a state file or generating a new device identity. Fail-safe: returns `true`
    /// when a state file exists but cannot be read or parsed so corrupt stores still surface.
    pub fn has_pinned_encrypted_channels(origin: &str, owner_id: &str) -> bool {
        let Ok(base_dir) = default_e2ee_dir() else {
            return false;
        };
        Self::has_pinned_encrypted_channels_in_dir(origin, owner_id, &base_dir)
    }

    pub fn has_pinned_encrypted_channels_in_dir(
        origin: &str,
        owner_id: &str,
        base_dir: &Path,
    ) -> bool {
        if origin.trim().is_empty() || owner_id.trim().is_empty() {
            return false;
        }
        let key = partition_hash(origin, owner_id);
        let state_path = base_dir.join(format!("state_{key}.json"));
        if !state_path.exists() {
            return false;
        }
        let Ok(raw) = fs::read_to_string(&state_path) else {
            return true;
        };
        let Ok(bundle) = serde_json::from_str::<PersistedNativeBundle>(&raw) else {
            return true;
        };
        !bundle.pinned_encrypted_channels.is_empty()
    }

    pub fn open(origin: &str, owner_id: &str, with_vault: bool) -> Result<Self> {
        Self::open_in_dir(origin, owner_id, with_vault, default_e2ee_dir()?)
    }

    pub fn open_in_dir(
        origin: &str,
        owner_id: &str,
        with_vault: bool,
        base_dir: PathBuf,
    ) -> Result<Self> {
        fs::create_dir_all(&base_dir)?;
        tighten_perms(&base_dir, true);
        let key = partition_hash(origin, owner_id);
        let state_path = base_dir.join(format!("state_{key}.json"));
        let search_path = base_dir.join(format!("search_{key}.db"));
        let search = LocalFtsSearchIndex::open_at(search_path)?;

        let (
            client,
            amk_b64,
            recovery_key,
            vault_unlocked,
            fresh_device,
            kt_checkpoint,
            known_self_devices,
            self_checked,
            pinned_dm_e2ee,
            pinned_encrypted_channels,
            last_dm_toggle_ts,
        ) = if state_path.exists()
        {
            // Never silently overwrite an existing state file on read/parse/import failure:
            // surface the error instead of destroying local MLS state & AMK.
            let raw = fs::read_to_string(&state_path).context("read persisted e2ee state")?;
            let bundle: PersistedNativeBundle =
                serde_json::from_str(&raw).context("parse persisted e2ee state")?;
            let amk = decode_amk(&bundle.amk_b64)?;
            let client = MessagingMlsClient::import_encrypted_state(
                origin,
                owner_id,
                &bundle.device_id,
                &amk,
                &bundle.sealed_client,
            )
            .map_err(|e| anyhow!("import persisted e2ee state: {e}"))?;
            // An older version left it empty when it had not checked, or when a list without us had emptied it.
            let self_checked = bundle.self_checked.unwrap_or(!bundle.known_self_devices.is_empty());
            (
                client,
                bundle.amk_b64,
                bundle.recovery_key,
                bundle.vault_unlocked,
                false,
                bundle.kt_checkpoint,
                bundle.known_self_devices,
                self_checked,
                bundle.pinned_dm_e2ee,
                bundle.pinned_encrypted_channels,
                bundle.last_dm_toggle_ts,
            )
        } else {
            let dev_id = random_device_id()?;
            let amk = generate_amk().map_err(|e| anyhow!("{e}"))?;
            let client = MessagingMlsClient::new(owner_id, &dev_id).map_err(|e| anyhow!("{e}"))?;
            (
                client,
                B64.encode(*amk),
                None,
                !with_vault,
                true,
                None,
                BTreeMap::new(),
                false,
                BTreeSet::new(),
                BTreeSet::new(),
                BTreeMap::new(),
            )
        };

        let mut scope_targets = HashMap::new();
        for scope in client.group_scopes() {
            if let Some(target) = target_from_scope(&scope, owner_id) {
                scope_targets.insert(scope, target);
            }
        }

        let mgr = Self {
            origin: origin.to_string(),
            owner_id: owner_id.to_string(),
            with_vault,
            state_path,
            client,
            amk_b64,
            recovery_key,
            remote_vault: None,
            vault_state: if with_vault {
                NativeVaultState::Initializing
            } else {
                NativeVaultState::Ready
            },
            vault_unlocked,
            fresh_device,
            search,
            decrypt_cache: HashMap::new(),
            last_attachments: HashMap::new(),
            attachment_descriptors: HashMap::new(),
            attachment_bytes_cache: HashMap::new(),
            attachment_cache_total_bytes: 0,
            pending_sends: HashMap::new(),
            inflight_fetch: HashMap::new(),
            inflight_commit: HashMap::new(),
            cas_retries: HashMap::new(),
            scope_targets,
            syncing_scopes: HashMap::new(),
            synced_scopes: HashSet::new(),
            last_sync_at: HashMap::new(),
            vault_push_retries: 0,
            pending_recovery_wrap: None,
            vault_init_started_at: if with_vault { Some(Instant::now()) } else { None },
            vault_init_retries: 0,
            vault_init_failed: false,
            keyring_dirty: false,
            keyring_push_inflight_at: None,
            keyring_push_expected_iv: None,
            last_keyring_retry_at: None,
            last_kp_low_refill_at: None,
            persist_dirty: false,
            rejoin_creds: HashMap::new(),
            kt_checkpoint,
            kt_status: HashMap::new(),
            kt_expected_devices: HashMap::new(),
            kt_verified_keys: HashMap::new(),
            kt_inflight: HashMap::new(),
            kt_asks: KtAsks::default(),
            known_self_devices,
            self_checked,
            self_published: false,
            self_asked_again: false,
            pinned_dm_e2ee,
            pinned_encrypted_channels,
            last_dm_toggle_ts,
            pending_devices_by_scope: HashMap::new(),
            pending_events_by_scope: HashMap::new(),
            seen_envelope_msg_ids: HashMap::new(),
        };
        mgr.persist_local()
            .context("persist initial e2ee device state")?;
        Ok(mgr)
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub fn owner_id(&self) -> &str {
        &self.owner_id
    }

    pub fn device_id(&self) -> &str {
        self.client.device_id()
    }

    pub fn vault_state(&self) -> NativeVaultState {
        self.vault_state
    }

    pub fn vault_init_failed(&self) -> bool {
        self.vault_init_failed && self.vault_state == NativeVaultState::Initializing
    }

    /// Manually retry vault initialization after timeouts or server errors.
    pub fn retry_vault_init(&mut self) -> Option<E2eeClientOp> {
        if !self.with_vault || self.vault_state != NativeVaultState::Initializing {
            return None;
        }
        self.vault_init_failed = false;
        self.vault_init_retries = 0;
        self.vault_init_started_at = Some(Instant::now());
        Some(E2eeClientOp::VaultGet)
    }

    pub fn recovery_key(&self) -> Option<&str> {
        self.recovery_key.as_deref()
    }

    /// Compares the account's own verified list with what is remembered of it, then remembers it. The first check
    /// compares with what the log held before this device: the server chooses when it answers, not where a leaf sits.
    /// Refused when the list does not hold this device as it is: nothing else of the account is accepted without it.
    fn check_own_devices(
        &mut self,
        leaves: &[KtLogLeaf],
        active: &BTreeMap<String, String>,
    ) -> Result<Vec<(KtAlertCode, String)>, (KtAlertCode, String)> {
        let own_dev = self.device_id().to_string();
        let Some(before_us) = devices_before(leaves, &own_dev) else {
            // Never published: refused (too many devices) or hidden, this device cannot tell, so it says so.
            let code = if self.self_published || self.self_checked {
                KtAlertCode::Mismatch
            } else {
                KtAlertCode::ProofRefused
            };
            return Err((code, "this device is missing from the Key Transparency log".into()));
        };
        if active.get(&own_dev).is_some_and(|key| *key != self.client.identity_pub_b64()) {
            return Err((
                KtAlertCode::Mismatch,
                "this device's key was replaced in the Key Transparency log".into(),
            ));
        }
        if !self.self_checked {
            self.known_self_devices = before_us;
        }
        let mut added: Vec<&str> = Vec::new();
        let mut rekeyed = false;
        for (dev_id, pub_b64) in active {
            match self.known_self_devices.get(dev_id) {
                _ if *dev_id == own_dev => {}
                None => added.push(dev_id),
                Some(known) => rekeyed |= known != pub_b64,
            }
        }
        let mut alerts = Vec::new();
        if !added.is_empty() {
            alerts.push((KtAlertCode::NewDevice, format!("new device on this account ({})", added.join(", "))));
        }
        if rekeyed {
            alerts.push((KtAlertCode::Mismatch, "the key of a device on this account changed".into()));
        }
        self.known_self_devices = active.clone();
        self.self_checked = true;
        Ok(alerts)
    }

    pub fn kt_status(&self, owner_id: &str) -> Option<&NativeKtStatus> {
        self.kt_status.get(owner_id)
    }

    /// Locally pinned DM / Group DM targets where opt-in E2EE was previously enabled (anti-downgrade).
    pub fn pinned_dm_e2ee(&self) -> &BTreeSet<String> {
        &self.pinned_dm_e2ee
    }

    /// Persist a client-side E2EE pin for `target` so a compromised server cannot silently clear it on reconnect.
    pub fn pin_dm_e2ee(&mut self, target: &str) {
        if !target.is_empty() && self.pinned_dm_e2ee.insert(target.to_string()) {
            self.persist_local_tracked("pin_dm_e2ee");
        }
    }

    /// Remove a client-side E2EE pin after an explicit local toggle or verified participant-signed disable.
    pub fn unpin_dm_e2ee(&mut self, target: &str) {
        if self.pinned_dm_e2ee.remove(target) {
            self.persist_local_tracked("unpin_dm_e2ee");
        }
    }

    /// Persist a client-side E2EE pin for an encrypted private channel (anti-downgrade).
    pub fn pin_encrypted_channel(&mut self, channel_id: &str) {
        if !channel_id.is_empty() && self.pinned_encrypted_channels.insert(channel_id.to_string()) {
            self.persist_local_tracked("pin_encrypted_channel");
        }
    }

    pub fn is_pinned_encrypted_channel(&self, channel_id: &str) -> bool {
        self.pinned_encrypted_channels.contains(channel_id)
    }

    /// Last accepted signed/local DM E2EE toggle timestamp for `target` (monotonic anti-replay, M1).
    pub fn last_dm_toggle_ts(&self, target: &str) -> u64 {
        self.last_dm_toggle_ts.get(target).copied().unwrap_or(0)
    }

    /// Advance the monotonic DM E2EE toggle watermark for `target` and persist it.
    pub fn record_dm_toggle_ts(&mut self, target: &str, ts: u64) {
        if target.is_empty() || ts == 0 {
            return;
        }
        let prev = self.last_dm_toggle_ts.get(target).copied().unwrap_or(0);
        if ts > prev {
            self.last_dm_toggle_ts.insert(target.to_string(), ts);
            self.persist_local_tracked("dm_toggle_ts");
        }
    }

    /// Verify that EVERY non-self leaf currently in an active MLS group for `scope` matches our
    /// KT-verified key table (returns `true` if no active group exists yet or every leaf matches).
    pub fn scope_leaves_kt_verified(&self, scope: &str) -> bool {
        if !self.client.has_group(scope) {
            return true;
        }
        let kt_map = self.kt_credential_map();
        self.client.verify_group_member_keys(scope, &kt_map).is_ok()
    }

    /// Sign a DM E2EE toggle using this device's Ed25519 MLS identity key (`(device_id, sig_b64)`).
    pub fn sign_dm_toggle(&self, scope: &str, enabled: bool, ts: u64) -> Result<(String, String)> {
        let sig = self
            .client
            .sign_dm_toggle(scope, enabled, ts)
            .map_err(|e| anyhow!("{e}"))?;
        Ok((self.device_id().to_string(), sig))
    }

    /// Verify a participant's Ed25519 signature over a DM E2EE toggle against MLS group keys or KT-verified keys.
    pub fn verify_dm_toggle(
        &self,
        scope: &str,
        actor_account: &str,
        actor_device: &str,
        enabled: bool,
        ts: u64,
        sig_b64: &str,
    ) -> bool {
        let kt_fallback = self
            .kt_verified_keys
            .get(actor_account)
            .and_then(|devs| devs.get(actor_device))
            .map(String::as_str);
        self.client
            .verify_dm_toggle(
                scope,
                actor_account,
                actor_device,
                enabled,
                ts,
                sig_b64,
                kt_fallback,
            )
            .is_ok()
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
    fn take_out_outdated(&mut self, outdated: Vec<(String, String)>, out: &mut E2eeStepOutcome) {
        for (scope, cred) in outdated {
            // No message leaves for this conversation until then, not even after the answer to a commit already sent.
            self.rejoin_creds.entry(scope.clone()).or_default().insert(cred);
            if self.inflight_commit.contains_key(&scope) || self.pending_devices_by_scope.contains_key(&scope) {
                continue;
            }
            let Some(target) =
                self.scope_targets.get(&scope).cloned().or_else(|| target_from_scope(&scope, &self.owner_id))
            else {
                continue;
            };
            if !Self::is_inflight(&mut self.inflight_fetch, &scope) {
                self.inflight_fetch.insert(scope.clone(), Instant::now());
                out.outbound_ops.push(E2eeClientOp::FetchDevices { scope, target });
            }
        }
    }

    fn owners_verified_for_devices(&self, devices: &[crate::e2ee::E2eeDeviceBundle]) -> bool {
        for d in devices {
            let Some(st) = self.kt_status.get(&d.owner_id) else {
                return false;
            };
            if !st.verified {
                return false;
            }
            let Some(devs) = self.kt_verified_keys.get(&d.owner_id) else {
                return false;
            };
            if devs.get(&d.device_id).map(String::as_str) != Some(d.identity_pub.as_str()) {
                return false;
            }
        }
        true
    }

    pub fn request_kt_proof(&mut self, owner_id: &str) -> Option<E2eeClientOp> {
        if owner_id.is_empty()
            || self.kt_asks.is_to_ask_again(owner_id)
            || Self::is_inflight(&mut self.kt_inflight, owner_id)
        {
            return None;
        }
        self.kt_inflight.insert(owner_id.to_string(), Instant::now());
        self.kt_asks.sent(owner_id, self.kt_checkpoint.as_ref());
        let from_tree_size = self
            .kt_checkpoint
            .as_ref()
            .filter(|c| c.tree_size > 0)
            .map(|c| c.tree_size);
        Some(E2eeClientOp::KtProof {
            owner_id: owner_id.to_string(),
            from_tree_size,
        })
    }

    /// Asks for one of the proofs the server had no time for, if it is time and someone still waits for it.
    fn ask_refused_again(&mut self, now: Instant, out: &mut E2eeStepOutcome) {
        let Some(owner_id) = self.kt_asks.to_ask_again(now) else {
            return;
        };
        let wanted = owner_id == self.owner_id
            || self
                .pending_devices_by_scope
                .values()
                .any(|p| p.devices.iter().any(|d| d.owner_id == owner_id))
            || self
                .pending_events_by_scope
                .values()
                .any(|g| g.waiting_owners.contains(&owner_id));
        if wanted {
            out.outbound_ops.extend(self.request_kt_proof(&owner_id));
        }
    }

    /// Generate initial `PublishDevice` (and `VaultGet` on Home) ops upon WebSocket `Welcome`,
    /// reconciling any in-flight commits via `Sync` instead of blindly rolling back local MLS state.
    pub fn on_connected(&mut self) -> Vec<E2eeClientOp> {
        self.inflight_fetch.clear();
        self.syncing_scopes.clear();
        self.synced_scopes.clear();
        self.last_sync_at.clear();
        self.kt_inflight.clear();
        self.kt_asks.clear();
        self.pending_devices_by_scope.clear();
        self.pending_events_by_scope.clear();
        self.vault_push_retries = 0;
        // Any in-flight keyring VaultPut on the previous dropped socket is no longer live; keep
        // `keyring_dirty` set so the fresh `VaultGet` response or `tick_timeouts` retries cleanly.
        self.keyring_push_inflight_at = None;
        let mut ops = Vec::new();
        if let Ok(kps) = self.client.generate_key_packages(KP_BATCH_SIZE) {
            // Persist generated KeyPackage private keys BEFORE publishing them to the server
            // so a restart never leaves peers Welcoming unreachable KeyPackages.
            match self.persist_local() {
                Ok(()) => {
                    self.persist_dirty = false;
                    ops.push(E2eeClientOp::PublishDevice {
                        device_id: self.client.device_id().to_string(),
                        identity_pub: self.client.identity_pub_b64(),
                        key_packages: kps,
                    });
                }
                Err(err) => {
                    self.persist_dirty = true;
                    eprintln!("[rooftop-e2ee] persist_local failed on connect; skipping PublishDevice: {err}");
                }
            }
        }
        if self.with_vault {
            self.vault_init_started_at = Some(Instant::now());
            self.vault_init_retries = 0;
            self.vault_init_failed = false;
            ops.push(E2eeClientOp::VaultGet);
        }
        // Reconcile any commit that was in-flight when the socket dropped via `Sync` before deciding
        // whether the server accepted it (commit_confirmed) or rejected/lost it (clear_pending_commit).
        let dev_id = self.client.device_id().to_string();
        for (scope, meta) in self.inflight_commit.iter_mut() {
            meta.reconciling = true;
            meta.reconcile_attempts = 0;
            meta.started_at = Instant::now();
            let after_epoch = if meta.is_bootstrap {
                -1
            } else {
                meta.expected_epoch as i64
            };
            self.syncing_scopes.insert(scope.clone(), Instant::now());
            ops.push(E2eeClientOp::Sync {
                scope: scope.clone(),
                target: meta.target.clone(),
                after_epoch,
                device_id: Some(dev_id.clone()),
            });
        }
        // Re-trigger FetchDevices for pending scopes that do not already have a commit reconciling.
        let pending_targets: Vec<(String, String)> = self
            .pending_sends
            .iter()
            .filter(|(s, _)| !self.inflight_commit.contains_key(*s))
            .filter_map(|(s, list)| list.first().map(|item| (s.clone(), item.target.clone())))
            .collect();
        for (scope, target) in pending_targets {
            self.inflight_fetch.insert(scope.clone(), Instant::now());
            ops.push(E2eeClientOp::FetchDevices { scope, target });
        }
        // Trigger Sync(-1) for any scopes whose persisted MLS state was dropped during restore.
        for scope in self.client.take_dropped_scopes() {
            let Some(target) = target_from_scope(&scope, &self.owner_id) else {
                continue;
            };
            if !self.syncing_scopes.contains_key(&scope) {
                self.syncing_scopes.insert(scope.clone(), Instant::now());
                ops.push(E2eeClientOp::Sync {
                    scope,
                    target,
                    after_epoch: -1,
                    device_id: Some(dev_id.clone()),
                });
            }
        }
        ops
    }

    /// Actively expire stalled FetchDevices / Commit operations past `INFLIGHT_OP_TTL`.
    /// For ambiguous timed-out commits, emits `Sync` first to confirm whether the server accepted the
    /// commit instead of blindly rolling back local MLS state and desynchronizing the conversation.
    pub fn tick_timeouts(&mut self) -> E2eeStepOutcome {
        let mut out = E2eeStepOutcome::default();
        let expired_fetches: Vec<String> = self
            .inflight_fetch
            .iter()
            .filter(|(_, at)| at.elapsed() >= INFLIGHT_OP_TTL)
            .map(|(s, _)| s.clone())
            .collect();
        for scope in expired_fetches {
            self.inflight_fetch.remove(&scope);
            self.fail_pending(
                &scope,
                "Délai dépassé lors de la synchronisation des clés E2EE.",
                &mut out,
            );
        }
        let dev_id = self.client.device_id().to_string();
        let mut reconcile_ops = Vec::new();
        let mut stalled_scopes = Vec::new();
        for (scope, meta) in self.inflight_commit.iter_mut() {
            if meta.started_at.elapsed() < INFLIGHT_OP_TTL {
                continue;
            }
            if meta.reconcile_attempts < 2 {
                meta.reconciling = true;
                meta.reconcile_attempts = meta.reconcile_attempts.saturating_add(1);
                meta.started_at = Instant::now();
                let after_epoch = if meta.is_bootstrap {
                    -1
                } else {
                    meta.expected_epoch as i64
                };
                self.syncing_scopes.insert(scope.clone(), Instant::now());
                reconcile_ops.push(E2eeClientOp::Sync {
                    scope: scope.clone(),
                    target: meta.target.clone(),
                    after_epoch,
                    device_id: Some(dev_id.clone()),
                });
            } else {
                // Still offline / unreachable: fail queued UI sends so the user gets feedback, but
                // KEEP `inflight_commit` with `reconciling = true` until `on_connected` / `SyncEvents`
                // authoritatively tells us whether the server accepted our commit (never desync locally!).
                meta.reconciling = true;
                meta.started_at = Instant::now();
                stalled_scopes.push(scope.clone());
            }
        }
        out.outbound_ops.extend(reconcile_ops);
        for scope in stalled_scopes {
            self.fail_pending(
                &scope,
                "Délai dépassé lors de la validation du groupe E2EE.",
                &mut out,
            );
        }
        // Retry stuck vault initialization on a live socket, then mark terminal failure so UI offers Retry.
        if self.with_vault
            && self.vault_state == NativeVaultState::Initializing
            && self
                .vault_init_started_at
                .is_some_and(|at| at.elapsed() >= INFLIGHT_OP_TTL)
        {
            if self.vault_init_retries < CAS_MAX_RETRIES {
                self.vault_init_retries = self.vault_init_retries.saturating_add(1);
                self.vault_init_started_at = Some(Instant::now());
                out.outbound_ops.push(E2eeClientOp::VaultGet);
            } else {
                self.vault_init_started_at = None;
                self.vault_init_failed = true;
                out.state_changed = true;
            }
        }
        // Retry dirty local state persistence if an earlier disk write failed transiently.
        if self.persist_dirty {
            if self.persist_local().is_ok() {
                self.persist_dirty = false;
            }
        }
        // Retry dirty or timed-out keyring vault pushes after cooldown; `keyring_dirty` stays true
        // until the server explicitly confirms our pushed keyring IV in `E2eeServerOp::Vault`.
        if self.with_vault
            && self.vault_state == NativeVaultState::Ready
            && self.keyring_dirty
            && self
                .keyring_push_inflight_at
                .is_none_or(|at| at.elapsed() >= INFLIGHT_OP_TTL)
            && self
                .last_keyring_retry_at
                .is_none_or(|at| at.elapsed() >= INFLIGHT_OP_TTL)
        {
            self.vault_push_retries = 0;
            self.last_keyring_retry_at = Some(Instant::now());
            if let Some(put_op) = self.build_keyring_vault_put() {
                out.outbound_ops.push(put_op);
            }
        }
        let expired_syncs: Vec<String> = self
            .syncing_scopes
            .iter()
            .filter(|(s, at)| {
                at.elapsed() >= INFLIGHT_OP_TTL
                    && self.pending_sends.contains_key(*s)
                    && !self.inflight_fetch.contains_key(*s)
                    && !self.inflight_commit.contains_key(*s)
            })
            .map(|(s, _)| s.clone())
            .collect();
        for scope in expired_syncs {
            self.syncing_scopes.remove(&scope);
            self.fail_pending(
                &scope,
                "Délai dépassé lors de la synchronisation des clés E2EE.",
                &mut out,
            );
        }
        let expired_kt_scopes: Vec<String> = self
            .pending_devices_by_scope
            .iter()
            .filter(|(_, p)| {
                p.received_at.elapsed() >= if p.proof_delayed { INFLIGHT_OP_TTL * 3 } else { INFLIGHT_OP_TTL }
            })
            .map(|(s, _)| s.clone())
            .collect();
        for scope in expired_kt_scopes {
            self.pending_devices_by_scope.remove(&scope);
            self.fail_pending(
                &scope,
                "Délai dépassé lors de la vérification Key Transparency.",
                &mut out,
            );
        }
        self.kt_inflight.retain(|_, at| at.elapsed() < INFLIGHT_OP_TTL);
        self.ask_refused_again(Instant::now(), &mut out);
        let syncs_before = self.syncing_scopes.len();
        self.syncing_scopes
            .retain(|_, at| at.elapsed() < INFLIGHT_OP_TTL);
        if self.syncing_scopes.len() != syncs_before {
            out.state_changed = true;
        }
        out
    }

    /// Number of queued outbound E2EE sends currently waiting in this manager (used on server switch).
    pub fn pending_send_count(&self) -> usize {
        self.pending_sends.values().map(|v| v.len()).sum()
    }

    /// True if an outbox message with `nonce` is already queued in `pending_sends` (prevents duplicate
    /// sends when `outbox.resend` runs on a same-server reconnect where this manager is retained).
    pub fn has_pending_nonce(&self, nonce: &str) -> bool {
        self.pending_sends.values().any(|list| {
            list.iter()
                .any(|item| item.nonce.as_deref() == Some(nonce))
        })
    }

    /// « Supprimer » on a line still waiting for its keys: its words and files never leave.
    pub fn drop_pending_nonce(&mut self, nonce: &str) {
        self.pending_sends.retain(|_, list| {
            list.retain(|item| item.nonce.as_deref() != Some(nonce));
            !list.is_empty()
        });
    }

    /// Drain all queued outbox nonces before discarding this manager on server/session switch so callers
    /// can transition those optimistic outbox entries to a terminal refused state cleanly.
    pub fn drain_pending_nonces(&mut self) -> Vec<String> {
        let mut nonces = Vec::new();
        for (_, items) in self.pending_sends.drain() {
            for item in items {
                if let Some(n) = item.nonce {
                    nonces.push(n);
                }
            }
        }
        nonces
    }

    fn is_inflight(map: &mut HashMap<String, Instant>, scope: &str) -> bool {
        if let Some(&at) = map.get(scope) {
            if at.elapsed() < INFLIGHT_OP_TTL {
                return true;
            }
            map.remove(scope);
        }
        false
    }

    /// Queue an outgoing message (or edit) for post-quantum X-Wing encryption.
    /// If the MLS group is already established and up to date, encrypts immediately;
    /// otherwise issues `FetchDevices` to bootstrap/sync and flushes once ready.
    pub fn enqueue_outbound(&mut self, item: PendingOutboundE2ee) -> E2eeStepOutcome {
        let mut out = E2eeStepOutcome::default();
        self.scope_targets
            .insert(item.scope.clone(), item.target.clone());
        let commit_inflight = self.inflight_commit.contains_key(&item.scope);
        let fetch_inflight = Self::is_inflight(&mut self.inflight_fetch, &item.scope);
        let rejoin_pending = self
            .rejoin_creds
            .get(&item.scope)
            .is_some_and(|s| !s.is_empty());
        let kt_waiting = self.pending_devices_by_scope.contains_key(&item.scope);
        if self.client.has_group(&item.scope)
            && !commit_inflight
            && !fetch_inflight
            && !rejoin_pending
            && !kt_waiting
        {
            if let Ok(env) = self.encrypt_payload(&item.scope, &item.text, &item.attachments, item.edit_msg_id, item.persona.as_ref()) {
                out.ready_sends.push(ReadyEncryptedSend {
                    target: item.target,
                    envelope: env,
                    file_ids: item.file_ids,
                    reply: item.reply,
                    quiet: item.quiet,
                    nonce: item.nonce,
                    edit_msg_id: item.edit_msg_id,
                });
                return out;
            }
        }
        let scope = item.scope.clone();
        let target = item.target.clone();
        self.pending_sends.entry(scope.clone()).or_default().push(item);
        if let Some(meta) = self.inflight_commit.get_mut(&scope) {
            // If an earlier commit stalled past retries, allow a new user send to immediately re-run
            // authoritative Sync reconciliation so the conversation is never stuck until reconnect.
            if meta.reconcile_attempts >= 2 && !Self::is_inflight(&mut self.syncing_scopes, &scope) {
                meta.reconciling = true;
                meta.reconcile_attempts = 0;
                meta.started_at = Instant::now();
                let after_epoch = if meta.is_bootstrap {
                    -1
                } else {
                    meta.expected_epoch as i64
                };
                self.syncing_scopes.insert(scope.clone(), Instant::now());
                out.outbound_ops.push(E2eeClientOp::Sync {
                    scope,
                    target,
                    after_epoch,
                    device_id: Some(self.client.device_id().to_string()),
                });
            }
        } else if !Self::is_inflight(&mut self.inflight_fetch, &scope) {
            self.inflight_fetch.insert(scope.clone(), Instant::now());
            out.outbound_ops.push(E2eeClientOp::FetchDevices { scope, target });
        }
        out
    }

    /// Process one incoming server `E2eeServerOp` and return any follow-up ops / flushed messages.
    pub fn handle_server_op(&mut self, op: E2eeServerOp) -> E2eeStepOutcome {
        let mut out = E2eeStepOutcome::default();
        match op {
            E2eeServerOp::DevicePublished {
                device_id,
                remaining_kps,
            } => {
                if remaining_kps < KP_REFILL_THRESHOLD {
                    if let Ok(kps) = self.client.generate_key_packages(KP_BATCH_SIZE) {
                        match self.persist_local() {
                            Ok(()) => {
                                self.persist_dirty = false;
                                out.outbound_ops.push(E2eeClientOp::PublishDevice {
                                    device_id: self.client.device_id().to_string(),
                                    identity_pub: self.client.identity_pub_b64(),
                                    key_packages: kps,
                                });
                            }
                            Err(err) => {
                                self.persist_dirty = true;
                                eprintln!("[rooftop-e2ee] persist_local failed before KP refill publish: {err}");
                            }
                        }
                    }
                }
                if device_id == self.client.device_id() {
                    self.self_published = true;
                    self.kt_expected_devices.insert(
                        self.owner_id.clone(),
                        vec![(
                            self.client.device_id().to_string(),
                            self.client.identity_pub_b64(),
                        )],
                    );
                    let owner = self.owner_id.clone();
                    if let Some(kt_op) = self.request_kt_proof(&owner) {
                        out.outbound_ops.push(kt_op);
                    }
                }
            }
            E2eeServerOp::KpLow { device_id, .. } => {
                let cooled_down = self
                    .last_kp_low_refill_at
                    .is_none_or(|at| at.elapsed() >= Duration::from_secs(5));
                if device_id == self.client.device_id() && cooled_down {
                    self.last_kp_low_refill_at = Some(Instant::now());
                    if let Ok(kps) = self.client.generate_key_packages(KP_BATCH_SIZE) {
                        match self.persist_local() {
                            Ok(()) => {
                                self.persist_dirty = false;
                                out.outbound_ops.push(E2eeClientOp::PublishDevice {
                                    device_id: self.client.device_id().to_string(),
                                    identity_pub: self.client.identity_pub_b64(),
                                    key_packages: kps,
                                });
                            }
                            Err(err) => {
                                self.persist_dirty = true;
                                eprintln!("[rooftop-e2ee] persist_local failed before kp_low refill publish: {err}");
                            }
                        }
                    }
                }
            }
            E2eeServerOp::Devices {
                scope,
                target,
                group_epoch,
                devices,
                events,
                ..
            } => {
                self.inflight_fetch.remove(&scope);
                self.scope_targets.insert(scope.clone(), target.clone());
                if self.inflight_commit.contains_key(&scope) {
                    // Never stage a second commit or flush messages at an unconfirmed epoch while
                    // an earlier commit for this scope is still awaiting confirmation/reconciliation.
                    return out;
                }
                // A proof already refused for being one too many is asked again later: these devices wait as long.
                let proof_delayed = devices.iter().any(|d| self.kt_asks.is_to_ask_again(&d.owner_id));
                let payload = PendingDevicesPayload {
                    target,
                    group_epoch,
                    devices,
                    events,
                    received_at: Instant::now(),
                    proof_delayed,
                };
                // Fail-closed Key Transparency gate: NEVER admit any peer KeyPackage or flush sends
                // before cryptographically verifying every owner's device keys in the KT Merkle log.
                if payload.devices.is_empty() || self.owners_verified_for_devices(&payload.devices) {
                    self.process_verified_devices(scope, payload, &mut out);
                } else {
                    let mut by_owner: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
                    for d in &payload.devices {
                        by_owner
                            .entry(d.owner_id.clone())
                            .or_default()
                            .push((d.device_id.clone(), d.identity_pub.clone()));
                    }
                    self.pending_devices_by_scope.insert(scope, payload);
                    for (owner, expected) in by_owner {
                        let already_ok = self.kt_status.get(&owner).is_some_and(|s| s.verified)
                            && self.kt_verified_keys.get(&owner).is_some_and(|devs| {
                                expected.iter().all(|(id, pk)| devs.get(id) == Some(pk))
                            });
                        if !already_ok {
                            self.kt_expected_devices.insert(owner.clone(), expected);
                            if let Some(kt_op) = self.request_kt_proof(&owner) {
                                out.outbound_ops.push(kt_op);
                            }
                        }
                    }
                }
            }
            E2eeServerOp::CommitAck { scope, target, epoch } => {
                // Only confirm if this ack matches our currently in-flight commit epoch (ignore stale late acks).
                let matches = self
                    .inflight_commit
                    .get(&scope)
                    .is_some_and(|m| m.expected_epoch.saturating_add(1) == epoch);
                if !matches {
                    return out;
                }
                let Some(meta) = self.inflight_commit.remove(&scope) else {
                    return out;
                };
                self.cas_retries.remove(&scope);
                if let Err(err) = self.client.commit_confirmed(&scope) {
                    eprintln!("[rooftop-e2ee] commit_confirmed failed ({scope}): {err}");
                    let _ = self.client.clear_pending_commit(&scope);
                    self.fail_pending(
                        &scope,
                        "Échec de confirmation d'époque E2EE.",
                        &mut out,
                    );
                    out.state_changed = true;
                    return out;
                }
                self.decrypt_cache.clear();
                self.persist_local_tracked("commit_ack");
                if let Some(put_op) = self.build_keyring_vault_put() {
                    out.outbound_ops.push(put_op);
                } else if self.with_vault {
                    self.keyring_dirty = true;
                }
                // If we just evicted a lagging leaf for compaction rejoin, immediately trigger one
                // follow-up FetchDevices so it gets re-added with a fresh Welcome at the new epoch.
                // Brand-new devices added in a single commit do not need a follow-up round-trip.
                let had_rejoin = self.rejoin_creds.get(&scope).is_some_and(|s| !s.is_empty());
                if meta.needs_rejoin_readd
                    && had_rejoin
                    && !Self::is_inflight(&mut self.inflight_fetch, &scope)
                {
                    self.inflight_fetch.insert(scope.clone(), Instant::now());
                    out.outbound_ops.push(E2eeClientOp::FetchDevices {
                        scope: scope.clone(),
                        target: target.clone(),
                    });
                }
                self.flush_encrypted(&scope, &target, &mut out);
                out.state_changed = true;
            }
            E2eeServerOp::CasConflict {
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
                // Only drop unconfirmed local epoch-0 bootstrap state; if a peer's epoch-1 Welcome
                // already arrived before this CasConflict and joined a real server epoch (>= 1),
                // dropping it would destroy the group after its one-time KeyPackage was consumed!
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
                    let entry = self.cas_retries.entry(scope.clone()).or_insert(0);
                    *entry = entry.saturating_add(1);
                    *entry
                };
                if retries < CAS_MAX_RETRIES {
                    if !Self::is_inflight(&mut self.inflight_fetch, &scope) {
                        self.inflight_fetch.insert(scope.clone(), Instant::now());
                        out.outbound_ops
                            .push(E2eeClientOp::FetchDevices { scope, target });
                    }
                } else {
                    self.cas_retries.remove(&scope);
                    self.fail_pending(&scope, "E2EE CAS conflict retry limit reached", &mut out);
                }
            }
            E2eeServerOp::Commit {
                scope,
                target,
                epoch,
                sender_owner,
                sender_device,
                commit,
            } => {
                if sender_owner == self.owner_id && sender_device == self.device_id() {
                    return out;
                }
                let ev = E2eeMlsStoredEvent {
                    id: 0,
                    scope: scope.clone(),
                    epoch,
                    kind: "commit".into(),
                    sender_owner,
                    sender_device,
                    payload: commit,
                    created_at: 0,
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
            E2eeServerOp::Welcome {
                scope,
                target,
                epoch,
                sender_owner,
                sender_device,
                welcome,
                target_credential,
            } => {
                if target_credential != self.client.own_credential() {
                    return out;
                }
                let ev = E2eeMlsStoredEvent {
                    id: 0,
                    scope: scope.clone(),
                    epoch,
                    kind: "welcome".into(),
                    sender_owner,
                    sender_device,
                    payload: welcome,
                    created_at: 0,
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
            E2eeServerOp::SyncEvents {
                scope,
                target,
                events,
                has_more,
                epoch_gap,
                ..
            } => {
                self.syncing_scopes.remove(&scope);
                self.scope_targets.insert(scope.clone(), target.clone());
                if let Some(meta) = self.inflight_commit.get(&scope) {
                    if !meta.reconciling {
                        // Older SyncEvents reply from before this commit was staged: never roll back
                        // our in-flight commit prematurely (CommitAck/CasConflict will settle it).
                        return out;
                    }
                }
                if let Some(meta) = self.inflight_commit.remove(&scope) {
                    let target_epoch = meta.expected_epoch + 1;
                    let our_commit_landed = events.iter().any(|ev| {
                        ev.kind == "commit"
                            && ev.epoch == target_epoch
                            && ev.sender_owner == self.owner_id
                            && ev.sender_device == self.device_id()
                    });
                    if our_commit_landed {
                        let _ = self.client.commit_confirmed(&scope);
                        self.cas_retries.remove(&scope);
                        if epoch_gap {
                            // History compacted past this epoch: drop stale group and fail queued sends cleanly
                            // instead of leaving pending sends stuck without a terminal state.
                            self.client.drop_group_state(&scope);
                            self.decrypt_cache.clear();
                            self.persist_local_tracked("sync_commit_landed_gap");
                            self.fail_pending(
                                &scope,
                                "Historique de clés compacté — réessaie après resynchronisation.",
                                &mut out,
                            );
                            out.state_changed = true;
                            return out;
                        }
                        let before_later = self.client.snapshot(&scope).ok().map(|s| s.epoch);
                        let later: Vec<E2eeMlsStoredEvent> = events
                            .into_iter()
                            .filter(|ev| ev.epoch > target_epoch)
                            .collect();
                        let has_pending_sends = self.pending_sends.contains_key(&scope);
                        self.apply_events(&scope, &target, &later, has_pending_sends, None, &mut out);
                        self.decrypt_cache.clear();
                        self.persist_local_tracked("sync_commit_landed");
                        if let Some(put_op) = self.build_keyring_vault_put() {
                            out.outbound_ops.push(put_op);
                        } else if self.with_vault {
                            self.keyring_dirty = true;
                        }
                        let after_later = self.client.snapshot(&scope).ok().map(|s| s.epoch);
                        if has_more
                            && after_later.is_some_and(|ae| before_later.is_none_or(|be| ae > be))
                        {
                            // More commits remain on server: paginate via Sync BEFORE flushing queued sends
                            // so outgoing messages are encrypted at the latest epoch.
                            if let Some(ep) = after_later {
                                self.syncing_scopes.insert(scope.clone(), Instant::now());
                                out.outbound_ops.push(E2eeClientOp::Sync {
                                    scope,
                                    target,
                                    after_epoch: ep as i64,
                                    device_id: Some(self.device_id().to_string()),
                                });
                            }
                        } else {
                            self.synced_scopes.insert(scope.clone());
                            if !self.pending_events_by_scope.contains_key(&scope) {
                                self.flush_encrypted(&scope, &target, &mut out);
                            }
                        }
                        out.state_changed = true;
                    } else {
                        // Server definitively did not accept our commit: safe to roll back & apply server stream.
                        let _ = self.client.clear_pending_commit(&scope);
                        if (meta.is_bootstrap
                            && self
                                .client
                                .snapshot(&scope)
                                .ok()
                                .is_none_or(|s| s.epoch == 0))
                            || epoch_gap
                        {
                            self.client.drop_group_state(&scope);
                        }
                        let has_pending_sends = self.pending_sends.contains_key(&scope);
                        if self.apply_events(&scope, &target, &events, has_pending_sends, None, &mut out) {
                            if let Some(put_op) = self.build_keyring_vault_put() {
                                out.outbound_ops.push(put_op);
                            } else if self.with_vault {
                                self.keyring_dirty = true;
                            }
                            out.state_changed = true;
                        }
                        if !has_more && self.synced_scopes.insert(scope.clone()) {
                            out.state_changed = true;
                        }
                        if self.pending_sends.contains_key(&scope)
                            && !self.pending_events_by_scope.contains_key(&scope)
                            && !Self::is_inflight(&mut self.inflight_fetch, &scope)
                        {
                            self.inflight_fetch.insert(scope.clone(), Instant::now());
                            out.outbound_ops
                                .push(E2eeClientOp::FetchDevices { scope, target });
                        }
                    }
                    return out;
                }
                if epoch_gap {
                    // Compaction advanced past our local epoch: drop stale local group so the
                    // server-triggered Welcome from an active peer can join cleanly.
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
                let after_epoch = self.client.snapshot(&scope).ok().map(|s| s.epoch);
                if has_more && after_epoch.is_some_and(|ae| before_epoch.is_none_or(|be| ae > be)) {
                    if let Some(ep) = after_epoch {
                        self.syncing_scopes.insert(scope.clone(), Instant::now());
                        out.outbound_ops.push(E2eeClientOp::Sync {
                            scope,
                            target,
                            after_epoch: ep as i64,
                            device_id: Some(self.device_id().to_string()),
                        });
                    }
                } else {
                    if self.synced_scopes.insert(scope.clone()) {
                        out.state_changed = true;
                    }
                    if self.pending_sends.contains_key(&scope)
                        && !self.inflight_commit.contains_key(&scope)
                        && !self.pending_events_by_scope.contains_key(&scope)
                    {
                        // Paginated Sync finished: flush queued sends at the synced epoch, or request devices
                        // if we still lack an active group (never leave pending sends stranded).
                        if self.client.has_group(&scope) {
                            self.flush_encrypted(&scope, &target, &mut out);
                        } else if !Self::is_inflight(&mut self.inflight_fetch, &scope) {
                            self.inflight_fetch.insert(scope.clone(), Instant::now());
                            out.outbound_ops
                                .push(E2eeClientOp::FetchDevices { scope, target });
                        }
                    }
                }
            }
            E2eeServerOp::Vault { vault } => {
                self.vault_push_retries = 0;
                self.remote_vault = vault.clone();
                if self.with_vault {
                    match vault {
                        None => {
                            // First device ever: auto-generate 256-bit Recovery Key and push initial vault.
                            // Wait for server `Vault { Some(v) }` confirmation before marking Ready so two
                            // racing fresh devices never both claim Ready with an unpersisted Recovery Key.
                            if let Ok(formatted) = generate_recovery_key() {
                                if let (Ok(rec_bytes), Ok(amk)) = (
                                    parse_recovery_key(&formatted),
                                    decode_amk(&self.amk_b64),
                                ) {
                                    if let Ok(wrapped) = wrap_amk(
                                        &self.origin,
                                        &self.owner_id,
                                        VaultKeyMode::Recovery,
                                        rec_bytes.as_slice(),
                                        &amk,
                                    ) {
                                        self.recovery_key = Some(formatted);
                                        let wrapped_blob = from_crypto_blob(wrapped);
                                        self.pending_recovery_wrap = Some(wrapped_blob.clone());
                                        self.vault_init_started_at = Some(Instant::now());
                                        let keyring = self.seal_keyring();
                                        out.outbound_ops.push(E2eeClientOp::VaultPut {
                                            expected_version: 0,
                                            prf_cred_id: None,
                                            wrapped_by_prf: None,
                                            wrapped_by_recovery: Some(Some(wrapped_blob)),
                                            keyring: keyring.map(Some),
                                        });
                                        self.persist_local_tracked("vault_init");
                                    }
                                }
                            }
                        }
                        Some(v) => {
                            let has_remote_wrap =
                                v.wrapped_by_recovery.is_some() || v.wrapped_by_prf.is_some();
                            // If this device just created version 1 using its own recovery_key, verify
                            // our AMK unwraps the confirmed server vault cleanly.
                            let matches_own_amk = decode_amk(&self.amk_b64).ok().is_some_and(|amk| {
                                if let Some(ref kr) = v.keyring {
                                    open_vault_blob(
                                        &self.origin,
                                        &self.owner_id,
                                        "keyring-v1",
                                        &amk,
                                        &to_crypto_blob(kr),
                                    )
                                    .is_ok()
                                } else if let (Some(rk), Some(wrapped)) =
                                    (&self.recovery_key, &v.wrapped_by_recovery)
                                {
                                    parse_recovery_key(rk)
                                        .ok()
                                        .and_then(|rec| {
                                            unwrap_amk(
                                                &self.origin,
                                                &self.owner_id,
                                                VaultKeyMode::Recovery,
                                                rec.as_slice(),
                                                &to_crypto_blob(wrapped),
                                            )
                                            .ok()
                                        })
                                        .is_some_and(|unwrapped| *unwrapped == amk)
                                } else {
                                    false
                                }
                            });
                            if matches_own_amk {
                                if let (Some(kr), Ok(amk)) = (&v.keyring, decode_amk(&self.amk_b64)) {
                                    if let Ok(raw) = open_vault_blob(
                                        &self.origin,
                                        &self.owner_id,
                                        "keyring-v1",
                                        &amk,
                                        &to_crypto_blob(kr),
                                    ) {
                                        if let Ok(s) = std::str::from_utf8(&raw) {
                                            let _ = self.client.merge_keyring_json(s);
                                            self.decrypt_cache.clear();
                                        }
                                    }
                                }
                                self.vault_state = NativeVaultState::Ready;
                                self.vault_unlocked = true;
                                self.fresh_device = false;
                                self.vault_init_started_at = None;
                                self.vault_init_retries = 0;
                                self.vault_init_failed = false;
                                if v.wrapped_by_recovery.is_some() {
                                    self.pending_recovery_wrap = None;
                                }
                                // Only clear `keyring_dirty` once the server confirms our exact pushed keyring IV;
                                // otherwise push (or retry after reconnect) any pending epochs.
                                let confirmed_keyring = self
                                    .keyring_push_expected_iv
                                    .as_deref()
                                    .is_some_and(|exp| {
                                        v.keyring.as_ref().map(|k| k.iv_b64.as_str()) == Some(exp)
                                    });
                                if confirmed_keyring {
                                    self.keyring_dirty = false;
                                    self.keyring_push_inflight_at = None;
                                    self.keyring_push_expected_iv = None;
                                } else if self.keyring_dirty
                                    && self
                                        .keyring_push_inflight_at
                                        .is_none_or(|at| at.elapsed() >= INFLIGHT_OP_TTL)
                                {
                                    if let Some(put_op) = self.build_keyring_vault_put() {
                                        out.outbound_ops.push(put_op);
                                    }
                                }
                                self.persist_local_tracked("vault_confirm");
                            } else if has_remote_wrap {
                                // Remote vault was created or rotated under a different AMK: ALWAYS lock,
                                // even if `vault_unlocked` was previously true, so our stale AMK can never
                                // overwrite the remote keyring with ciphertext the recovery wrap cannot open.
                                self.recovery_key = None;
                                self.pending_recovery_wrap = None;
                                self.vault_state = NativeVaultState::Locked;
                                self.vault_unlocked = false;
                                self.vault_init_started_at = None;
                                self.vault_init_failed = false;
                                self.keyring_push_inflight_at = None;
                                self.keyring_push_expected_iv = None;
                                self.persist_local_tracked("vault_lock");
                            } else if self.vault_unlocked {
                                self.vault_state = NativeVaultState::Ready;
                                self.vault_init_started_at = None;
                                self.vault_init_failed = false;
                                if self.keyring_dirty
                                    && self
                                        .keyring_push_inflight_at
                                        .is_none_or(|at| at.elapsed() >= INFLIGHT_OP_TTL)
                                {
                                    if let Some(put_op) = self.build_keyring_vault_put() {
                                        out.outbound_ops.push(put_op);
                                    }
                                }
                            } else {
                                self.pending_recovery_wrap = None;
                                self.vault_state = NativeVaultState::Locked;
                                self.vault_init_started_at = None;
                                self.vault_init_failed = false;
                            }
                        }
                    }
                    out.state_changed = true;
                }
            }
            E2eeServerOp::VaultConflict { vault } => {
                self.remote_vault = Some(vault.clone());
                if let (Some(kr), Ok(amk)) = (&vault.keyring, decode_amk(&self.amk_b64)) {
                    match open_vault_blob(
                        &self.origin,
                        &self.owner_id,
                        "keyring-v1",
                        &amk,
                        &to_crypto_blob(kr),
                    ) {
                        Ok(raw) => {
                            if let Ok(s) = std::str::from_utf8(&raw) {
                                let _ = self.client.merge_keyring_json(s);
                            }
                            if self.vault_push_retries < CAS_MAX_RETRIES {
                                self.vault_push_retries += 1;
                                if let Some(pending_rec) = self.pending_recovery_wrap.clone() {
                                    out.outbound_ops.push(E2eeClientOp::VaultPut {
                                        expected_version: vault.version,
                                        prf_cred_id: None,
                                        wrapped_by_prf: None,
                                        wrapped_by_recovery: Some(Some(pending_rec)),
                                        keyring: self.seal_keyring().map(Some),
                                    });
                                } else if let Some(put_op) = self.build_keyring_vault_put() {
                                    out.outbound_ops.push(put_op);
                                } else if self.with_vault {
                                    self.keyring_dirty = true;
                                    self.last_keyring_retry_at = Some(Instant::now());
                                }
                            } else {
                                // Back off and retry via `tick_timeouts` / reconnect instead of dropping epoch backup.
                                self.keyring_dirty = true;
                                self.last_keyring_retry_at = Some(Instant::now());
                            }
                        }
                        Err(_) => {
                            // Another device won initial vault creation with a different AMK:
                            // discard our unpersisted local recovery key AND pending wrap, and lock cleanly!
                            self.recovery_key = None;
                            self.pending_recovery_wrap = None;
                            self.vault_state = NativeVaultState::Locked;
                            self.vault_unlocked = false;
                            self.persist_local_tracked("vault_conflict_lock");
                            out.state_changed = true;
                        }
                    }
                } else if vault.wrapped_by_recovery.is_some() || vault.wrapped_by_prf.is_some() {
                    self.recovery_key = None;
                    self.pending_recovery_wrap = None;
                    self.vault_state = NativeVaultState::Locked;
                    self.vault_unlocked = false;
                    self.persist_local_tracked("vault_conflict_lock_no_kr");
                    out.state_changed = true;
                }
            }
            E2eeServerOp::E2eeError {
                code,
                detail,
                scope,
                op_name,
            } => {
                let msg = detail
                    .as_deref()
                    .map(|d| format!("E2EE ({code}): {d}"))
                    .unwrap_or_else(|| format!("E2EE ({code})"));
                if let Some(err_scope) = scope {
                    self.inflight_fetch.remove(&err_scope);
                    if self.syncing_scopes.remove(&err_scope).is_some() {
                        out.state_changed = true;
                    }
                    if let Some(meta) = self.inflight_commit.remove(&err_scope) {
                        if op_name.as_deref() == Some("commit") {
                            let _ = self.client.clear_pending_commit(&err_scope);
                            if meta.is_bootstrap
                                && self
                                    .client
                                    .snapshot(&err_scope)
                                    .ok()
                                    .is_none_or(|s| s.epoch == 0)
                            {
                                self.client.drop_group_state(&err_scope);
                            }
                        } else {
                            // Unrelated error on this scope while commit is in flight: keep commit intact to reconcile.
                            self.inflight_commit.insert(err_scope.clone(), meta);
                        }
                    }
                    self.fail_pending(&err_scope, &msg, &mut out);
                } else if matches!(
                    op_name.as_deref(),
                    Some("vault_get" | "vault_put" | "publish_device" | "revoke_device")
                ) {
                    // Vault or device-level error: never disrupt in-flight conversation scopes,
                    // surface terminal vault init failure cleanly, and schedule retry if a Ready keyring push failed.
                    if matches!(op_name.as_deref(), Some("vault_get" | "vault_put"))
                        && self.vault_state == NativeVaultState::Initializing
                    {
                        self.vault_init_started_at = None;
                        self.vault_init_failed = true;
                        out.state_changed = true;
                    } else if op_name.as_deref() == Some("vault_put")
                        && self.vault_state == NativeVaultState::Ready
                    {
                        self.keyring_dirty = true;
                        self.keyring_push_inflight_at = None;
                        self.last_keyring_retry_at = Some(Instant::now());
                    }
                } else if op_name.as_deref() == Some("kt_proof") && code == "rate_limited" {
                    // Too many questions at once says nothing of the account: neither refused nor accepted. What waits
                    // keeps waiting, a while longer, and `tick_timeouts` asks again.
                    if let Some(owner_id) = self.kt_asks.too_many(Instant::now()) {
                        self.kt_inflight.remove(&owner_id);
                        for payload in self.pending_devices_by_scope.values_mut() {
                            payload.proof_delayed |= payload.devices.iter().any(|d| d.owner_id == owner_id);
                        }
                    }
                } else if op_name.as_deref() == Some("kt_proof") {
                    // Fail closed on KT refusal: mark inflight KT owners mismatched, alert loudly,
                    // and fail any pending device bundles waiting for KT verification.
                    let failed_owners: Vec<String> = self.kt_inflight.drain().map(|(o, _)| o).collect();
                    let prev_size = self.kt_checkpoint.as_ref().map(|c| c.tree_size).unwrap_or(0);
                    for owner in &failed_owners {
                        self.kt_verified_keys.remove(owner);
                        self.kt_status.insert(
                            owner.clone(),
                            NativeKtStatus {
                                verified: false,
                                tree_size: prev_size,
                                consistency_verified: false,
                                device_count: 0,
                                mismatch: Some(msg.clone()),
                            },
                        );
                        out.kt_alerts.push((owner.clone(), KtAlertCode::ProofRefused, msg.clone()));
                    }
                    let mut blocked_scopes: HashSet<String> =
                        self.pending_devices_by_scope.drain().map(|(s, _)| s).collect();
                    blocked_scopes.extend(self.pending_events_by_scope.drain().map(|(s, _)| s));
                    for s in blocked_scopes {
                        self.fail_pending(&s, &msg, &mut out);
                    }
                    out.state_changed = true;
                } else if op_name.as_deref() == Some("fetch_devices") {
                    // Only attribute an unscoped fetch error when exactly one scope is in flight,
                    // avoiding cross-scope blast radius across concurrent conversations.
                    if self.inflight_fetch.len() == 1 {
                        let fetch_scopes: Vec<String> =
                            self.inflight_fetch.drain().map(|(s, _)| s).collect();
                        for s in fetch_scopes {
                            self.fail_pending(&s, &msg, &mut out);
                        }
                    }
                }
            }
            E2eeServerOp::RejoinRequested {
                scope,
                target,
                owner_id,
                device_id,
            } => {
                if owner_id == self.owner_id && device_id == self.device_id() {
                    return out;
                }
                if self.client.has_group(&scope) {
                    self.scope_targets.insert(scope.clone(), target.clone());
                    let cred = encode_device_credential(&owner_id, &device_id);
                    self.rejoin_creds
                        .entry(scope.clone())
                        .or_default()
                        .insert(cred);
                    if !self.inflight_commit.contains_key(&scope)
                        && !Self::is_inflight(&mut self.inflight_fetch, &scope)
                    {
                        self.inflight_fetch.insert(scope.clone(), Instant::now());
                        out.outbound_ops
                            .push(E2eeClientOp::FetchDevices { scope, target });
                    }
                }
            }
            E2eeServerOp::DeviceRevoked {
                owner_id,
                device_id,
                scope,
            } => {
                // Scan EVERY active persisted group loaded in `self.client` (not only `scope_targets`
                // populated during the current session) so revocations immediately evict stolen devices
                // even right after restart or in quiet conversations.
                let affected: Vec<(String, String)> = if let Some(s) = scope {
                    if self.client.has_group(&s) {
                        self.scope_targets
                            .get(&s)
                            .cloned()
                            .or_else(|| target_from_scope(&s, &self.owner_id))
                            .map(|t| vec![(s, t)])
                            .unwrap_or_default()
                    } else {
                        Vec::new()
                    }
                } else {
                    let prefix = format!("{}:{owner_id}:", owner_id.len());
                    let exact = encode_device_credential(&owner_id, &device_id);
                    self.client
                        .group_scopes()
                        .into_iter()
                        .filter(|s| {
                            self.client.snapshot(s).ok().is_some_and(|snap| {
                                snap.devices.iter().any(|d| {
                                    if device_id == "*" {
                                        d.credential.starts_with(&prefix)
                                    } else {
                                        d.credential == exact
                                    }
                                })
                            })
                        })
                        .filter_map(|s| {
                            let t = self
                                .scope_targets
                                .get(&s)
                                .cloned()
                                .or_else(|| target_from_scope(&s, &self.owner_id))?;
                            Some((s, t))
                        })
                        .collect()
                };
                for (s, t) in affected {
                    self.scope_targets.insert(s.clone(), t.clone());
                    self.mark_revoked(&s, &owner_id, &device_id);
                    if !self.inflight_commit.contains_key(&s)
                        && !Self::is_inflight(&mut self.inflight_fetch, &s)
                    {
                        self.inflight_fetch.insert(s.clone(), Instant::now());
                        out.outbound_ops
                            .push(E2eeClientOp::FetchDevices { scope: s, target: t });
                    }
                }
            }
            E2eeServerOp::KtProof {
                owner_id,
                sth,
                from_tree_size,
                consistency_proof,
                leaves,
            } => {
                self.kt_inflight.remove(&owner_id);
                let bundle = rooftop_crypto::kt::KtProofBundle {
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
                    Ok(None) => out.outbound_ops.extend(self.request_kt_proof(&owner_id)),
                    Ok(Some(verified)) => {
                        let mut mismatch_reason: Option<String> = None;
                        let mut mismatch_code = KtAlertCode::Mismatch;
                        let expected = self.kt_expected_devices.remove(&owner_id);
                        if let Some(expected) = &expected {
                            for (dev_id, pub_b64) in expected {
                                match verified.active_devices.get(dev_id) {
                                    Some(committed) if committed == pub_b64 => {}
                                    _ => {
                                        mismatch_reason = Some(format!(
                                            "device {dev_id} key not committed in Key Transparency log"
                                        ));
                                        break;
                                    }
                                }
                            }
                        }
                        let mut outdated = Vec::new();
                        if mismatch_reason.is_none() {
                            match self.audit_active_groups_against_kt(
                                &owner_id,
                                &verified.active_devices,
                                &bundle.leaves,
                            ) {
                                Ok(found) => outdated = found,
                                Err(reason) => mismatch_reason = Some(reason),
                            }
                        }
                        // The answer may have crossed our publication, or that one was lost: publish and ask once more,
                        // in that order. What waits for this account keeps waiting. An answer to what was asked before
                        // that says nothing more.
                        let publish = !self.self_asked_again;
                        if mismatch_reason.is_none()
                            && owner_id == self.owner_id
                            && !(self.self_published || self.self_checked)
                            && (publish || ask.is_some_and(|ask| ask.before_publishing_again))
                            && devices_before(&bundle.leaves, self.device_id()).is_none()
                        {
                            self.self_asked_again = true;
                            if publish {
                                self.kt_asks.publishing_again(&owner_id);
                            }
                            if let Some(expected) = expected {
                                self.kt_expected_devices.insert(owner_id.clone(), expected);
                            }
                            if let Some(Ok(kps)) =
                                publish.then(|| self.client.generate_key_packages(KP_BATCH_SIZE))
                            {
                                match self.persist_local() {
                                    Ok(()) => {
                                        self.persist_dirty = false;
                                        out.outbound_ops.push(E2eeClientOp::PublishDevice {
                                            device_id: self.client.device_id().to_string(),
                                            identity_pub: self.client.identity_pub_b64(),
                                            key_packages: kps,
                                        });
                                    }
                                    Err(err) => {
                                        self.persist_dirty = true;
                                        eprintln!("[rooftop-e2ee] persist_local failed before publishing again: {err}");
                                    }
                                }
                            }
                            out.outbound_ops.extend(self.request_kt_proof(&owner_id));
                            return out;
                        }
                        // Self-monitoring: detect any unexpected extra device added to our own account in KT.
                        if mismatch_reason.is_none() && owner_id == self.owner_id {
                            match self.check_own_devices(&bundle.leaves, &verified.active_devices) {
                                Ok(alerts) => out.kt_alerts.extend(
                                    alerts.into_iter().map(|(code, reason)| (owner_id.clone(), code, reason)),
                                ),
                                Err((code, reason)) => {
                                    mismatch_code = code;
                                    mismatch_reason = Some(reason);
                                }
                            }
                        }
                        if let Some(reason) = mismatch_reason {
                            self.kt_verified_keys.remove(&owner_id);
                            self.kt_status.insert(
                                owner_id.clone(),
                                NativeKtStatus {
                                    verified: false,
                                    tree_size: verified.checkpoint.tree_size,
                                    consistency_verified: verified.consistency_verified,
                                    device_count: verified.active_devices.len(),
                                    mismatch: Some(reason.clone()),
                                },
                            );
                            out.kt_alerts.push((owner_id.clone(), mismatch_code, reason.clone()));
                            let mut blocked: HashSet<String> = self
                                .pending_devices_by_scope
                                .iter()
                                .filter(|(_, p)| p.devices.iter().any(|d| d.owner_id == owner_id))
                                .map(|(s, _)| s.clone())
                                .collect();
                            for (s, g) in &self.pending_events_by_scope {
                                if g.waiting_owners.contains(&owner_id) {
                                    blocked.insert(s.clone());
                                }
                            }
                            for s in blocked {
                                self.pending_devices_by_scope.remove(&s);
                                self.pending_events_by_scope.remove(&s);
                                self.fail_pending(&s, KT_BLOCKED, &mut out);
                            }
                        } else {
                            let tree_size = verified.checkpoint.tree_size;
                            self.kt_checkpoint = Some(verified.checkpoint);
                            self.kt_verified_keys
                                .insert(owner_id.clone(), verified.active_devices.clone());
                            self.kt_status.insert(
                                owner_id.clone(),
                                NativeKtStatus {
                                    verified: true,
                                    tree_size,
                                    consistency_verified: verified.consistency_verified,
                                    device_count: verified.active_devices.len(),
                                    mismatch: None,
                                },
                            );
                            self.persist_local_tracked("kt_checkpoint");
                            // Before anything that waited is replayed: a message may leave then.
                            self.take_out_outdated(outdated, &mut out);
                            // 1. Replay any deferred Welcomes/Commits awaiting this owner's KT proof FIRST
                            //    so subsequent device sync sees the joined group cleanly.
                            let ready_event_scopes: Vec<String> = self
                                .pending_events_by_scope
                                .iter_mut()
                                .filter_map(|(s, gate)| {
                                    if gate.waiting_owners.remove(&owner_id) {
                                        gate.retried_owners.insert(owner_id.clone());
                                    }
                                    gate.waiting_owners.is_empty().then(|| s.clone())
                                })
                                .collect();
                            for s in ready_event_scopes {
                                if let Some(gate) = self.pending_events_by_scope.remove(&s) {
                                    let changed = self.apply_events(
                                        &s,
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
                                            && !self.pending_events_by_scope.contains_key(&s)
                                            && self.client.has_group(&s)
                                        {
                                            self.flush_encrypted(&s, &gate.target, &mut out);
                                        }
                                    }
                                }
                            }
                            // 2. Unblock any pending `Devices` payloads whose owners are now all KT-verified!
                            let ready_scopes: Vec<String> = self
                                .pending_devices_by_scope
                                .iter()
                                .filter(|(_, p)| self.owners_verified_for_devices(&p.devices))
                                .map(|(s, _)| s.clone())
                                .collect();
                            for s in ready_scopes {
                                if let Some(payload) = self.pending_devices_by_scope.remove(&s) {
                                    self.process_verified_devices(s, payload, &mut out);
                                }
                            }
                        }
                        out.state_changed = true;
                    }
                    Err(err) => {
                        let reason = err.to_string();
                        let prev_size = self
                            .kt_checkpoint
                            .as_ref()
                            .map(|c| c.tree_size)
                            .unwrap_or(0);
                        self.kt_verified_keys.remove(&owner_id);
                        self.kt_status.insert(
                            owner_id.clone(),
                            NativeKtStatus {
                                verified: false,
                                tree_size: prev_size,
                                consistency_verified: false,
                                device_count: 0,
                                mismatch: Some(reason.clone()),
                            },
                        );
                        out.kt_alerts.push((owner_id.clone(), KtAlertCode::Mismatch, reason.clone()));
                        let mut blocked: HashSet<String> = self
                            .pending_devices_by_scope
                            .iter()
                            .filter(|(_, p)| p.devices.iter().any(|d| d.owner_id == owner_id))
                            .map(|(s, _)| s.clone())
                            .collect();
                        for (s, g) in &self.pending_events_by_scope {
                            if g.waiting_owners.contains(&owner_id) {
                                blocked.insert(s.clone());
                            }
                        }
                        for s in blocked {
                            self.pending_devices_by_scope.remove(&s);
                            self.pending_events_by_scope.remove(&s);
                            self.fail_pending(&s, KT_BLOCKED, &mut out);
                        }
                        out.state_changed = true;
                    }
                }
            }
            E2eeServerOp::Unknown => {}
        }
        out
    }

    /// Decrypt one E2EE message envelope synchronously (historical/cached mode).
    #[allow(clippy::too_many_arguments)]
    pub fn decrypt_envelope(
        &mut self,
        scope: &str,
        target: &str,
        sender_owner: &str,
        envelope: &EncryptedMessageEnvelope,
        msg_id: u64,
        sender_name: &str,
        at: u64,
    ) -> (Option<E2eeDecryptedMessage>, Option<E2eeClientOp>) {
        self.decrypt_envelope_with_mode(
            scope,
            target,
            sender_owner,
            envelope,
            msg_id,
            sender_name,
            at,
            false,
            false,
        )
    }

    /// Decrypt one E2EE message envelope with explicit live-revocation (`is_live`), anti-replay,
    /// and anti-edit-swap (`is_edit`) enforcement.
    #[allow(clippy::too_many_arguments)]
    pub fn decrypt_envelope_with_mode(
        &mut self,
        scope: &str,
        target: &str,
        sender_owner: &str,
        envelope: &EncryptedMessageEnvelope,
        msg_id: u64,
        sender_name: &str,
        at: u64,
        is_live: bool,
        is_edit: bool,
    ) -> (Option<E2eeDecryptedMessage>, Option<E2eeClientOp>) {
        let replay_key = format!(
            "{scope}:{}:{}:{}",
            envelope.epoch, envelope.sender_device, envelope.iv_b64
        );
        if let Some(&bound_id) = self.seen_envelope_msg_ids.get(&replay_key) {
            if bound_id != msg_id {
                return (None, None);
            }
        }
        let cache_key = format!(
            "{scope}:{sender_owner}:{msg_id}:{}:{}:{}",
            if is_edit { "e" } else { "n" },
            envelope.epoch,
            envelope.iv_b64
        );
        if let Some(hit) = self.decrypt_cache.get(&cache_key).cloned() {
            for att in &hit.attachments {
                let att_key = format!("{scope}:{}", att.id);
                self.attachment_descriptors.entry(att_key).or_insert_with(|| att.clone());
            }
            return (Some(hit), None);
        }
        let crypto_env = to_crypto_env(envelope);
        let dec_res = if is_live {
            self.client
                .decrypt_message_live(scope, sender_owner, &crypto_env)
        } else {
            self.client
                .decrypt_message(scope, sender_owner, &crypto_env)
        };
        match dec_res {
            Ok(plain_json) => {
                if let Ok(parsed) = serde_json::from_str::<E2eeDecryptedMessage>(&plain_json) {
                    // Anti-edit-swap:
                    // - A live edit event (`is_live && is_edit`) MUST carry `edit_msg_id == Some(msg_id)`.
                    // - A brand-new live message (`is_live && !is_edit`) MUST NOT carry `edit_msg_id`.
                    // - Historical scrollback (`!is_live`, including pre-upgrade edits) allows `None` or `Some(msg_id)`,
                    //   never another message's ID.
                    let edit_binding_ok = if is_live && is_edit {
                        parsed.edit_msg_id == Some(msg_id)
                    } else if is_live {
                        parsed.edit_msg_id.is_none()
                    } else {
                        parsed.edit_msg_id.is_none_or(|id| id == msg_id)
                    };
                    if !edit_binding_ok {
                        return (None, None);
                    }
                    if self.seen_envelope_msg_ids.len() >= MAX_DECRYPT_CACHE {
                        self.seen_envelope_msg_ids.clear();
                    }
                    self.seen_envelope_msg_ids.insert(replay_key, msg_id);
                    let att_names: Vec<String> =
                        parsed.attachments.iter().map(|a| a.name.clone()).collect();
                    if !parsed.attachments.is_empty() {
                        self.last_attachments
                            .insert(format!("{scope}:{msg_id}"), parsed.attachments.clone());
                        for att in &parsed.attachments {
                            self.attachment_descriptors
                                .insert(format!("{scope}:{}", att.id), att.clone());
                        }
                    }
                    self.search.index_message(
                        scope,
                        target,
                        msg_id,
                        sender_owner,
                        sender_name,
                        &parsed.text,
                        at,
                        &att_names,
                    );
                    if self.decrypt_cache.len() >= MAX_DECRYPT_CACHE {
                        self.decrypt_cache.clear();
                    }
                    self.decrypt_cache.insert(cache_key, parsed.clone());
                    return (Some(parsed), None);
                }
                (None, None)
            }
            Err(_) => {
                let cur_epoch = self.client.snapshot(scope).ok().map(|s| s.epoch);
                // Forward MLS Sync can never recover keys for epochs <= our current joined epoch.
                if cur_epoch.is_some_and(|cur| envelope.epoch <= cur) {
                    return (None, None);
                }
                // Once an unjoined scope has completed its initial Sync(-1) (triggering durable
                // `rejoin_requested` on the server), throttle repeat syncs while waiting on peers.
                if cur_epoch.is_none()
                    && self.synced_scopes.contains(scope)
                    && self
                        .last_sync_at
                        .get(scope)
                        .is_some_and(|at| at.elapsed() < RETRY_UNJOINED_SYNC_COOLDOWN)
                {
                    return (None, None);
                }
                if !Self::is_inflight(&mut self.syncing_scopes, scope) {
                    let now = Instant::now();
                    self.syncing_scopes.insert(scope.to_string(), now);
                    self.last_sync_at.insert(scope.to_string(), now);
                    let after_epoch = cur_epoch.map(|e| e as i64).unwrap_or(-1);
                    return (
                        None,
                        Some(E2eeClientOp::Sync {
                            scope: scope.to_string(),
                            target: target.to_string(),
                            after_epoch,
                            device_id: Some(self.device_id().to_string()),
                        }),
                    );
                }
                (None, None)
            }
        }
    }

    /// Classify why an E2EE envelope is currently unreadable so the UI never displays an endless
    /// "syncing keys..." spinner for pre-join history or offline-peer welcomes.
    pub fn classify_unreadable(&self, scope: &str, envelope_epoch: u64) -> E2eeUnreadableReason {
        let cur_epoch = self.client.snapshot(scope).ok().map(|s| s.epoch);
        let vault_loading = self.with_vault
            && self.vault_state == NativeVaultState::Initializing
            && !self.vault_init_failed;
        let vault_locked = self.with_vault && self.vault_state == NativeVaultState::Locked;
        let sync_inflight = self
            .syncing_scopes
            .get(scope)
            .is_some_and(|at| at.elapsed() < INFLIGHT_OP_TTL);
        let scope_synced = self.synced_scopes.contains(scope);

        match cur_epoch {
            Some(cur) if envelope_epoch <= cur => {
                if vault_loading {
                    E2eeUnreadableReason::Syncing
                } else if vault_locked {
                    E2eeUnreadableReason::PreJoinVaultLocked
                } else {
                    E2eeUnreadableReason::PreJoinNoKey
                }
            }
            Some(_) => {
                if sync_inflight || !scope_synced || vault_loading {
                    E2eeUnreadableReason::Syncing
                } else if vault_locked {
                    E2eeUnreadableReason::PreJoinVaultLocked
                } else {
                    E2eeUnreadableReason::PreJoinNoKey
                }
            }
            None => {
                if sync_inflight || !scope_synced || vault_loading {
                    E2eeUnreadableReason::Syncing
                } else if vault_locked {
                    E2eeUnreadableReason::PreJoinVaultLocked
                } else {
                    E2eeUnreadableReason::WaitingForPeerInvite
                }
            }
        }
    }

    /// Return the preserved attachment descriptors for a previously decrypted message (used when editing).
    pub fn preserved_attachments(&self, scope: &str, msg_id: u64) -> Vec<E2eeAttachmentDescriptor> {
        self.last_attachments
            .get(&format!("{scope}:{msg_id}"))
            .cloned()
            .unwrap_or_default()
    }

    pub fn request_sync(&mut self, scope: &str, target: &str) -> Option<E2eeClientOp> {
        if Self::is_inflight(&mut self.syncing_scopes, scope) {
            return None;
        }
        let now = Instant::now();
        self.syncing_scopes.insert(scope.to_string(), now);
        self.last_sync_at.insert(scope.to_string(), now);
        let after_epoch = self
            .client
            .snapshot(scope)
            .map(|s| s.epoch as i64)
            .unwrap_or(-1);
        Some(E2eeClientOp::Sync {
            scope: scope.to_string(),
            target: target.to_string(),
            after_epoch,
            device_id: Some(self.device_id().to_string()),
        })
    }

    pub fn request_device_sync(&mut self, scope: &str, target: &str) -> Option<E2eeClientOp> {
        if Self::is_inflight(&mut self.inflight_fetch, scope) {
            return None;
        }
        self.inflight_fetch.insert(scope.to_string(), Instant::now());
        Some(E2eeClientOp::FetchDevices {
            scope: scope.to_string(),
            target: target.to_string(),
        })
    }

    pub fn forget_message(&mut self, scope: &str, msg_id: u64) {
        self.search.remove_message(scope, msg_id);
        self.last_attachments.remove(&format!("{scope}:{msg_id}"));
    }

    /// Encrypt raw attachment bytes client-side with AES-256-GCM + SHA-256 integrity hash.
    pub fn encrypt_attachment_bytes(
        &self,
        plaintext: &[u8],
        file_id_placeholder: &str,
        name: String,
        mime: String,
        width: Option<u32>,
        height: Option<u32>,
        spoiler: Option<bool>,
        alt: Option<String>,
    ) -> Result<(Vec<u8>, E2eeAttachmentDescriptor)> {
        let enc = encrypt_attachment(plaintext).map_err(|e| anyhow!("{e}"))?;
        let desc = E2eeAttachmentDescriptor {
            id: file_id_placeholder.to_string(),
            key_b64: enc.meta.key_b64,
            iv_b64: enc.meta.iv_b64,
            sha256_hex: enc.meta.sha256_hex,
            name,
            mime,
            size: enc.meta.plaintext_size,
            width,
            height,
            spoiler,
            alt,
        };
        Ok((enc.ciphertext, desc))
    }

    /// Verify SHA-256 + decrypt downloaded opaque attachment ciphertext (and cache bounded bytes),
    /// strictly isolated per `(scope, file_id)` to prevent cross-scope attachment key confusion.
    pub fn decrypt_attachment_bytes(
        &mut self,
        scope: &str,
        file_id: &str,
        ciphertext: &[u8],
    ) -> Result<Vec<u8>> {
        let scoped_key = format!("{scope}:{file_id}");
        if let Some(hit) = self.attachment_bytes_cache.get(&scoped_key) {
            return Ok(hit.clone());
        }
        let desc = self
            .attachment_descriptors
            .get(&scoped_key)
            .ok_or_else(|| anyhow!("missing attachment descriptor for {scoped_key}"))?;
        let plain = decrypt_attachment(ciphertext, &desc.key_b64, &desc.iv_b64, &desc.sha256_hex)
            .map_err(|e| anyhow!("{e}"))?;
        if plain.len() <= MAX_ATTACHMENT_CACHE_BYTES / 4 {
            while self.attachment_cache_total_bytes + plain.len() > MAX_ATTACHMENT_CACHE_BYTES {
                if let Some(first_key) = self.attachment_bytes_cache.keys().next().cloned() {
                    if let Some(removed) = self.attachment_bytes_cache.remove(&first_key) {
                        self.attachment_cache_total_bytes =
                            self.attachment_cache_total_bytes.saturating_sub(removed.len());
                    }
                } else {
                    break;
                }
            }
            self.attachment_cache_total_bytes += plain.len();
            self.attachment_bytes_cache.insert(scoped_key, plain.clone());
        }
        Ok(plain)
    }

    pub fn session_info(&self, scope: &str) -> Option<NativeSessionInfo> {
        let snap = self.client.snapshot(scope).ok()?;
        Some(NativeSessionInfo {
            scope: snap.scope,
            epoch: snap.epoch,
            suite: snap.suite,
            safety_code: snap.safety_code,
            device_count: snap.devices.len(),
        })
    }

    /// Ensure an offline 256-bit Recovery Key exists (only when vault is unlocked/ready).
    pub fn ensure_recovery_key(&mut self) -> Result<(String, Option<E2eeClientOp>)> {
        if self.with_vault && self.vault_state != NativeVaultState::Ready {
            return Err(anyhow!(
                "vault is locked: unlock existing vault before generating a recovery key"
            ));
        }
        if let Some(ref existing) = self.recovery_key {
            // If an earlier recovery-key wrap has not been confirmed by the server yet, re-emit VaultPut on retry.
            let retry_op = if self.with_vault && self.pending_recovery_wrap.is_some() {
                self.pending_recovery_wrap.clone().map(|wrapped_blob| E2eeClientOp::VaultPut {
                    expected_version: self.remote_vault.as_ref().map(|v| v.version).unwrap_or(0),
                    prf_cred_id: None,
                    wrapped_by_prf: None,
                    wrapped_by_recovery: Some(Some(wrapped_blob)),
                    keyring: self.seal_keyring().map(Some),
                })
            } else {
                None
            };
            return Ok((existing.clone(), retry_op));
        }
        let formatted = generate_recovery_key().map_err(|e| anyhow!("{e}"))?;
        let rec_bytes = parse_recovery_key(&formatted).map_err(|e| anyhow!("{e}"))?;
        let amk = decode_amk(&self.amk_b64)?;
        let wrapped = wrap_amk(
            &self.origin,
            &self.owner_id,
            VaultKeyMode::Recovery,
            rec_bytes.as_slice(),
            &amk,
        )
        .map_err(|e| anyhow!("{e}"))?;
        self.recovery_key = Some(formatted.clone());
        let wrapped_blob = from_crypto_blob(wrapped);
        if self.with_vault {
            self.pending_recovery_wrap = Some(wrapped_blob.clone());
        }
        self.persist_local_tracked("ensure_recovery_key");
        let op = if self.with_vault {
            Some(E2eeClientOp::VaultPut {
                expected_version: self.remote_vault.as_ref().map(|v| v.version).unwrap_or(0),
                prf_cred_id: None,
                wrapped_by_prf: None,
                wrapped_by_recovery: Some(Some(wrapped_blob)),
                keyring: self.seal_keyring().map(Some),
            })
        } else {
            None
        };
        Ok((formatted, op))
    }

    /// Unlock a locked vault on a new device using the 256-bit Recovery Key and merge historical epochs.
    pub fn unlock_with_recovery_key(&mut self, input: &str) -> Result<()> {
        let vault = self
            .remote_vault
            .as_ref()
            .ok_or_else(|| anyhow!("no remote vault loaded"))?;
        let wrapped = vault
            .wrapped_by_recovery
            .as_ref()
            .ok_or_else(|| anyhow!("vault has no recovery key slot"))?;
        let rec_bytes = parse_recovery_key(input).map_err(|e| anyhow!("{e}"))?;
        let amk = unwrap_amk(
            &self.origin,
            &self.owner_id,
            VaultKeyMode::Recovery,
            rec_bytes.as_slice(),
            &to_crypto_blob(wrapped),
        )
        .map_err(|e| anyhow!("{e}"))?;
        // Validate and merge the remote keyring BEFORE mutating `self.amk_b64` / `self.recovery_key`.
        if let Some(ref kr) = vault.keyring {
            let raw = open_vault_blob(
                &self.origin,
                &self.owner_id,
                "keyring-v1",
                &amk,
                &to_crypto_blob(kr),
            )
            .map_err(|e| anyhow!("{e}"))?;
            let json = std::str::from_utf8(&raw).context("utf8 keyring")?;
            self.client
                .merge_keyring_json(json)
                .map_err(|e| anyhow!("{e}"))?;
        }
        let prev_amk = self.amk_b64.clone();
        let prev_rec = self.recovery_key.clone();
        let prev_pending_wrap = self.pending_recovery_wrap.clone();
        let prev_state = self.vault_state;
        let prev_unlocked = self.vault_unlocked;
        let prev_fresh = self.fresh_device;
        let prev_init_at = self.vault_init_started_at;
        let prev_init_failed = self.vault_init_failed;

        self.amk_b64 = B64.encode(*amk);
        self.recovery_key = Some(input.trim().to_ascii_uppercase());
        self.pending_recovery_wrap = None;
        self.vault_state = NativeVaultState::Ready;
        self.vault_unlocked = true;
        self.fresh_device = false;
        self.vault_init_started_at = None;
        self.vault_init_failed = false;
        if let Err(err) = self.persist_local() {
            // Roll back in-memory unlock state if writing the re-sealed local state failed so
            // the UI accurately surfaces the disk error instead of silently reverting on restart.
            self.amk_b64 = prev_amk;
            self.recovery_key = prev_rec;
            self.pending_recovery_wrap = prev_pending_wrap;
            self.vault_state = prev_state;
            self.vault_unlocked = prev_unlocked;
            self.fresh_device = prev_fresh;
            self.vault_init_started_at = prev_init_at;
            self.vault_init_failed = prev_init_failed;
            return Err(err).context("persist unlocked e2ee state");
        }
        self.persist_dirty = false;
        self.decrypt_cache.clear();
        Ok(())
    }

    /// Explicitly reset a locked remote vault when the user lost their old Recovery Key:
    /// rotates to a fresh 256-bit AMK and Recovery Key, clears stale Passkey PRF slots,
    /// seals this device's current keyring, and emits an atomic CAS `VaultPut` at `remote_vault.version`.
    pub fn reset_vault(&mut self) -> Result<(String, Option<E2eeClientOp>)> {
        if !self.with_vault {
            return Err(anyhow!("vault is only managed on Home"));
        }
        let new_amk = generate_amk().map_err(|e| anyhow!("{e}"))?;
        let formatted = generate_recovery_key().map_err(|e| anyhow!("{e}"))?;
        let rec_bytes = parse_recovery_key(&formatted).map_err(|e| anyhow!("{e}"))?;
        let wrapped = wrap_amk(
            &self.origin,
            &self.owner_id,
            VaultKeyMode::Recovery,
            rec_bytes.as_slice(),
            &new_amk,
        )
        .map_err(|e| anyhow!("{e}"))?;
        let wrapped_blob = from_crypto_blob(wrapped);

        let prev_amk = self.amk_b64.clone();
        let prev_rec = self.recovery_key.clone();
        let prev_pending_wrap = self.pending_recovery_wrap.clone();
        let prev_state = self.vault_state;
        let prev_unlocked = self.vault_unlocked;
        let prev_fresh = self.fresh_device;
        let prev_init_at = self.vault_init_started_at;
        let prev_init_failed = self.vault_init_failed;
        let prev_keyring_dirty = self.keyring_dirty;

        self.amk_b64 = B64.encode(*new_amk);
        self.recovery_key = Some(formatted.clone());
        self.pending_recovery_wrap = Some(wrapped_blob.clone());
        self.vault_state = NativeVaultState::Ready;
        self.vault_unlocked = true;
        self.fresh_device = false;
        self.vault_init_started_at = None;
        self.vault_init_failed = false;
        self.keyring_dirty = true;
        if let Err(err) = self.persist_local() {
            self.amk_b64 = prev_amk;
            self.recovery_key = prev_rec;
            self.pending_recovery_wrap = prev_pending_wrap;
            self.vault_state = prev_state;
            self.vault_unlocked = prev_unlocked;
            self.fresh_device = prev_fresh;
            self.vault_init_started_at = prev_init_at;
            self.vault_init_failed = prev_init_failed;
            self.keyring_dirty = prev_keyring_dirty;
            return Err(err).context("persist reset e2ee vault state");
        }
        self.persist_dirty = false;
        let op = E2eeClientOp::VaultPut {
            expected_version: self.remote_vault.as_ref().map(|v| v.version).unwrap_or(0),
            prf_cred_id: Some(None),
            wrapped_by_prf: Some(None),
            wrapped_by_recovery: Some(Some(wrapped_blob)),
            keyring: self.seal_keyring().map(Some),
        };
        Ok((formatted, Some(op)))
    }

    /// Wipe all persisted local E2EE keys, MLS state, and SQLite FTS5 search index on logout.
    pub fn wipe_on_logout(self) {
        let state_path = self.state_path.clone();
        self.search.wipe();
        if let Err(err) = fs::remove_file(&state_path) {
            if err.kind() != std::io::ErrorKind::NotFound {
                eprintln!("[rooftop-e2ee] failed to remove {}: {err}", state_path.display());
            }
        }
        let tmp_path = state_path.with_extension("tmp");
        if let Err(err) = fs::remove_file(&tmp_path) {
            if err.kind() != std::io::ErrorKind::NotFound {
                eprintln!("[rooftop-e2ee] failed to remove {}: {err}", tmp_path.display());
            }
        }
    }

    /// Wipe every persisted E2EE state and FTS5 search database across Home and all previously visited Place servers.
    pub fn wipe_all_persisted() {
        let Ok(dir) = default_e2ee_dir() else {
            return;
        };
        let Ok(entries) = fs::read_dir(&dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Err(err) = fs::remove_file(&path) {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        eprintln!("[rooftop-e2ee] failed to wipe {}: {err}", path.display());
                    }
                }
            }
        }
    }

    // ---- internals

    fn process_verified_devices(
        &mut self,
        scope: String,
        payload: PendingDevicesPayload,
        out: &mut E2eeStepOutcome,
    ) {
        let PendingDevicesPayload {
            target,
            group_epoch,
            devices,
            events,
            ..
        } = payload;
        if self.inflight_commit.contains_key(&scope) {
            return;
        }
        if self.apply_events(&scope, &target, &events, false, None, out) {
            out.state_changed = true;
        }
        if self.pending_events_by_scope.contains_key(&scope) {
            return;
        }
        let has_other_device = devices.iter().any(|d| d.owner_id != self.owner_id);
        let require_e2ee = self
            .pending_sends
            .get(&scope)
            .is_some_and(|list| list.iter().any(|p| p.require_e2ee));
        let has_group = self.client.has_group(&scope);

        if !has_other_device && !has_group && group_epoch.is_none() {
            if scope.starts_with("rooftop-dm-v1:") {
                if require_e2ee {
                    self.fail_pending(
                        &scope,
                        "Le destinataire n'a aucun appareil E2EE actif.",
                        out,
                    );
                    return;
                }
                self.flush_legacy(&scope, out);
                return;
            }
            if !require_e2ee {
                self.flush_legacy(&scope, out);
                return;
            }
        }

        if !has_group && group_epoch.is_none() {
            let mut to_add: Vec<PendingDeviceKeyPackage> = Vec::new();
            for d in &devices {
                if d.key_package.is_none()
                    || (d.owner_id == self.owner_id && d.device_id == self.device_id())
                {
                    continue;
                }
                let Some(expected_pub) = self
                    .kt_verified_keys
                    .get(&d.owner_id)
                    .and_then(|m| m.get(&d.device_id))
                    .cloned()
                else {
                    self.fail_pending(
                        &scope,
                        "Envoi bloqué : clé d'appareil absente du journal Key Transparency.",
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
                    &scope,
                    "Aucune clé de démarrage disponible pour le destinataire.",
                    out,
                );
                return;
            }
            if self.client.create_group(&scope).is_err() {
                self.fail_pending(&scope, "MLS group init failed", out);
                return;
            }
            let staged = if !to_add.is_empty() {
                match self.client.stage_sync_devices(&scope, &to_add, &[]) {
                    Ok(sync) => {
                        if !sync.rejected_credentials.is_empty() {
                            self.client.drop_group_state(&scope);
                            let reason = format!(
                                "KeyPackage leaf signature key mismatch against Key Transparency ({})",
                                sync.rejected_credentials.join(", ")
                            );
                            out.kt_alerts.push((target.clone(), KtAlertCode::Mismatch, reason.clone()));
                            self.fail_pending(&scope, KT_BLOCKED, out);
                            return;
                        }
                        sync.commit
                    }
                    Err(_) => None,
                }
            } else {
                self.client.stage_self_update(&scope).ok()
            };
            if let Some(commit) = staged {
                self.inflight_commit.insert(
                    scope.clone(),
                    PendingCommitMeta {
                        target: target.clone(),
                        expected_epoch: commit.expected_epoch,
                        is_bootstrap: true,
                        needs_rejoin_readd: false,
                        started_at: Instant::now(),
                        reconciling: false,
                        reconcile_attempts: 0,
                    },
                );
                out.outbound_ops.push(E2eeClientOp::Commit {
                    scope,
                    target,
                    expected_epoch: commit.expected_epoch,
                    commit: commit.commit_b64,
                    welcome: commit.welcome_b64,
                    added_credentials: commit.added_credentials,
                    removed_credentials: commit.removed_credentials,
                    is_bootstrap: Some(true),
                });
            } else {
                self.client.drop_group_state(&scope);
                self.fail_pending(&scope, "Échec de l'initialisation des clés E2EE.", out);
            }
            return;
        }

        if !has_group && group_epoch.is_some() {
            if !Self::is_inflight(&mut self.syncing_scopes, &scope) {
                self.syncing_scopes.insert(scope.clone(), Instant::now());
                out.outbound_ops.push(E2eeClientOp::Sync {
                    scope: scope.clone(),
                    target: target.clone(),
                    after_epoch: -1,
                    device_id: Some(self.device_id().to_string()),
                });
            }
            self.fail_pending(
                &scope,
                "En attente de l'invitation de clé du groupe chiffré.",
                out,
            );
            return;
        }

        let snap = self.client.snapshot(&scope).ok();
        // Installed again: its old key goes out now, even when the new one has no KeyPackage to come back with yet.
        // Otherwise the next message would still be readable with the old key.
        let replaced: HashSet<String> = snap
            .iter()
            .flat_map(|s| &s.devices)
            .filter(|d| {
                d.credential != self.client.own_credential()
                    && self
                        .kt_verified_keys
                        .get(&d.account_id)
                        .and_then(|m| m.get(&d.device_id))
                        .is_some_and(|key| *key != d.signature_key_b64)
            })
            .map(|d| d.credential.clone())
            .collect();
        if !replaced.is_empty() {
            self.rejoin_creds.entry(scope.clone()).or_default().extend(replaced.iter().cloned());
        }
        let current_creds: HashSet<String> = snap
            .map(|s| s.devices.into_iter().map(|d| d.credential).collect())
            .unwrap_or_default();
        let authorized_creds: HashSet<String> = devices
            .iter()
            .map(|d| encode_device_credential(&d.owner_id, &d.device_id))
            .collect();

        let mut to_add: Vec<PendingDeviceKeyPackage> = Vec::new();
        for d in &devices {
            let cred = encode_device_credential(&d.owner_id, &d.device_id);
            if current_creds.contains(&cred)
                || d.key_package.is_none()
                || (d.owner_id == self.owner_id && d.device_id == self.device_id())
            {
                continue;
            }
            let Some(expected_pub) = self
                .kt_verified_keys
                .get(&d.owner_id)
                .and_then(|m| m.get(&d.device_id))
                .cloned()
            else {
                self.fail_pending(
                    &scope,
                    "Envoi bloqué : clé d'appareil absente du journal Key Transparency.",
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
        let creds_with_fresh_kp: HashSet<String> = devices
            .iter()
            .filter(|d| d.key_package.is_some())
            .map(|d| encode_device_credential(&d.owner_id, &d.device_id))
            .collect();
        let rejoin_to_remove: Vec<String> = self
            .rejoin_creds
            .get(&scope)
            .map(|set| {
                set.iter()
                    .filter(|c| {
                        c.as_str() != self.client.own_credential()
                            && current_creds.contains(*c)
                            && (creds_with_fresh_kp.contains(*c) || replaced.contains(*c))
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let had_rejoin_remove = !rejoin_to_remove.is_empty();
        let mut to_remove_set: HashSet<String> = current_creds
            .iter()
            .filter(|c| c.as_str() != self.client.own_credential() && !authorized_creds.contains(*c))
            .cloned()
            .collect();
        to_remove_set.extend(rejoin_to_remove);
        let to_remove: Vec<String> = to_remove_set.into_iter().collect();

        if !to_add.is_empty() || !to_remove.is_empty() {
            match self.client.stage_sync_devices(&scope, &to_add, &to_remove) {
                Ok(sync) => {
                    if !sync.rejected_credentials.is_empty() {
                        let _ = self.client.clear_pending_commit(&scope);
                        let reason = format!(
                            "KeyPackage leaf signature key mismatch against Key Transparency ({})",
                            sync.rejected_credentials.join(", ")
                        );
                        out.kt_alerts.push((target.clone(), KtAlertCode::Mismatch, reason.clone()));
                        self.fail_pending(&scope, KT_BLOCKED, out);
                        return;
                    }
                    if let Some(commit) = sync.commit {
                        // It comes in with this commit: only a mark set from now on would ask for more.
                        if let Some(marked) = self.rejoin_creds.get_mut(&scope) {
                            marked.retain(|cred| !commit.added_credentials.contains(cred));
                        }
                        self.inflight_commit.insert(
                            scope.clone(),
                            PendingCommitMeta {
                                target: target.clone(),
                                expected_epoch: commit.expected_epoch,
                                is_bootstrap: false,
                                needs_rejoin_readd: had_rejoin_remove,
                                started_at: Instant::now(),
                                reconciling: false,
                                reconcile_attempts: 0,
                            },
                        );
                        out.outbound_ops.push(E2eeClientOp::Commit {
                            scope,
                            target,
                            expected_epoch: commit.expected_epoch,
                            commit: commit.commit_b64,
                            welcome: commit.welcome_b64,
                            added_credentials: commit.added_credentials,
                            removed_credentials: commit.removed_credentials,
                            is_bootstrap: None,
                        });
                        return;
                    }
                    if !to_remove.is_empty() {
                        self.fail_pending(
                            &scope,
                            "Échec de révocation d'appareil dans le groupe E2EE.",
                            out,
                        );
                        return;
                    }
                }
                Err(err) => {
                    eprintln!("[rooftop-e2ee] stage_sync_devices failed ({scope}): {err}");
                    self.fail_pending(
                        &scope,
                        "Échec de la mise à jour des appareils du groupe E2EE.",
                        out,
                    );
                    return;
                }
            }
        }
        // These devices are verified: who is marked and has nothing to come back with stays.
        self.rejoin_creds.remove(&scope);
        self.flush_encrypted(&scope, &target, out);
    }

    fn encrypt_payload(
        &mut self,
        scope: &str,
        text: &str,
        attachments: &[E2eeAttachmentDescriptor],
        edit_msg_id: Option<u64>,
        persona: Option<&crate::profiles::MessagePersona>,
    ) -> Result<EncryptedMessageEnvelope> {
        let payload = E2eeDecryptedMessage {
            appearance: persona.and_then(crate::e2ee::MessageAppearance::from_persona),
            v: 1,
            text: text.to_string(),
            attachments: attachments.to_vec(),
            edit_msg_id,
        };
        let raw = serde_json::to_string(&payload)?;
        let env = self
            .client
            .encrypt_message(scope, &raw)
            .map_err(|e| anyhow!("{e}"))?;
        Ok(from_crypto_env(env))
    }

    fn apply_events(
        &mut self,
        scope: &str,
        target: &str,
        events: &[E2eeMlsStoredEvent],
        flush_after: bool,
        already_retried: Option<&HashSet<String>>,
        out: &mut E2eeStepOutcome,
    ) -> bool {
        if events.is_empty() {
            return false;
        }
        let kt_map = self.kt_credential_map();
        let mut sorted: Vec<E2eeMlsStoredEvent> = events.to_vec();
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
                                // Joining a server-confirmed Welcome supersedes any local unconfirmed bootstrap commit.
                                self.inflight_commit.remove(scope);
                                self.cas_retries.remove(scope);
                            }),
                    )
                } else {
                    None
                }
            } else if ev.kind == "commit" && cur_epoch.is_some_and(|e| ev.epoch == e + 1) {
                if ev.sender_owner == self.owner_id && ev.sender_device == self.client.device_id() {
                    if self.client.has_pending_commit(scope) {
                        Some(self.client.commit_confirmed(scope).map(|_| ()))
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
                            || self.kt_status.get(o).is_some_and(|s| !s.verified)
                    });
                    if exhausted {
                        let reason = format!(
                            "Welcome/Commit rejeté : appareil absent du journal Key Transparency ({})",
                            missing_owners.join(", ")
                        );
                        out.kt_alerts.push((target.to_string(), KtAlertCode::Mismatch, reason.clone()));
                        self.fail_pending(scope, KT_BLOCKED, out);
                    } else {
                        let remaining = sorted[idx..].to_vec();
                        let mut waiting = HashSet::new();
                        for owner in &missing_owners {
                            waiting.insert(owner.clone());
                            if let Some(kt_op) = self.request_kt_proof(owner) {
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
                    let reason =
                        "Welcome/Commit rejeté : clé MLS incohérente avec Key Transparency".to_string();
                    out.kt_alerts.push((target.to_string(), KtAlertCode::Mismatch, reason.clone()));
                    self.fail_pending(scope, KT_BLOCKED, out);
                    break;
                }
                Some(Err(err)) => {
                    eprintln!("[rooftop-e2ee] apply_events failed ({scope} ep={}): {err}", ev.epoch);
                }
                None => {}
            }
        }
        if changed {
            self.decrypt_cache.clear();
            self.persist_local_tracked("apply_events");
        }
        changed
    }

    fn persist_local_tracked(&mut self, context: &str) {
        if let Err(err) = self.persist_local() {
            self.persist_dirty = true;
            eprintln!("[rooftop-e2ee] persist_local failed ({context}): {err}");
        } else {
            self.persist_dirty = false;
        }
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
    fn flush_encrypted(&mut self, scope: &str, target: &str, out: &mut E2eeStepOutcome) {
        if self.marked_still_there(scope) {
            if !Self::is_inflight(&mut self.inflight_fetch, scope) {
                self.inflight_fetch.insert(scope.to_string(), Instant::now());
                out.outbound_ops
                    .push(E2eeClientOp::FetchDevices { scope: scope.to_string(), target: target.to_string() });
            }
            return;
        }
        self.cas_retries.remove(scope);
        let Some(items) = self.pending_sends.remove(scope) else {
            return;
        };
        for item in items {
            match self.encrypt_payload(&item.scope, &item.text, &item.attachments, item.edit_msg_id, item.persona.as_ref()) {
                Ok(env) => out.ready_sends.push(ReadyEncryptedSend {
                    target: item.target,
                    envelope: env,
                    file_ids: item.file_ids,
                    reply: item.reply,
                    quiet: item.quiet,
                    nonce: item.nonce,
                    edit_msg_id: item.edit_msg_id,
                }),
                Err(err) => out.blocked_errors.push((item.target, item.nonce, err.to_string())),
            }
        }
    }

    fn flush_legacy(&mut self, scope: &str, out: &mut E2eeStepOutcome) {
        let Some(items) = self.pending_sends.remove(scope) else {
            return;
        };
        for item in items {
            if item.require_e2ee {
                out.blocked_errors.push((
                    item.target,
                    item.nonce,
                    "Envoi bloqué : salon chiffré requis.".into(),
                ));
            } else {
                out.legacy_fallbacks.push(LegacyPlaintextFallback {
                    target: item.target,
                    text: item.text,
                    file_ids: item.file_ids,
                    reply: item.reply,
                    quiet: item.quiet,
                    nonce: item.nonce,
                    persona: item.persona,
                    edit_msg_id: item.edit_msg_id,
                });
            }
        }
    }

    fn fail_pending(&mut self, scope: &str, reason: &str, out: &mut E2eeStepOutcome) {
        let Some(items) = self.pending_sends.remove(scope) else {
            return;
        };
        for item in items {
            out.blocked_errors
                .push((item.target, item.nonce, reason.to_string()));
        }
    }

    fn seal_keyring(&self) -> Option<SealedVaultBlob> {
        let amk = decode_amk(&self.amk_b64).ok()?;
        let kr_json = self.client.export_keyring_json().ok()?;
        let sealed = seal_vault_blob(
            &self.origin,
            &self.owner_id,
            "keyring-v1",
            &amk,
            kr_json.as_bytes(),
        )
        .ok()?;
        Some(from_crypto_blob(sealed))
    }

    fn build_keyring_vault_put(&mut self) -> Option<E2eeClientOp> {
        if !self.with_vault || self.vault_state != NativeVaultState::Ready {
            return None;
        }
        let keyring = self.seal_keyring()?;
        self.keyring_dirty = true;
        self.keyring_push_inflight_at = Some(Instant::now());
        self.keyring_push_expected_iv = Some(keyring.iv_b64.clone());
        Some(E2eeClientOp::VaultPut {
            expected_version: self.remote_vault.as_ref().map(|v| v.version).unwrap_or(0),
            prf_cred_id: None,
            wrapped_by_prf: None,
            wrapped_by_recovery: None,
            keyring: Some(Some(keyring)),
        })
    }

    fn persist_local(&self) -> Result<()> {
        let amk = decode_amk(&self.amk_b64)?;
        let sealed_client = self
            .client
            .export_encrypted_state(&self.origin, &amk)
            .map_err(|e| anyhow!("{e}"))?;
        let bundle = PersistedNativeBundle {
            device_id: self.device_id().to_string(),
            amk_b64: self.amk_b64.clone(),
            sealed_client,
            recovery_key: self.recovery_key.clone(),
            vault_version: self.remote_vault.as_ref().map(|v| v.version).unwrap_or(0),
            vault_unlocked: self.vault_unlocked,
            kt_checkpoint: self.kt_checkpoint.clone(),
            known_self_devices: self.known_self_devices.clone(),
            self_checked: Some(self.self_checked),
            pinned_dm_e2ee: self.pinned_dm_e2ee.clone(),
            pinned_encrypted_channels: self.pinned_encrypted_channels.clone(),
            last_dm_toggle_ts: self.last_dm_toggle_ts.clone(),
        };
        let json = serde_json::to_vec(&bundle)?;
        atomic_write_private(&self.state_path, &json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use openmls_basic_credential::SignatureKeyPair;
    use openmls_traits::{signatures::Signer as _, types::SignatureScheme};
    use crate::e2ee::{canonical_dm_conv_key, dm_mls_scope};

    /// Mark an owner's device key as KT-verified inside unit tests that focus on MLS/vault flows
    /// (full Ed25519 + RFC 6962 KT proof verification is tested separately in `kt.rs` & `kt-log.test.ts`).
    fn seed_kt_verified(mgr: &mut NativeE2eeManager, owner_id: &str, device_id: &str, pub_b64: &str) {
        let entry = mgr.kt_verified_keys.entry(owner_id.to_string()).or_default();
        entry.insert(device_id.to_string(), pub_b64.to_string());
        let dev_count = entry.len();
        mgr.kt_status.insert(
            owner_id.to_string(),
            NativeKtStatus {
                verified: true,
                tree_size: 1,
                consistency_verified: true,
                device_count: dev_count,
                mismatch: None,
            },
        );
    }

    #[test]
    fn native_fts5_search_indexes_accent_insensitively_and_wipes_cleanly() {
        let tmp = std::env::temp_dir().join(format!("rooftop-fts-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let db_path = tmp.join("search.db");
        let idx = LocalFtsSearchIndex::open_at(db_path.clone()).unwrap();
        idx.index_message(
            "s1",
            "acc-mat",
            10,
            "acc-mat",
            "Mat",
            "Rendez-vous café demain matin",
            1000,
            &["plan-été.pdf".to_string()],
        );
        idx.index_message("s1", "acc-zoe", 11, "acc-zoe", "Zoe", "Autre salon", 2000, &[]);

        let hits = idx.search(Some("acc-mat"), "cafe", false, 20);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].msg_id, 10);

        let att_hits = idx.search(Some("acc-mat"), "ete", false, 20);
        assert_eq!(att_hits.len(), 1);
        assert_eq!(att_hits[0].msg_id, 10);

        idx.remove_message("s1", 10);
        assert_eq!(idx.search(Some("acc-mat"), "cafe", false, 20).len(), 0);
        idx.wipe();
        assert!(!db_path.exists());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn native_manager_persists_0600_state_recovers_via_recovery_key_and_encrypts_attachments() {
        let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-mgr-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let origin = "https://selfhost.example";
        let scope = dm_mls_scope(origin, &canonical_dm_conv_key("acc-a", "acc-b"));

        let mut alice = NativeE2eeManager::open_in_dir(origin, "acc-a", true, tmp.join("a")).unwrap();
        let mut bob = NativeE2eeManager::open_in_dir(origin, "acc-b", true, tmp.join("b")).unwrap();

        let _ = alice.on_connected();
        let bob_ops = bob.on_connected();
        let bob_kp = match &bob_ops[0] {
            E2eeClientOp::PublishDevice { key_packages, .. } => key_packages[0].clone(),
            _ => panic!("expected PublishDevice"),
        };

        // Initialize Alice's vault (empty server -> generates Recovery Key + VaultPut, then server confirms v1)
        let vault_init = alice.handle_server_op(E2eeServerOp::Vault { vault: None });
        let rec_key = alice.recovery_key().expect("recovery key").to_string();
        assert_eq!(rec_key.split('-').count(), 11);
        let (wrapped_rec, init_kr) = match &vault_init.outbound_ops[0] {
            E2eeClientOp::VaultPut {
                wrapped_by_recovery: Some(Some(b)),
                keyring: Some(Some(k)),
                ..
            } => (b.clone(), k.clone()),
            other => panic!("expected VaultPut, got {other:?}"),
        };
        assert_eq!(alice.vault_state(), NativeVaultState::Initializing);
        alice.handle_server_op(E2eeServerOp::Vault {
            vault: Some(E2eeVaultRecord {
                version: 1,
                prf_cred_id: None,
                wrapped_by_prf: None,
                wrapped_by_recovery: Some(wrapped_rec.clone()),
                keyring: Some(init_kr),
                updated_at: 500,
            }),
        });
        assert_eq!(alice.vault_state(), NativeVaultState::Ready);

        // Alice enqueues an encrypted attachment + message -> triggers FetchDevices
        let (ct_att, mut att_desc) = alice
            .encrypt_attachment_bytes(
                b"NATIVE_SECRET_BYTES_2027",
                "deadbeef",
                "blueprint.txt".into(),
                "text/plain".into(),
                None,
                None,
                None,
                None,
            )
            .unwrap();
        att_desc.id = "0123456789abcdef0123456789abcdef".into();

        let step1 = alice.enqueue_outbound(PendingOutboundE2ee {
            scope: scope.clone(),
            target: "acc-b".into(),
            text: "Déploiement secret X-Wing".into(),
            attachments: vec![att_desc.clone()],
            file_ids: vec![att_desc.id.clone()],
            reply: None,
            quiet: false,
            nonce: Some("n1".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: false,
        });
        assert!(matches!(step1.outbound_ops.first(), Some(E2eeClientOp::FetchDevices { .. })));

        // Deliver Devices response with Bob's KT-verified X-Wing KeyPackage -> Alice stages bootstrap Commit
        let bob_pub = bob.client.identity_pub_b64();
        seed_kt_verified(&mut alice, "acc-b", bob.device_id(), &bob_pub);
        let step2 = alice.handle_server_op(E2eeServerOp::Devices {
            scope: scope.clone(),
            target: "acc-b".into(),
            group_epoch: None,
            devices: vec![crate::e2ee::E2eeDeviceBundle {
                owner_id: "acc-b".into(),
                device_id: bob.device_id().to_string(),
                identity_pub: bob_pub,
                key_package: Some(bob_kp),
                remaining_kps: 11,
            }],
            events: vec![],
            has_more: false,
        });
        let welcome_b64 = match &step2.outbound_ops[0] {
            E2eeClientOp::Commit { welcome: Some(w), .. } => w.clone(),
            other => panic!("expected bootstrap Commit with Welcome, got {other:?}"),
        };

        // Server ACKs commit -> Alice flushes encrypted message + pushes updated keyring VaultPut!
        let step3 = alice.handle_server_op(E2eeServerOp::CommitAck {
            scope: scope.clone(),
            target: "acc-b".into(),
            epoch: 1,
        });
        assert_eq!(step3.ready_sends.len(), 1);
        let env = step3.ready_sends[0].envelope.clone();
        let synced_keyring = step3
            .outbound_ops
            .iter()
            .find_map(|op| match op {
                E2eeClientOp::VaultPut { keyring: Some(Some(k)), .. } => Some(k.clone()),
                _ => None,
            })
            .expect("keyring VaultPut");

        // Bob processes Welcome (with Alice's KT verified) -> decrypts message, attachment, and indexes in SQLite FTS5!
        seed_kt_verified(&mut bob, "acc-a", alice.device_id(), &alice.client.identity_pub_b64());
        bob.handle_server_op(E2eeServerOp::Welcome {
            scope: scope.clone(),
            target: "acc-a".into(),
            epoch: 1,
            sender_owner: "acc-a".into(),
            sender_device: alice.device_id().to_string(),
            welcome: welcome_b64,
            target_credential: bob.client.own_credential().to_string(),
        });
        let (dec, _) = bob.decrypt_envelope(&scope, "acc-a", "acc-a", &env, 42, "Alice", 9999);
        let dec = dec.expect("bob decrypted");
        assert_eq!(dec.text, "Déploiement secret X-Wing");
        assert_eq!(
            bob.decrypt_attachment_bytes(&scope, &att_desc.id, &ct_att).unwrap(),
            b"NATIVE_SECRET_BYTES_2027"
        );
        assert_eq!(bob.search.search(Some("acc-a"), "deploiement", false, 10).len(), 1);
        assert_eq!(
            alice.session_info(&scope).unwrap().safety_code,
            bob.session_info(&scope).unwrap().safety_code
        );

        // Alice's 2nd desktop device starts fresh -> locked vault -> unlocks with Recovery Key -> decrypts history!
        let mut alice2 =
            NativeE2eeManager::open_in_dir(origin, "acc-a", true, tmp.join("a2")).unwrap();
        alice2.handle_server_op(E2eeServerOp::Vault {
            vault: Some(E2eeVaultRecord {
                version: 2,
                prf_cred_id: None,
                wrapped_by_prf: None,
                wrapped_by_recovery: Some(wrapped_rec),
                keyring: Some(synced_keyring),
                updated_at: 1000,
            }),
        });
        assert_eq!(alice2.vault_state(), NativeVaultState::Locked);

        // Even while the historical vault is locked, Alice's 2nd device MUST still be able to
        // bootstrap and send a brand-new E2EE DM without ever overwriting the remote vault!
        let mut charlie =
            NativeE2eeManager::open_in_dir(origin, "acc-c", true, tmp.join("c")).unwrap();
        let charlie_pub = charlie.on_connected().into_iter().find_map(|op| match op {
            E2eeClientOp::PublishDevice {
                device_id,
                identity_pub,
                key_packages,
            } => Some((device_id, identity_pub, key_packages)),
            _ => None,
        }).unwrap();
        let scope_ac = dm_mls_scope(origin, &canonical_dm_conv_key("acc-a", "acc-c"));
        let locked_send = alice2.enqueue_outbound(PendingOutboundE2ee {
            scope: scope_ac.clone(),
            target: "acc-c".into(),
            text: "New DM while vault is locked".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: Some("locked-n1".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: false,
        });
        assert!(
            locked_send.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::FetchDevices { scope, .. } if scope == &scope_ac)),
            "locked-vault device must still fetch peer devices to send a new DM"
        );
        seed_kt_verified(&mut alice2, "acc-c", &charlie_pub.0, &charlie_pub.1);
        let locked_boot = alice2.handle_server_op(E2eeServerOp::Devices {
            scope: scope_ac.clone(),
            target: "acc-c".into(),
            group_epoch: None,
            events: vec![],
            has_more: false,
            devices: vec![crate::e2ee::E2eeDeviceBundle {
                owner_id: "acc-c".into(),
                device_id: charlie_pub.0.clone(),
                identity_pub: charlie_pub.1.clone(),
                key_package: Some(charlie_pub.2[0].clone()),
                remaining_kps: 1,
            }],
        });
        let (locked_ack_ep, locked_welcome) = locked_boot.outbound_ops.iter().find_map(|op| match op {
            E2eeClientOp::Commit { expected_epoch, welcome, .. } => Some((*expected_epoch + 1, welcome.clone())),
            _ => None,
        }).expect("locked-vault device must bootstrap new E2EE DM session");
        let locked_done = alice2.handle_server_op(E2eeServerOp::CommitAck {
            scope: scope_ac.clone(),
            epoch: locked_ack_ep,
            target: "acc-c".into(),
        });
        assert!(
            !locked_done.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::VaultPut { .. })),
            "locked-vault device must NEVER overwrite the remote vault"
        );
        let locked_env = locked_done.ready_sends.first().expect("must emit encrypted DM while locked").envelope.clone();
        seed_kt_verified(&mut charlie, "acc-a", alice2.device_id(), &alice2.client.identity_pub_b64());
        charlie.handle_server_op(E2eeServerOp::Welcome {
            scope: scope_ac.clone(),
            target: "acc-a".into(),
            epoch: locked_ack_ep,
            sender_owner: "acc-a".into(),
            sender_device: alice2.device_id().to_string(),
            welcome: locked_welcome.unwrap(),
            target_credential: charlie.client.own_credential().to_string(),
        });
        let (charlie_dec, _) = charlie.decrypt_envelope(&scope_ac, "acc-a", "acc-a", &locked_env, 100, "Alice", 9999);
        assert_eq!(charlie_dec.expect("charlie decrypts locked-vault DM").text, "New DM while vault is locked");
        charlie.wipe_on_logout();

        alice2.unlock_with_recovery_key(&rec_key).unwrap();
        assert_eq!(alice2.vault_state(), NativeVaultState::Ready);
        let (hist_dec, _) = alice2.decrypt_envelope(&scope, "acc-b", "acc-a", &env, 42, "Alice", 9999);
        assert_eq!(hist_dec.expect("recovered").text, "Déploiement secret X-Wing");

        // Reopen Alice from disk (fresh empty in-memory maps): `DeviceRevoked` for Bob must still
        // find the persisted group scope and immediately emit `FetchDevices` to evict Bob's leaf.
        let bob_dev_id = bob.device_id().to_string();
        drop(alice);
        let mut alice_reopened =
            NativeE2eeManager::open_in_dir(origin, "acc-a", true, tmp.join("a")).unwrap();
        let rev_step = alice_reopened.handle_server_op(E2eeServerOp::DeviceRevoked {
            owner_id: "acc-b".into(),
            device_id: bob_dev_id,
            scope: None,
        });
        assert!(
            rev_step.outbound_ops.iter().any(|op| matches!(
                op,
                E2eeClientOp::FetchDevices { scope: s, target } if s == &scope && target == "acc-b"
            )),
            "reopened manager must reconcile DeviceRevoked on persisted scopes immediately"
        );
        // Server `KpLow` push must immediately refill KeyPackages for this device.
        let kp_step = alice_reopened.handle_server_op(E2eeServerOp::KpLow {
            device_id: alice_reopened.device_id().to_string(),
            remaining_kps: 2,
        });
        assert!(
            kp_step.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::PublishDevice { .. })),
            "KpLow push must trigger immediate KeyPackage refill"
        );

        alice_reopened.wipe_on_logout();
        bob.wipe_on_logout();
        alice2.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn locked_second_device_can_explicitly_reset_vault_and_unlock_third_device() {
        let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-reset-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let origin = "https://home.rooftop.test";

        let mut dev1 = NativeE2eeManager::open_in_dir(origin, "acc-r", true, tmp.join("d1")).unwrap();
        let init = dev1.handle_server_op(E2eeServerOp::Vault { vault: None });
        let old_wrap = init.outbound_ops.iter().find_map(|op| match op {
            E2eeClientOp::VaultPut { wrapped_by_recovery: Some(Some(w)), .. } => Some(w.clone()),
            _ => None,
        }).expect("dev1 initial wrap");
        let v1 = E2eeVaultRecord {
            version: 1,
            prf_cred_id: Some("old-prf-cred".into()),
            wrapped_by_prf: Some(old_wrap.clone()),
            wrapped_by_recovery: Some(old_wrap),
            keyring: None,
            updated_at: 1000,
        };

        // Second device sees v1 -> Locked.
        let mut dev2 = NativeE2eeManager::open_in_dir(origin, "acc-r", true, tmp.join("d2")).unwrap();
        dev2.handle_server_op(E2eeServerOp::Vault { vault: Some(v1) });
        assert_eq!(dev2.vault_state(), NativeVaultState::Locked);

        // User explicitly resets vault -> fresh Recovery Key + CAS VaultPut(expected_version=1, clearing PRF).
        let (new_rec_key, maybe_op) = dev2.reset_vault().expect("reset_vault must succeed");
        assert_eq!(dev2.vault_state(), NativeVaultState::Ready);
        let (exp_ver, prf_cleared, new_wrap, new_kr) = match maybe_op.expect("VaultPut op") {
            E2eeClientOp::VaultPut {
                expected_version,
                prf_cred_id,
                wrapped_by_prf,
                wrapped_by_recovery: Some(Some(w)),
                keyring: Some(kr),
            } => (expected_version, prf_cred_id == Some(None) && wrapped_by_prf == Some(None), w, kr),
            other => panic!("unexpected VaultPut after reset: {other:?}"),
        };
        assert_eq!(exp_ver, 1);
        assert!(prf_cleared, "reset must clear stale PRF passkey slots");

        // Server commits v2; third device unlocks cleanly using the new recovery key.
        let v2 = E2eeVaultRecord {
            version: 2,
            prf_cred_id: None,
            wrapped_by_prf: None,
            wrapped_by_recovery: Some(new_wrap),
            keyring: new_kr,
            updated_at: 2000,
        };
        dev2.handle_server_op(E2eeServerOp::Vault { vault: Some(v2.clone()) });
        let mut dev3 = NativeE2eeManager::open_in_dir(origin, "acc-r", true, tmp.join("d3")).unwrap();
        dev3.handle_server_op(E2eeServerOp::Vault { vault: Some(v2) });
        assert_eq!(dev3.vault_state(), NativeVaultState::Locked);
        dev3.unlock_with_recovery_key(&new_rec_key).expect("dev3 unlocks reset vault");
        assert_eq!(dev3.vault_state(), NativeVaultState::Ready);

        dev1.wipe_on_logout();
        dev2.wipe_on_logout();
        dev3.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn pre_join_history_classifies_honestly_without_sync_loop_and_outbound_waits_for_rejoin() {
        let tmp = std::env::temp_dir().join(format!(
            "rooftop-e2ee-prejoin-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp);
        let origin = "https://home.rooftop.test";
        let scope = dm_mls_scope(origin, &canonical_dm_conv_key("acc-a", "acc-b"));

        let mut alice =
            NativeE2eeManager::open_in_dir(origin, "acc-a", true, tmp.join("a")).unwrap();
        let mut bob_web =
            NativeE2eeManager::open_in_dir(origin, "acc-b", true, tmp.join("b_web")).unwrap();
        let mut bob_desk =
            NativeE2eeManager::open_in_dir(origin, "acc-b", true, tmp.join("b_desk")).unwrap();

        let _ = alice.on_connected();
        let bob_web_pub = bob_web
            .on_connected()
            .into_iter()
            .find_map(|op| match op {
                E2eeClientOp::PublishDevice {
                    device_id,
                    identity_pub,
                    key_packages,
                } => Some((device_id, identity_pub, key_packages)),
                _ => None,
            })
            .unwrap();
        let bob_desk_pub = bob_desk
            .on_connected()
            .into_iter()
            .find_map(|op| match op {
                E2eeClientOp::PublishDevice {
                    device_id,
                    identity_pub,
                    key_packages,
                } => Some((device_id, identity_pub, key_packages)),
                _ => None,
            })
            .unwrap();

        // Bob's web created a remote vault v1 (so bob_desk enters Locked).
        let bob_vault_init = bob_web.handle_server_op(E2eeServerOp::Vault { vault: None });
        let bob_wrap = bob_vault_init
            .outbound_ops
            .iter()
            .find_map(|op| match op {
                E2eeClientOp::VaultPut {
                    wrapped_by_recovery: Some(Some(w)),
                    ..
                } => Some(w.clone()),
                _ => None,
            })
            .unwrap();
        bob_desk.handle_server_op(E2eeServerOp::Vault {
            vault: Some(E2eeVaultRecord {
                version: 1,
                prf_cred_id: None,
                wrapped_by_prf: None,
                wrapped_by_recovery: Some(bob_wrap),
                keyring: None,
                updated_at: 1000,
            }),
        });
        assert_eq!(bob_desk.vault_state(), NativeVaultState::Locked);

        // Alice bootstraps epoch 1 with ONLY bob_web and sends msg 1 at epoch 1.
        let _ = alice.enqueue_outbound(PendingOutboundE2ee {
            scope: scope.clone(),
            target: "acc-b".into(),
            text: "Sent before desktop updated".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: Some("m1".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: false,
        });
        seed_kt_verified(&mut alice, "acc-b", &bob_web_pub.0, &bob_web_pub.1);
        let boot = alice.handle_server_op(E2eeServerOp::Devices {
            scope: scope.clone(),
            target: "acc-b".into(),
            group_epoch: None,
            events: vec![],
            has_more: false,
            devices: vec![crate::e2ee::E2eeDeviceBundle {
                owner_id: "acc-b".into(),
                device_id: bob_web_pub.0.clone(),
                identity_pub: bob_web_pub.1.clone(),
                key_package: Some(bob_web_pub.2[0].clone()),
                remaining_kps: 1,
            }],
        });
        assert!(boot
            .outbound_ops
            .iter()
            .any(|op| matches!(op, E2eeClientOp::Commit { expected_epoch: 0, .. })));
        let ack1 = alice.handle_server_op(E2eeServerOp::CommitAck {
            scope: scope.clone(),
            target: "acc-b".into(),
            epoch: 1,
        });
        let env_ep1 = ack1.ready_sends[0].envelope.clone();
        assert_eq!(env_ep1.epoch, 1);

        // Unjoined bob_desk before SyncEvents: classifies as Syncing.
        let (dec_before, sync_op) =
            bob_desk.decrypt_envelope(&scope, "acc-a", "acc-a", &env_ep1, 1, "Alice", 1000);
        assert!(dec_before.is_none());
        assert!(matches!(sync_op, Some(E2eeClientOp::Sync { after_epoch: -1, .. })));
        assert_eq!(
            bob_desk.classify_unreadable(&scope, env_ep1.epoch),
            E2eeUnreadableReason::Syncing
        );

        // Empty SyncEvents returns (peers offline): MUST set state_changed=true so UI leaves Syncing!
        let empty_sync = bob_desk.handle_server_op(E2eeServerOp::SyncEvents {
            scope: scope.clone(),
            target: "acc-a".into(),
            current_epoch: Some(1),
            events: vec![],
            has_more: false,
            epoch_gap: false,
        });
        assert!(empty_sync.state_changed);
        assert_eq!(
            bob_desk.classify_unreadable(&scope, env_ep1.epoch),
            E2eeUnreadableReason::PreJoinVaultLocked
        );

        // Place-style manager (with_vault: false) that synced empty must report WaitingForPeerInvite.
        let mut place_dev =
            NativeE2eeManager::open_in_dir(origin, "acc-b", false, tmp.join("b_place")).unwrap();
        let _ = place_dev.on_connected();
        let place_sync = place_dev.handle_server_op(E2eeServerOp::SyncEvents {
            scope: scope.clone(),
            target: "acc-a".into(),
            current_epoch: Some(1),
            events: vec![],
            has_more: false,
            epoch_gap: false,
        });
        assert!(place_sync.state_changed);
        assert_eq!(
            place_dev.classify_unreadable(&scope, 1),
            E2eeUnreadableReason::WaitingForPeerInvite
        );
        place_dev.wipe_on_logout();

        // Alice receives RejoinRequested for bob_desk -> emits FetchDevices.
        let rejoin_step = alice.handle_server_op(E2eeServerOp::RejoinRequested {
            scope: scope.clone(),
            target: "acc-b".into(),
            owner_id: "acc-b".into(),
            device_id: bob_desk_pub.0.clone(),
        });
        assert!(rejoin_step
            .outbound_ops
            .iter()
            .any(|op| matches!(op, E2eeClientOp::FetchDevices { .. })));

        // While FetchDevices for rejoin is in flight, a new outgoing DM MUST queue (not encrypt at stale epoch 1!).
        let queued = alice.enqueue_outbound(PendingOutboundE2ee {
            scope: scope.clone(),
            target: "acc-b".into(),
            text: "Sent while adding desktop".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: Some("m2".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: false,
        });
        assert!(
            queued.ready_sends.is_empty(),
            "must wait for pending rejoin FetchDevices instead of encrypting at stale epoch 1"
        );

        // Devices returns bob_web + bob_desk -> Alice stages ONE add commit (epoch 2) + Welcome for bob_desk.
        seed_kt_verified(&mut alice, "acc-b", &bob_desk_pub.0, &bob_desk_pub.1);
        let add_step = alice.handle_server_op(E2eeServerOp::Devices {
            scope: scope.clone(),
            target: "acc-b".into(),
            group_epoch: Some(1),
            events: vec![],
            has_more: false,
            devices: vec![
                crate::e2ee::E2eeDeviceBundle {
                    owner_id: "acc-b".into(),
                    device_id: bob_web_pub.0.clone(),
                    identity_pub: bob_web_pub.1.clone(),
                    key_package: None,
                    remaining_kps: 1,
                },
                crate::e2ee::E2eeDeviceBundle {
                    owner_id: "acc-b".into(),
                    device_id: bob_desk_pub.0.clone(),
                    identity_pub: bob_desk_pub.1.clone(),
                    key_package: Some(bob_desk_pub.2[0].clone()),
                    remaining_kps: 1,
                },
            ],
        });
        let welcome_ep2 = add_step
            .outbound_ops
            .iter()
            .find_map(|op| match op {
                E2eeClientOp::Commit {
                    expected_epoch: 1,
                    welcome: Some(w),
                    ..
                } => Some(w.clone()),
                _ => None,
            })
            .expect("alice must commit epoch 2 welcome for bob_desk");
        let ack2 = alice.handle_server_op(E2eeServerOp::CommitAck {
            scope: scope.clone(),
            target: "acc-b".into(),
            epoch: 2,
        });
        // Brand-new device added in one commit must NOT trigger an extra FetchDevices round-trip!
        assert!(!ack2
            .outbound_ops
            .iter()
            .any(|op| matches!(op, E2eeClientOp::FetchDevices { .. })));
        let env_ep2 = ack2.ready_sends[0].envelope.clone();
        assert_eq!(env_ep2.epoch, 2);

        // bob_desk receives Welcome (epoch 2) with Alice & bob_web KT verified: decrypts epoch 2 cleanly!
        seed_kt_verified(&mut bob_desk, "acc-a", alice.device_id(), &alice.client.identity_pub_b64());
        seed_kt_verified(&mut bob_desk, "acc-b", &bob_web_pub.0, &bob_web_pub.1);
        bob_desk.handle_server_op(E2eeServerOp::Welcome {
            scope: scope.clone(),
            target: "acc-a".into(),
            epoch: 2,
            sender_owner: "acc-a".into(),
            sender_device: alice.device_id().to_string(),
            welcome: welcome_ep2,
            target_credential: bob_desk.client.own_credential().to_string(),
        });
        let (dec2, _) =
            bob_desk.decrypt_envelope(&scope, "acc-a", "acc-a", &env_ep2, 2, "Alice", 2000);
        assert_eq!(dec2.expect("epoch 2 decrypts").text, "Sent while adding desktop");

        // Trying to decrypt pre-join epoch 1 MUST emit ZERO Sync ops and classify honestly!
        let (dec1_again, sync_ep1) =
            bob_desk.decrypt_envelope(&scope, "acc-a", "acc-a", &env_ep1, 1, "Alice", 1000);
        assert!(dec1_again.is_none());
        assert!(
            sync_ep1.is_none(),
            "past epoch <= current_epoch must NEVER emit a useless Sync op"
        );
        assert_eq!(
            bob_desk.classify_unreadable(&scope, env_ep1.epoch),
            E2eeUnreadableReason::PreJoinVaultLocked
        );

        // After resetting vault (now Ready, without epoch 1 key), pre-join epoch 1 classifies as PreJoinNoKey.
        let _ = bob_desk.reset_vault().unwrap();
        assert_eq!(
            bob_desk.classify_unreadable(&scope, env_ep1.epoch),
            E2eeUnreadableReason::PreJoinNoKey
        );

        alice.wipe_on_logout();
        bob_web.wipe_on_logout();
        bob_desk.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn welcome_before_losing_bootstrap_cas_conflict_preserves_joined_group() {
        let tmp = std::env::temp_dir().join(format!(
            "rooftop-e2ee-race-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let mut alice = NativeE2eeManager::open_in_dir(
            "https://race.rooftop.test",
            "acc-a",
            false,
            tmp.join("alice"),
        )
        .unwrap();
        let mut bob = NativeE2eeManager::open_in_dir(
            "https://race.rooftop.test",
            "acc-b",
            false,
            tmp.join("bob"),
        )
        .unwrap();
        let scope = dm_mls_scope("https://race.rooftop.test", &canonical_dm_conv_key("acc-a", "acc-b"));
        let alice_kps = alice.client.generate_key_packages(2).unwrap();
        let bob_kps = bob.client.generate_key_packages(2).unwrap();

        // Both Alice and Bob fetch devices simultaneously while groupEpoch is None -> both stage bootstrap commits!
        let _ = alice.request_device_sync(&scope, "acc-b");
        let _ = bob.request_device_sync(&scope, "acc-a");

        let (a_dev, a_pub) = (alice.device_id().to_string(), alice.client.identity_pub_b64());
        let (b_dev, b_pub) = (bob.device_id().to_string(), bob.client.identity_pub_b64());
        seed_kt_verified(&mut alice, "acc-a", &a_dev, &a_pub);
        seed_kt_verified(&mut alice, "acc-b", &b_dev, &b_pub);
        seed_kt_verified(&mut bob, "acc-a", &a_dev, &a_pub);
        seed_kt_verified(&mut bob, "acc-b", &b_dev, &b_pub);

        let alice_boot = alice.handle_server_op(E2eeServerOp::Devices {
            scope: scope.clone(),
            target: "acc-b".into(),
            devices: vec![
                crate::e2ee::E2eeDeviceBundle {
                    owner_id: "acc-a".into(),
                    device_id: alice.device_id().to_string(),
                    identity_pub: alice.client.identity_pub_b64().to_string(),
                    key_package: None,
                    remaining_kps: 2,
                },
                crate::e2ee::E2eeDeviceBundle {
                    owner_id: "acc-b".into(),
                    device_id: bob.device_id().to_string(),
                    identity_pub: bob.client.identity_pub_b64().to_string(),
                    key_package: Some(bob_kps[0].clone()),
                    remaining_kps: 1,
                },
            ],
            group_epoch: None,
            events: vec![],
            has_more: false,
        });
        assert!(alice_boot
            .outbound_ops
            .iter()
            .any(|op| matches!(op, E2eeClientOp::Commit { is_bootstrap: Some(true), .. })));

        let bob_boot = bob.handle_server_op(E2eeServerOp::Devices {
            scope: scope.clone(),
            target: "acc-a".into(),
            devices: vec![
                crate::e2ee::E2eeDeviceBundle {
                    owner_id: "acc-b".into(),
                    device_id: bob.device_id().to_string(),
                    identity_pub: bob.client.identity_pub_b64().to_string(),
                    key_package: None,
                    remaining_kps: 2,
                },
                crate::e2ee::E2eeDeviceBundle {
                    owner_id: "acc-a".into(),
                    device_id: alice.device_id().to_string(),
                    identity_pub: alice.client.identity_pub_b64().to_string(),
                    key_package: Some(alice_kps[0].clone()),
                    remaining_kps: 1,
                },
            ],
            group_epoch: None,
            events: vec![],
            has_more: false,
        });
        let bob_welcome = bob_boot
            .outbound_ops
            .iter()
            .find_map(|op| match op {
                E2eeClientOp::Commit { welcome: Some(w), .. } => Some(w.clone()),
                _ => None,
            })
            .expect("bob must emit bootstrap welcome");

        // Bob wins CAS on server -> Bob commits epoch 1 and server delivers Bob's Welcome to Alice BEFORE Alice's CasConflict!
        bob.handle_server_op(E2eeServerOp::CommitAck {
            scope: scope.clone(),
            target: "acc-a".into(),
            epoch: 1,
        });
        alice.handle_server_op(E2eeServerOp::Welcome {
            scope: scope.clone(),
            target: "acc-b".into(),
            epoch: 1,
            sender_owner: "acc-b".into(),
            sender_device: bob.device_id().to_string(),
            welcome: bob_welcome.clone(),
            target_credential: alice.client.own_credential().to_string(),
        });
        assert_eq!(alice.session_info(&scope).map(|s| s.epoch), Some(1));

        // 1ms later, Alice's losing bootstrap CasConflict arrives with the same epoch-1 welcome:
        // Alice MUST NOT drop her newly joined epoch-1 group!
        alice.handle_server_op(E2eeServerOp::CasConflict {
            scope: scope.clone(),
            target: "acc-b".into(),
            current_epoch: 1,
            events: vec![E2eeMlsStoredEvent {
                id: 1,
                scope: scope.clone(),
                epoch: 1,
                kind: "welcome".into(),
                sender_owner: "acc-b".into(),
                sender_device: bob.device_id().to_string(),
                payload: bob_welcome,
                created_at: 1,
            }],
            has_more: false,
        });

        let alice_info = alice.session_info(&scope).expect("alice must keep epoch-1 group after CasConflict");
        let bob_info = bob.session_info(&scope).expect("bob has epoch-1 group");
        assert_eq!(alice_info.epoch, 1);
        assert_eq!(alice_info.safety_code, bob_info.safety_code);

        // Both encrypt & decrypt cleanly on epoch 1!
        let bob_send = bob.enqueue_outbound(PendingOutboundE2ee {
            scope: scope.clone(),
            target: "acc-a".into(),
            text: "race survived".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: None,
            persona: Some(serde_json::from_value(serde_json::json!({
                "name":"Private alias", "handle":"real", "avatar":"secret", "color":"#123456",
                "style":{"font":"terminal", "bold":true}
            })).unwrap()),
            edit_msg_id: None,
            require_e2ee: true,
        });
        let env = bob_send.ready_sends[0].envelope.clone();
        let (dec, _) = alice.decrypt_envelope(&scope, "acc-b", "acc-b", &env, 10, "Bob", 100);
        let received = dec.expect("alice decrypts bob message");
        assert_eq!(received.text, "race survived");
        let p = received.appearance.unwrap().into_persona();
        assert_eq!(p.color.as_deref(), Some("#123456"));
        assert_eq!(p.style.unwrap().font, Some(crate::profiles::ChatFont::Terminal));
        assert!(p.name.is_empty() && p.handle.is_none() && p.avatar.is_none());

        alice.wipe_on_logout();
        bob.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn kt_gate_blocks_unverified_devices_rejects_mitm_kp_and_blocks_replay_and_verifies_signed_toggle() {
        let tmp = std::env::temp_dir().join(format!(
            "rooftop-e2ee-hardening-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let origin = "https://hardening.rooftop.test";
        let scope = dm_mls_scope(origin, &canonical_dm_conv_key("acc-a", "acc-b"));

        let mut alice = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.join("a")).unwrap();
        let mut bob = NativeE2eeManager::open_in_dir(origin, "acc-b", false, tmp.join("b")).unwrap();
        let _ = alice.on_connected();
        let bob_ops = bob.on_connected();
        let bob_kp = match &bob_ops[0] {
            E2eeClientOp::PublishDevice { key_packages, .. } => key_packages[0].clone(),
            _ => panic!("expected PublishDevice"),
        };

        // 1. Unverified Devices MUST gate on KtProof (NEVER emit Commit before KT verifies!).
        let _ = alice.enqueue_outbound(PendingOutboundE2ee {
            scope: scope.clone(),
            target: "acc-b".into(),
            text: "gated behind KT".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: Some("kt-1".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: true,
        });
        let gated = alice.handle_server_op(E2eeServerOp::Devices {
            scope: scope.clone(),
            target: "acc-b".into(),
            group_epoch: None,
            events: vec![],
            has_more: false,
            devices: vec![crate::e2ee::E2eeDeviceBundle {
                owner_id: "acc-b".into(),
                device_id: bob.device_id().to_string(),
                identity_pub: bob.client.identity_pub_b64(),
                key_package: Some(bob_kp.clone()),
                remaining_kps: 11,
            }],
        });
        assert!(
            gated.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::KtProof { owner_id, .. } if owner_id == "acc-b")),
            "must request KtProof before committing unverified devices"
        );
        assert!(
            !gated.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::Commit { .. })),
            "must NOT stage Commit before KT proof verifies"
        );

        // 2. Server refusing `kt_proof` via E2eeError MUST fail closed (block pending send + emit kt_alerts).
        let err_out = alice.handle_server_op(E2eeServerOp::E2eeError {
            code: "unauthorized".into(),
            detail: None,
            scope: None,
            op_name: Some("kt_proof".into()),
        });
        assert_eq!(err_out.blocked_errors.len(), 1);
        assert_eq!(err_out.kt_alerts[0].1, KtAlertCode::ProofRefused);

        // 3. MITM KeyPackage substitution: Bob's real identityPub is KT-verified, but server serves
        //    an attacker KeyPackage with Bob's exact credential -> MUST fail closed + alert!
        let attacker = MessagingMlsClient::new("acc-b", bob.device_id()).unwrap();
        let evil_kp = attacker.generate_key_packages(1).unwrap()[0].clone();
        seed_kt_verified(&mut alice, "acc-b", bob.device_id(), &bob.client.identity_pub_b64());
        let _ = alice.enqueue_outbound(PendingOutboundE2ee {
            scope: scope.clone(),
            target: "acc-b".into(),
            text: "must not encrypt to attacker".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: Some("mitm-1".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: true,
        });
        let mitm_out = alice.handle_server_op(E2eeServerOp::Devices {
            scope: scope.clone(),
            target: "acc-b".into(),
            group_epoch: None,
            events: vec![],
            has_more: false,
            devices: vec![crate::e2ee::E2eeDeviceBundle {
                owner_id: "acc-b".into(),
                device_id: bob.device_id().to_string(),
                identity_pub: bob.client.identity_pub_b64(),
                key_package: Some(evil_kp),
                remaining_kps: 11,
            }],
        });
        assert_eq!(mitm_out.blocked_errors.len(), 1);
        assert_eq!(mitm_out.kt_alerts[0].1, KtAlertCode::Mismatch);
        assert!(!mitm_out.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::Commit { .. })));

        // 4. Signed DM toggle verification + monotonic watermark + pinned DM persistence across restart.
        alice.pin_dm_e2ee("acc-b");
        let (dev_id, sig) = bob.sign_dm_toggle(&scope, false, 1_798_000_000_000).unwrap();
        assert!(alice.verify_dm_toggle(&scope, "acc-b", &dev_id, false, 1_798_000_000_000, &sig));
        assert!(!alice.verify_dm_toggle(&scope, "acc-b", &dev_id, true, 1_798_000_000_000, &sig));
        alice.record_dm_toggle_ts("acc-b", 1_798_000_000_000);
        assert_eq!(alice.last_dm_toggle_ts("acc-b"), 1_798_000_000_000);

        // 5. C1: Forged Welcome with unknown `sender_owner` + ghost leaf `acc-b:d-evil` MUST NOT join or flush sends!
        let alice_kp = alice.client.generate_key_packages(1).unwrap().pop().unwrap();
        let bob_kp_for_evil = bob.client.generate_key_packages(1).unwrap().pop().unwrap();
        let mut evil_bob = MessagingMlsClient::new("acc-b", "d-evil").unwrap();
        evil_bob.create_group(&scope).unwrap();
        let evil_commit = evil_bob
            .stage_sync_devices(
                &scope,
                &[
                    PendingDeviceKeyPackage {
                        account_id: "acc-b".into(),
                        device_id: bob.device_id().to_string(),
                        key_package: bob_kp_for_evil,
                        expected_identity_pub: Some(bob.client.identity_pub_b64()),
                    },
                    PendingDeviceKeyPackage {
                        account_id: "acc-a".into(),
                        device_id: alice.device_id().to_string(),
                        key_package: alice_kp,
                        expected_identity_pub: Some(alice.client.identity_pub_b64()),
                    },
                ],
                &[],
            )
            .unwrap()
            .commit
            .unwrap();
        let _ = alice.enqueue_outbound(PendingOutboundE2ee {
            scope: scope.clone(),
            target: "acc-b".into(),
            text: "never leak to ghost leaf".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: Some("c1-desk".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: true,
        });
        let c1_out = alice.handle_server_op(E2eeServerOp::Welcome {
            scope: scope.clone(),
            target: "acc-b".into(),
            epoch: 2,
            sender_owner: "unknown-attacker-owner".into(),
            sender_device: "d-bogus".into(),
            welcome: evil_commit.welcome_b64.unwrap(),
            target_credential: alice.client.own_credential().to_string(),
        });
        assert!(c1_out.ready_sends.is_empty(), "forged Welcome must NEVER flush pending sends");
        assert!(alice.session_info(&scope).is_none(), "forged Welcome must NEVER join group");
        assert!(
            c1_out.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::KtProof { owner_id, .. } if owner_id == "acc-b")),
            "must demand KT proof for account inside Welcome regardless of bogus sender_owner"
        );

        // 6. M3: Live edit without `edit_msg_id` MUST be rejected; matching edit & historical reload succeed!
        alice.client.create_group(&scope).unwrap();
        let regular_env = alice.encrypt_payload(&scope, "normal msg", &[], None, None).unwrap();
        let edit_env = alice.encrypt_payload(&scope, "legit edit", &[], Some(55), None).unwrap();
        let (bad_edit, _) = alice.decrypt_envelope_with_mode(
            &scope, "acc-b", "acc-a", &regular_env, 55, "Alice", 1000, true, true,
        );
        assert!(bad_edit.is_none(), "live edit without edit_msg_id must be rejected");
        let (good_edit, _) = alice.decrypt_envelope_with_mode(
            &scope, "acc-b", "acc-a", &edit_env, 55, "Alice", 1000, true, true,
        );
        assert_eq!(good_edit.expect("matching live edit decrypts").text, "legit edit");
        alice.decrypt_cache.clear();
        let (hist_edit, _) = alice.decrypt_envelope_with_mode(
            &scope, "acc-b", "acc-a", &edit_env, 55, "Alice", 1000, false, false,
        );
        assert_eq!(hist_edit.expect("historical reload of edited msg decrypts").text, "legit edit");

        let alice_reopened = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.join("a")).unwrap();
        assert!(alice_reopened.pinned_dm_e2ee().contains("acc-b"));
        assert_eq!(alice_reopened.last_dm_toggle_ts("acc-b"), 1_798_000_000_000);

        alice_reopened.wipe_on_logout();
        bob.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    /// Verified leaves of `acc-a`, in the order of the log: `(device_id, key)`, an empty key for a revocation.
    fn own_list(devices: &[(&str, &str)]) -> (Vec<KtLogLeaf>, BTreeMap<String, String>) {
        let mut active = BTreeMap::new();
        let mut leaves = Vec::new();
        for (index, (device, key)) in devices.iter().enumerate() {
            if key.is_empty() {
                active.remove(*device);
            } else {
                active.insert(device.to_string(), key.to_string());
            }
            leaves.push(KtLogLeaf {
                leaf_index: index as u64,
                ts: 0,
                owner_id: "acc-a".into(),
                device_id: device.to_string(),
                event: if key.is_empty() { "revoke" } else { "publish" }.into(),
                identity_pub: key.to_string(),
                leaf_hash_hex: String::new(),
                inclusion_proof: vec![],
            });
        }
        (leaves, active)
    }

    /// The codes of a check, or `None` when the list is refused.
    fn own_check(mgr: &mut NativeE2eeManager, devices: &[(&str, &str)]) -> Option<Vec<KtAlertCode>> {
        let (leaves, active) = own_list(devices);
        mgr.check_own_devices(&leaves, &active).ok().map(|alerts| alerts.into_iter().map(|alert| alert.0).collect())
    }

    #[test]
    fn own_devices_are_checked_against_what_came_before_this_one() {
        let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-own-devices-{}", std::process::id()));
        let open = || NativeE2eeManager::open_in_dir("https://own.rooftop.test", "acc-a", false, tmp.clone()).unwrap();
        let mut mgr = open();
        let (own, key) = (mgr.device_id().to_string(), mgr.client.identity_pub_b64());
        let (old, me) = (("ios-old", "K1"), (own.as_str(), key.as_str()));

        // Not published yet: a list without us is no reference, and nothing in it is accepted.
        assert_eq!(own_check(&mut mgr, &[old]), None);
        assert!(!mgr.self_checked && mgr.known_self_devices.is_empty());
        // The first check, however late: what came after us is told, even when we are said again after it.
        assert_eq!(own_check(&mut mgr, &[old, me, ("ghost", "G"), me]), Some(vec![KtAlertCode::NewDevice]));
        assert_eq!(own_check(&mut mgr, &[old, me, ("ghost", "G"), me]), Some(vec![]));

        // Checked once, here or before a restart: a list without us is refused and forgets nothing.
        mgr.persist_local().unwrap();
        drop(mgr);
        let mut mgr = open();
        assert_eq!(own_check(&mut mgr, &[]), None);
        assert_eq!(own_check(&mut mgr, &[old]), None);
        assert_eq!(own_check(&mut mgr, &[old, (&own, "OTHER")]), None);
        let known = [old, me, ("ghost", "G")];
        assert_eq!(own_check(&mut mgr, &known), Some(vec![]));
        assert_eq!(own_check(&mut mgr, &[old, me, ("ghost", "G"), ("n1", "A"), ("n2", "B")]), Some(vec![KtAlertCode::NewDevice]));
        assert_eq!(own_check(&mut mgr, &[old, me, ("ios-old", "K2")]), Some(vec![KtAlertCode::Mismatch]));
        // Signed out from another device: we are in the log, revoked, and it is no mismatch.
        assert_eq!(own_check(&mut mgr, &[old, me, ("ios-old", "K2"), (&own, "")]), Some(vec![]));

        // Published but never checked: the same refusal.
        mgr.self_checked = false;
        mgr.self_published = true;
        assert_eq!(own_check(&mut mgr, &[]), None);
        mgr.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn lazy_place_pin_check_skips_plain_servers_and_fails_safe_on_pins_or_corruption() {
        let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-lazy-pin-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let origin = "https://hub.rooftop.test";
        let owner = "acc-lazy";

        // 1. No state file on disk -> false (never opens or publishes on a plain server).
        assert!(!NativeE2eeManager::has_pinned_encrypted_channels_in_dir(origin, owner, &tmp));

        // 2. Existing state file from an older build with zero pinned channels -> still false.
        {
            let mgr = NativeE2eeManager::open_in_dir(origin, owner, false, tmp.clone()).unwrap();
            mgr.persist_local().unwrap();
        }
        assert!(!NativeE2eeManager::has_pinned_encrypted_channels_in_dir(origin, owner, &tmp));

        // 3. Once a channel is pinned -> true (anti-downgrade even if server drops encrypted flag).
        {
            let mut mgr = NativeE2eeManager::open_in_dir(origin, owner, false, tmp.clone()).unwrap();
            mgr.pin_encrypted_channel("ch-secret");
        }
        assert!(NativeE2eeManager::has_pinned_encrypted_channels_in_dir(origin, owner, &tmp));

        // 4. Corrupt state file -> fail-safe true so opening surfaces the error instead of bypassing.
        let state_path = tmp.join(format!("state_{}.json", partition_hash(origin, owner)));
        fs::write(&state_path, "{corrupt json").unwrap();
        assert!(NativeE2eeManager::has_pinned_encrypted_channels_in_dir(origin, owner, &tmp));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn kt_device_platforms_parses_prefixes_without_leaking_ids() {
        assert_eq!(
            kt_device_platforms_from_reason("new device on this account (web-594a0b5f, web-ecf5e731, ios-01829f)"),
            vec!["Web", "iOS"]
        );
        assert_eq!(
            kt_device_platforms_from_reason("New device detected: desktop-3ada0cd1, android-545a6bd1"),
            vec!["Desktop", "Android"]
        );
        assert!(kt_device_platforms_from_reason("new device on this account (ghost-123)").is_empty());
    }

    /// The proof of `owner_id` in a log that holds these `(account, device, key)`, three at most, asked from `from`.
    fn proof_in(
        origin: &str,
        signer: &SignatureKeyPair,
        log: &[(&str, &str, &str)],
        owner_id: &str,
        from: Option<u64>,
    ) -> E2eeServerOp {
        use rooftop_crypto::kt::{encode_hex32, kt_leaf_preimage, kt_sth_transcript, merkle_leaf_hash, merkle_node_hash};
        let hashes: Vec<[u8; 32]> = log
            .iter()
            .enumerate()
            .map(|(i, (owner, device, key))| {
                merkle_leaf_hash(&kt_leaf_preimage(origin, i as u64, 1, "publish", owner, device, key))
            })
            .collect();
        let pair = |h: &[[u8; 32]]| merkle_node_hash(&h[0], &h[1]);
        let (root, inclusion): ([u8; 32], Vec<Vec<[u8; 32]>>) = match &hashes[..] {
            [one] => (*one, vec![vec![]]),
            [a, b] => (pair(&hashes), vec![vec![*b], vec![*a]]),
            [a, b, c] => (merkle_node_hash(&pair(&hashes), c), vec![vec![*b, *c], vec![*a, *c], vec![pair(&hashes)]]),
            _ => unreachable!(),
        };
        let consistency = match (from, &hashes[..]) {
            (None, _) => vec![],
            (Some(from), hashes) if from as usize == hashes.len() => vec![],
            (Some(2), [_, _, c]) => vec![*c],
            _ => unreachable!(),
        };
        let root = encode_hex32(&root);
        let size = log.len() as u64;
        E2eeServerOp::KtProof {
            owner_id: owner_id.into(),
            sth: rooftop_crypto::kt::KtSignedTreeHead {
                v: 1,
                origin: origin.into(),
                tree_size: size,
                root_hash_hex: root.clone(),
                timestamp: 1,
                kt_pub_b64: B64.encode(signer.to_public_vec()),
                sig_b64: B64.encode(signer.sign(&kt_sth_transcript(origin, size, 1, &root)).unwrap()),
            },
            from_tree_size: from,
            consistency_proof: consistency.iter().map(encode_hex32).collect(),
            leaves: log
                .iter()
                .enumerate()
                .filter(|(_, leaf)| leaf.0 == owner_id)
                .map(|(i, (owner, device, key))| KtLogLeaf {
                    leaf_index: i as u64,
                    ts: 1,
                    owner_id: owner.to_string(),
                    device_id: device.to_string(),
                    event: "publish".into(),
                    identity_pub: key.to_string(),
                    leaf_hash_hex: encode_hex32(&hashes[i]),
                    inclusion_proof: inclusion[i].iter().map(encode_hex32).collect(),
                })
                .collect(),
        }
    }

    /// The proof of a log that holds one device of `acc-a`.
    fn proof_of(origin: &str, signer: &SignatureKeyPair, device_id: &str, key: &str) -> E2eeServerOp {
        proof_in(origin, signer, &[("acc-a", device_id, key)], "acc-a", None)
    }

    /// Our first publication got lost, and a friend's proof lands between our two questions.
    #[test]
    fn a_proof_overtaken_by_a_friends_is_asked_again_and_accepted_only_from_there() {
        let origin = "https://overtaken.rooftop.test";
        for rewritten in [false, true] {
            let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-overtaken-{}", std::process::id()));
            let signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
            let mut mgr = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.clone()).unwrap();
            let (own, key) = (mgr.device_id().to_string(), mgr.client.identity_pub_b64());
            let (old, bob) = (("acc-a", "ios-old", "K1"), ("acc-b", "bob", "B"));
            mgr.on_connected();
            mgr.request_kt_proof("acc-a").unwrap();
            mgr.request_kt_proof("acc-b").unwrap();
            mgr.handle_server_op(proof_in(origin, &signer, &[old, bob], "acc-a", None));
            mgr.handle_server_op(proof_in(origin, &signer, &[old, bob], "acc-b", None));
            assert_eq!(mgr.kt_checkpoint.as_ref().unwrap().tree_size, 2);
            // The same server, another past: the question left before the friend's proof cannot show it.
            let bob = if rewritten { ("acc-b", "bob", "EVIL") } else { bob };
            let log = [old, bob, ("acc-a", own.as_str(), key.as_str())];
            mgr.handle_server_op(E2eeServerOp::DevicePublished { device_id: own.clone(), remaining_kps: 50 });

            let overtaken = mgr.handle_server_op(proof_in(origin, &signer, &log, "acc-a", None));
            assert!(overtaken.kt_alerts.is_empty() && mgr.kt_status("acc-a").is_none() && !mgr.self_checked);
            assert!(matches!(overtaken.outbound_ops[..], [E2eeClientOp::KtProof { from_tree_size: Some(2), .. }]));
            assert_eq!(mgr.kt_checkpoint.as_ref().unwrap().tree_size, 2);
            let last = mgr.handle_server_op(proof_in(origin, &signer, &log, "acc-a", Some(2)));
            let codes: Vec<_> = last.kt_alerts.iter().map(|alert| alert.1).collect();
            assert_eq!(codes, if rewritten { vec![KtAlertCode::Mismatch] } else { vec![] });
            assert_eq!(mgr.kt_status("acc-a").unwrap().verified, !rewritten);
            assert_eq!(mgr.self_checked, !rewritten);
            mgr.wipe_on_logout();
            let _ = fs::remove_dir_all(&tmp);
        }
    }

    /// A friend's device is gone while our commit for another one is on its way: the commit does not take it out, so what
    /// waits stays until the next one does.
    #[test]
    fn a_device_gone_during_a_commit_reads_nothing_after_the_ack() {
        let origin = "https://gone-in-flight.rooftop.test";
        let scope = dm_mls_scope(origin, &canonical_dm_conv_key("acc-a", "acc-b"));
        // Told by the log or by the server, with the answer to our commit, or its trace after a reconnection.
        for (told_by_the_log, reconnected) in [(true, false), (false, false), (true, true), (false, true)] {
            let tmp = std::env::temp_dir()
                .join(format!("rooftop-e2ee-gone-{told_by_the_log}-{reconnected}-{}", std::process::id()));
            let signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
            let mut mgr = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.clone()).unwrap();
            let bob = MessagingMlsClient::new("acc-b", "phone").unwrap();
            let tablet = MessagingMlsClient::new("acc-b", "tablet").unwrap();
            let (key, tablet_key) = (bob.identity_pub_b64(), tablet.identity_pub_b64());
            let package = |client: &MessagingMlsClient| client.generate_key_packages(1).unwrap().remove(0);
            mgr.client.create_group(&scope).unwrap();
            mgr.client
                .stage_sync_devices(
                    &scope,
                    &[PendingDeviceKeyPackage {
                        account_id: "acc-b".into(),
                        device_id: "phone".into(),
                        key_package: package(&bob),
                        expected_identity_pub: Some(key.clone()),
                    }],
                    &[],
                )
                .unwrap();
            mgr.client.commit_confirmed(&scope).unwrap();
            let log = [("acc-b", "phone", key.as_str()), ("acc-b", "tablet", tablet_key.as_str())];
            mgr.request_kt_proof("acc-b").unwrap();
            mgr.handle_server_op(proof_in(origin, &signer, &log, "acc-b", None));

            let bundle = |device_id: &str, identity_pub: &str, key_package: Option<String>| crate::e2ee::E2eeDeviceBundle {
                owner_id: "acc-b".into(),
                device_id: device_id.into(),
                identity_pub: identity_pub.into(),
                key_package,
                remaining_kps: 0,
            };
            let listed = |epoch: u64, devices| E2eeServerOp::Devices {
                scope: scope.clone(),
                target: "acc-b".into(),
                group_epoch: Some(epoch),
                events: vec![],
                has_more: false,
                devices,
            };
            let ack = |epoch: u64| E2eeServerOp::CommitAck { scope: scope.clone(), target: "acc-b".into(), epoch };
            let removed = |out: &E2eeStepOutcome| match &out.outbound_ops[..] {
                [E2eeClientOp::Commit { removed_credentials, .. }] => removed_credentials.clone(),
                other => panic!("one commit, not {other:?}"),
            };

            // Our commit for the tablet is in flight, and a message waits behind it.
            let both = vec![bundle("phone", &key, None), bundle("tablet", &tablet_key, Some(package(&tablet)))];
            let adds = mgr.handle_server_op(listed(1, both));
            assert!(removed(&adds).is_empty());
            let waits = mgr.enqueue_outbound(PendingOutboundE2ee {
                scope: scope.clone(),
                target: "acc-b".into(),
                text: "n-1".into(),
                attachments: vec![],
                file_ids: vec![],
                reply: None,
                quiet: false,
                nonce: Some("n-1".into()),
                require_e2ee: true,
                edit_msg_id: None,
                persona: None,
            });
            assert!(waits.ready_sends.is_empty());

            // The phone goes before the answer.
            let old = encode_device_credential("acc-b", "phone");
            let mut told = E2eeStepOutcome::default();
            if told_by_the_log {
                mgr.take_out_outdated(vec![(scope.clone(), old.clone())], &mut told);
            } else {
                told = mgr.handle_server_op(E2eeServerOp::DeviceRevoked {
                    owner_id: "acc-b".into(),
                    device_id: "phone".into(),
                    scope: None,
                });
            }
            assert!(told.ready_sends.is_empty() && told.outbound_ops.is_empty(), "the answer to our commit asks");

            let landed = match &adds.outbound_ops[0] {
                E2eeClientOp::Commit { commit, .. } if reconnected => {
                    mgr.on_connected();
                    E2eeServerOp::SyncEvents {
                        scope: scope.clone(),
                        target: "acc-b".into(),
                        current_epoch: Some(2),
                        events: vec![E2eeMlsStoredEvent {
                            id: 1,
                            scope: scope.clone(),
                            epoch: 2,
                            kind: "commit".into(),
                            sender_owner: "acc-a".into(),
                            sender_device: mgr.device_id().to_string(),
                            payload: commit.clone(),
                            created_at: 1,
                        }],
                        has_more: false,
                        epoch_gap: false,
                    }
                }
                _ => ack(2),
            };
            let acked = mgr.handle_server_op(landed);
            assert!(acked.ready_sends.is_empty(), "the revoked phone would read it");
            assert!(acked.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::FetchDevices { .. })));
            let evicts = mgr.handle_server_op(listed(2, vec![bundle("tablet", &tablet_key, None)]));
            assert!(evicts.ready_sends.is_empty());
            assert_eq!(removed(&evicts), [old.clone()]);
            // Told once more while the commit that takes it out is in flight: that one is enough.
            mgr.take_out_outdated(vec![(scope.clone(), old.clone())], &mut E2eeStepOutcome::default());
            assert_eq!(mgr.handle_server_op(ack(3)).ready_sends.len(), 1);
            assert!(mgr.rejoin_creds.is_empty());
            assert!(mgr.client.snapshot(&scope).unwrap().devices.iter().all(|d| d.credential != old));
            mgr.wipe_on_logout();
            let _ = fs::remove_dir_all(&tmp);
        }
    }

    /// A friend installs the app again: the old key stays in the conversation until someone takes it out.
    #[test]
    fn a_friend_who_installs_again_is_no_tampering() {
        let origin = "https://reinstalled.rooftop.test";
        let scope = dm_mls_scope(origin, &canonical_dm_conv_key("acc-a", "acc-b"));
        for known in [true, false] {
            let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-reinstalled-{known}-{}", std::process::id()));
            let signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
            let mut mgr = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.clone()).unwrap();
            let bob = MessagingMlsClient::new("acc-b", "phone").unwrap();
            let old = bob.identity_pub_b64();
            mgr.client.create_group(&scope).unwrap();
            mgr.client
                .stage_sync_devices(
                    &scope,
                    &[PendingDeviceKeyPackage {
                        account_id: "acc-b".into(),
                        device_id: "phone".into(),
                        key_package: bob.generate_key_packages(1).unwrap()[0].clone(),
                        expected_identity_pub: Some(old.clone()),
                    }],
                    &[],
                )
                .unwrap();
            mgr.client.commit_confirmed(&scope).unwrap();

            let first = if known { old.as_str() } else { "OTHER" };
            let log = [("acc-b", "phone", first), ("acc-b", "phone", "NEW")];
            mgr.request_kt_proof("acc-b").unwrap();
            let told = mgr.handle_server_op(proof_in(origin, &signer, &log, "acc-b", None));
            let codes: Vec<_> = told.kt_alerts.iter().map(|alert| alert.1).collect();
            assert_eq!(codes, if known { vec![] } else { vec![KtAlertCode::Mismatch] });
            assert_eq!(mgr.kt_status("acc-b").unwrap().verified, known);
            let asks = told.outbound_ops.iter().any(|op| matches!(op, E2eeClientOp::FetchDevices { .. }));
            assert_eq!(asks, known, "the old one is on its way out");
            if known {
                // It goes out even when the new one has no KeyPackage yet.
                let listed = mgr.handle_server_op(E2eeServerOp::Devices {
                    scope: scope.clone(),
                    target: "acc-b".into(),
                    group_epoch: Some(1),
                    events: vec![],
                    has_more: false,
                    devices: vec![crate::e2ee::E2eeDeviceBundle {
                        owner_id: "acc-b".into(),
                        device_id: "phone".into(),
                        identity_pub: "NEW".into(),
                        key_package: None,
                        remaining_kps: 0,
                    }],
                });
                let removed: Vec<_> = listed
                    .outbound_ops
                    .iter()
                    .filter_map(|op| match op {
                        E2eeClientOp::Commit { removed_credentials, .. } => Some(removed_credentials.clone()),
                        _ => None,
                    })
                    .collect();
                assert_eq!(removed, [vec![encode_device_credential("acc-b", "phone")]]);
            }
            mgr.wipe_on_logout();
            let _ = fs::remove_dir_all(&tmp);
        }
    }

    /// On a slow network a question is asked twice: both answers may predate our second publication.
    #[test]
    fn an_answer_older_than_our_second_publication_is_no_refusal() {
        let origin = "https://slow.rooftop.test";
        for hidden in [false, true] {
            let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-slow-{}", std::process::id()));
            let signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
            let mut mgr = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.clone()).unwrap();
            let (own, key) = (mgr.device_id().to_string(), mgr.client.identity_pub_b64());
            let without_us = || proof_of(origin, &signer, "ios-old", "K1");
            mgr.on_connected();
            mgr.request_kt_proof("acc-a").unwrap();
            mgr.kt_inflight.clear(); // 15 seconds later
            mgr.request_kt_proof("acc-a").unwrap();
            assert!(mgr.handle_server_op(without_us()).kt_alerts.is_empty());
            let old = mgr.handle_server_op(without_us());
            assert!(old.kt_alerts.is_empty() && mgr.kt_status("acc-a").is_none());
            assert!(matches!(old.outbound_ops[..], [E2eeClientOp::KtProof { .. }]), "published again only once");
            if hidden {
                // The answer to what was asked after it, still without us.
                let told = mgr.handle_server_op(without_us());
                assert_eq!(told.kt_alerts.iter().map(|alert| alert.1).collect::<Vec<_>>(), [KtAlertCode::ProofRefused]);
            } else {
                mgr.handle_server_op(E2eeServerOp::DevicePublished { device_id: own.clone(), remaining_kps: 50 });
                let log = [("acc-a", "ios-old", "K1"), ("acc-a", own.as_str(), key.as_str())];
                for _ in 0..2 {
                    assert!(mgr.handle_server_op(proof_in(origin, &signer, &log, "acc-a", None)).kt_alerts.is_empty());
                }
                assert!(mgr.kt_status("acc-a").unwrap().verified && mgr.self_checked);
            }
            mgr.wipe_on_logout();
            let _ = fs::remove_dir_all(&tmp);
        }
    }

    /// The server keeps quiet about our publication, or refuses it, and shows another device of the account.
    #[test]
    fn a_device_the_log_never_held_accepts_no_other_device_of_the_account() {
        let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-ghost-{}", std::process::id()));
        let origin = "https://ghost.rooftop.test";
        let signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
        let ghost = MessagingMlsClient::new("acc-a", "ghost").unwrap();
        let ghost_key = ghost.identity_pub_b64();
        let scope = dm_mls_scope(origin, &canonical_dm_conv_key("acc-a", "acc-b"));
        // Restarting changes nothing: it neither accepts the device nor goes mute.
        for _ in 0..2 {
            let mut mgr = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.clone()).unwrap();
            mgr.on_connected();
            mgr.enqueue_outbound(PendingOutboundE2ee {
                scope: scope.clone(),
                target: "acc-b".into(),
                text: "secret".into(),
                attachments: vec![],
                file_ids: vec![],
                reply: None,
                quiet: false,
                nonce: Some("n-1".into()),
                persona: None,
                edit_msg_id: None,
                require_e2ee: true,
            });
            mgr.handle_server_op(E2eeServerOp::Devices {
                scope: scope.clone(),
                target: "acc-b".into(),
                group_epoch: None,
                events: vec![],
                has_more: false,
                devices: vec![crate::e2ee::E2eeDeviceBundle {
                    owner_id: "acc-a".into(),
                    device_id: "ghost".into(),
                    identity_pub: ghost_key.clone(),
                    key_package: Some(ghost.generate_key_packages(1).unwrap()[0].clone()),
                    remaining_kps: 5,
                }],
            });
            let again = mgr.handle_server_op(proof_of(origin, &signer, "ghost", &ghost_key));
            assert!(again.kt_alerts.is_empty() && again.blocked_errors.is_empty());
            assert!(matches!(
                again.outbound_ops[..],
                [E2eeClientOp::PublishDevice { .. }, E2eeClientOp::KtProof { .. }]
            ));
            assert!(mgr.kt_status("acc-a").is_none());
            let told = mgr.handle_server_op(proof_of(origin, &signer, "ghost", &ghost_key));
            assert_eq!(told.kt_alerts.iter().map(|alert| alert.1).collect::<Vec<_>>(), [KtAlertCode::ProofRefused]);
            assert_eq!(told.blocked_errors.len(), 1);
            assert!(!mgr.client.has_group(&scope) && !mgr.kt_status("acc-a").unwrap().verified);
            assert!(!mgr.kt_verified_keys.contains_key("acc-a") && !mgr.self_checked);
        }
        // Not for ever: published at last, the account is checked as usual.
        let mut mgr = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.clone()).unwrap();
        for _ in 0..2 {
            mgr.handle_server_op(proof_of(origin, &signer, "ghost", &ghost_key));
        }
        let (own, key) = (mgr.device_id().to_string(), mgr.client.identity_pub_b64());
        mgr.handle_server_op(E2eeServerOp::DevicePublished { device_id: own.clone(), remaining_kps: 50 });
        let checked = mgr.handle_server_op(proof_of(origin, &signer, &own, &key));
        assert!(checked.kt_alerts.is_empty() && mgr.kt_status("acc-a").unwrap().verified && mgr.self_checked);
        mgr.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    /// The server refuses what is too much at once, and says nothing of the accounts by that.
    #[test]
    fn too_many_proofs_at_once_accuse_no_one_and_are_asked_again_later() {
        let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-burst-{}", std::process::id()));
        let origin = "https://burst.rooftop.test";
        let signer = SignatureKeyPair::new(SignatureScheme::ED25519).unwrap();
        let mut mgr = NativeE2eeManager::open_in_dir(origin, "acc-a", false, tmp.clone()).unwrap();
        mgr.on_connected();
        let owners = ["acc-b", "acc-c", "acc-d"];
        let friends = owners.map(|owner| MessagingMlsClient::new(owner, "dev").unwrap());
        let keys = [0, 1, 2].map(|i: usize| friends[i].identity_pub_b64());
        let log = [0, 1, 2].map(|i: usize| (owners[i], "dev", keys[i].as_str()));
        let scope = dm_mls_scope(origin, "g:team");
        mgr.enqueue_outbound(PendingOutboundE2ee {
            scope: scope.clone(),
            target: "g:team".into(),
            text: "salut".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: Some("n-1".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: true,
        });
        let asked = mgr.handle_server_op(E2eeServerOp::Devices {
            scope: scope.clone(),
            target: "g:team".into(),
            group_epoch: None,
            events: vec![],
            has_more: false,
            devices: [0, 1, 2]
                .map(|i: usize| crate::e2ee::E2eeDeviceBundle {
                    owner_id: owners[i].into(),
                    device_id: "dev".into(),
                    identity_pub: keys[i].clone(),
                    key_package: Some(friends[i].generate_key_packages(1).unwrap()[0].clone()),
                    remaining_kps: 5,
                })
                .into(),
        });
        assert_eq!(asked.outbound_ops.len(), 3);
        mgr.handle_server_op(proof_in(origin, &signer, &log, "acc-b", None));
        for _ in 0..2 {
            let refused = mgr.handle_server_op(E2eeServerOp::E2eeError {
                code: "rate_limited".into(),
                detail: None,
                scope: None,
                op_name: Some("kt_proof".into()),
            });
            assert!(refused.kt_alerts.is_empty() && refused.blocked_errors.is_empty() && refused.outbound_ops.is_empty());
        }
        assert!(mgr.kt_status("acc-b").unwrap().verified);
        assert!(mgr.kt_status("acc-c").is_none() && mgr.kt_status("acc-d").is_none());
        // Devices that come after the refusal wait as long as those it found waiting, and no longer.
        let late = dm_mls_scope(origin, "acc-c");
        mgr.enqueue_outbound(PendingOutboundE2ee {
            scope: late.clone(),
            target: "acc-c".into(),
            text: "salut".into(),
            attachments: vec![],
            file_ids: vec![],
            reply: None,
            quiet: false,
            nonce: Some("n-2".into()),
            persona: None,
            edit_msg_id: None,
            require_e2ee: true,
        });
        let after = mgr.handle_server_op(E2eeServerOp::Devices {
            scope: late.clone(),
            target: "acc-c".into(),
            group_epoch: None,
            events: vec![],
            has_more: false,
            devices: vec![crate::e2ee::E2eeDeviceBundle {
                owner_id: "acc-c".into(),
                device_id: "dev".into(),
                identity_pub: keys[1].clone(),
                key_package: Some(friends[1].generate_key_packages(1).unwrap()[0].clone()),
                remaining_kps: 5,
            }],
        });
        assert!(after.outbound_ops.is_empty() && after.blocked_errors.is_empty());
        for (ago, given_back) in [(2, 0), (3, 1)] {
            mgr.inflight_fetch.clear();
            mgr.pending_devices_by_scope.get_mut(&late).unwrap().received_at = Instant::now() - INFLIGHT_OP_TTL * ago;
            assert_eq!(mgr.tick_timeouts().blocked_errors.len(), given_back);
        }
        assert!(!mgr.has_pending_nonce("n-2") && mgr.has_pending_nonce("n-1"));
        // Not at once, even when something else asks; then one by one.
        assert!(mgr.tick_timeouts().outbound_ops.is_empty() && mgr.request_kt_proof("acc-c").is_none());
        let start = Instant::now() + Duration::from_secs(11);
        for (at, owner) in [(0, "acc-c"), (2, "acc-d")] {
            let mut out = E2eeStepOutcome::default();
            mgr.ask_refused_again(start + Duration::from_secs(at), &mut out);
            mgr.ask_refused_again(start + Duration::from_secs(at), &mut out);
            assert!(matches!(&out.outbound_ops[..], [E2eeClientOp::KtProof { owner_id, .. }] if owner_id == owner));
        }
        // The message waits longer than usual, not for ever.
        let received = |mgr: &mut NativeE2eeManager, ago: u32| {
            mgr.inflight_fetch.clear();
            mgr.pending_devices_by_scope.get_mut(&scope).unwrap().received_at = Instant::now() - INFLIGHT_OP_TTL * ago;
            mgr.tick_timeouts().blocked_errors.len()
        };
        assert_eq!(received(&mut mgr, 2), 0);
        mgr.handle_server_op(proof_in(origin, &signer, &log, "acc-c", Some(3)));
        let last = mgr.handle_server_op(proof_in(origin, &signer, &log, "acc-d", Some(3)));
        assert!(last.kt_alerts.is_empty());
        assert!(matches!(last.outbound_ops[..], [E2eeClientOp::Commit { .. }]));
        mgr.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn a_state_from_an_older_version_keeps_its_own_devices() {
        let tmp = std::env::temp_dir().join(format!("rooftop-e2ee-own-upgrade-{}", std::process::id()));
        let open = || NativeE2eeManager::open_in_dir("https://own.rooftop.test", "acc-a", false, tmp.clone()).unwrap();
        for checked in [true, false] {
            let mut mgr = open();
            let (own, key) = (mgr.device_id().to_string(), mgr.client.identity_pub_b64());
            let (me, old, ghost) = ((own.as_str(), key.as_str()), ("ios-old", "K1"), ("ghost", "G"));
            if checked {
                assert_eq!(own_check(&mut mgr, &[old, me]), Some(vec![]));
            }
            mgr.persist_local().unwrap();
            let path = mgr.state_path.clone();
            drop(mgr);
            let mut state: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            state.as_object_mut().unwrap().remove("self_checked").unwrap();
            fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();
            let mut mgr = open();
            assert_eq!(mgr.self_checked, checked);
            // Told either way: from the reference it kept, or from the place in the log.
            assert_eq!(own_check(&mut mgr, &[old, me, ghost]), Some(vec![KtAlertCode::NewDevice]));
            mgr.wipe_on_logout();
        }
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn replay_binding_covers_zero_msg_id() {
        let tmp = std::env::temp_dir().join(format!(
            "rooftop-e2ee-replay0-{}",
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let mut mgr = NativeE2eeManager::open_in_dir("https://replay.rooftop.test", "acc-a", false, tmp.clone()).unwrap();
        let scope = dm_mls_scope("https://replay.rooftop.test", &canonical_dm_conv_key("acc-a", "acc-b"));
        mgr.client.create_group(&scope).unwrap();
        let env = mgr.encrypt_payload(&scope, "secret", &[], None, None).unwrap();
        // Decrypting at msg_id = 0 binds the envelope to id 0; replaying under another id MUST fail.
        let (first, _) = mgr.decrypt_envelope_with_mode(&scope, "acc-b", "acc-a", &env, 0, "Alice", 1000, true, false);
        assert_eq!(first.expect("first decrypt at msg_id=0 succeeds").text, "secret");
        mgr.decrypt_cache.clear();
        let (replayed, _) = mgr.decrypt_envelope_with_mode(&scope, "acc-b", "acc-a", &env, 42, "Alice", 1001, true, false);
        assert!(replayed.is_none(), "replaying an envelope originally seen at msg_id=0 under msg_id=42 must be rejected");
        mgr.wipe_on_logout();
        let _ = fs::remove_dir_all(&tmp);
    }
}
