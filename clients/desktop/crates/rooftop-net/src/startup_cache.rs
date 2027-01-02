use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static CACHE_GEN: AtomicU64 = AtomicU64::new(0);
static CACHE_IO_LOCK: Mutex<()> = Mutex::new(());

/// Current cache clear/logout generation counter (prevents in-flight background writes from
/// resurrecting a cache cleared on sign-out or session revocation).
pub fn current_generation() -> u64 {
    CACHE_GEN.load(Ordering::Acquire)
}

use crate::home::{DirectNote, DmGroup, FriendPerson, SpaceEntry};
use rooftop_core::{
    protocol::{Category, Channel, CustomEmoji, Member, Message, Role, ServerInfo},
    store::{same_server_url, write_atomic_private},
};

pub const CACHE_VERSION: u32 = 2;
pub const MAX_CACHE_AGE_MS: u64 = 30 * 24 * 60 * 60 * 1000;
pub const MAX_DISK_SPACES: usize = 16;
pub const MAX_CACHED_CHANNELS_PER_SPACE: usize = 20;
pub const MAX_CACHED_DM_THREADS: usize = 24;
pub const MAX_CACHED_MSGS_PER_THREAD: usize = 50;
pub const MAX_CACHED_MEMBERS: usize = 500;

/// Stable one-way SHA-256 fingerprint of the account cookie (never persists the raw token).
pub fn account_fingerprint(cookie: &str) -> String {
    sha256_hex(cookie.trim().as_bytes())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn canonical_server_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_ascii_lowercase()
}

pub fn account_fp_prefix16(acct_fp: &str) -> &str {
    let len = acct_fp.len().min(16);
    &acct_fp[..len]
}

pub fn space_url_hash16(server_url: &str) -> Option<String> {
    let canon = canonical_server_url(server_url);
    if canon.is_empty() {
        return None;
    }
    let hex = sha256_hex(canon.as_bytes());
    Some(hex[..16].to_string())
}

pub fn cache_root_dir() -> PathBuf {
    let mut p = rooftop_core::store::cache_root()
        .or_else(rooftop_core::store::config_root)
        .unwrap_or_else(|| PathBuf::from("."));
    p.push("rooftop-native");
    p
}

pub fn cache_v2_dir(base: &Path) -> PathBuf {
    base.join("cache-v2")
}

pub fn legacy_cache_path(base: &Path) -> PathBuf {
    base.join("startup-cache.json")
}

pub fn account_dir(base: &Path, acct_fp: &str) -> PathBuf {
    cache_v2_dir(base).join(account_fp_prefix16(acct_fp))
}

pub fn home_cache_path(base: &Path, acct_fp: &str) -> PathBuf {
    account_dir(base, acct_fp).join("home.json")
}

pub fn spaces_dir(base: &Path, acct_fp: &str) -> PathBuf {
    account_dir(base, acct_fp).join("spaces")
}

pub fn space_cache_path(base: &Path, acct_fp: &str, server_url: &str) -> Option<PathBuf> {
    let hash = space_url_hash16(server_url)?;
    Some(spaces_dir(base, acct_fp).join(format!("{hash}.json")))
}

#[cfg(unix)]
fn tighten_dir_permissions(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
}

#[cfg(not(unix))]
fn tighten_dir_permissions(_dir: &Path) {}

/// Zero-plaintext E2EE sanitizer for room messages: whenever `e2ee` is present, never persist
/// decrypted text, decrypted attachment descriptors, or decrypted persona appearance on disk.
pub fn sanitize_e2ee_message(msg: &mut Message) {
    if msg.e2ee.is_some() {
        msg.text.clear();
        msg.files = None;
        msg.persona = None;
    }
}

/// Zero-plaintext E2EE sanitizer for DM notes: whenever `e2ee` is present, never persist
/// decrypted text, decrypted attachment descriptors, or decrypted persona appearance on disk.
pub fn sanitize_e2ee_note(note: &mut DirectNote) {
    if note.e2ee.is_some() {
        note.text.clear();
        note.files = None;
        note.persona = None;
    }
}

/// Keep at most `max_threads` threads (prioritizing `primary_id`) and the last
/// `MAX_CACHED_MSGS_PER_THREAD` messages in each thread.
pub fn trim_thread_map<T: Clone>(
    source: &HashMap<String, Vec<T>>,
    primary_id: Option<&str>,
    max_threads: usize,
    last_ts: impl Fn(&T) -> u64,
) -> HashMap<String, Vec<T>> {
    let mut scored: Vec<(&String, bool, u64)> = source
        .iter()
        .filter(|(_, list)| !list.is_empty())
        .map(|(id, list)| {
            let is_primary = primary_id.is_some_and(|p| p == id.as_str());
            let newest = list.iter().map(&last_ts).max().unwrap_or(0);
            (id, is_primary, newest)
        })
        .collect();
    scored.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.0.cmp(b.0))
    });

    let mut out = HashMap::new();
    for (id, _, _) in scored.into_iter().take(max_threads) {
        if let Some(list) = source.get(id) {
            let start = list.len().saturating_sub(MAX_CACHED_MSGS_PER_THREAD);
            out.insert(id.clone(), list[start..].to_vec());
        }
    }
    out
}

/// Local-first Home snapshot for a signed-in account (`cache-v2/<acct_fp_prefix16>/home.json`).
///
/// Rehydrates the server rail, friends, group DMs, and recent DM threads on frame 1 (and offline).
/// Never stores raw session cookies or decrypted E2EE plaintext.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct HomeCache {
    pub version: u32,
    pub saved_at_ms: u64,
    pub account_fingerprint: String,
    pub home_me: Option<String>,
    pub my_avatar: Option<String>,
    pub left_tab: String,
    pub active_kind: String,
    pub last_server_url: Option<String>,
    pub last_dm: Option<String>,
    pub spaces: Vec<SpaceEntry>,
    pub friends: Vec<FriendPerson>,
    pub dm_groups: Vec<DmGroup>,
    pub dm_notes: HashMap<String, Vec<DirectNote>>,
    pub dm_has_more: HashMap<String, bool>,
    #[serde(default)]
    pub dm_synced_id: HashMap<String, u64>,
    #[serde(default)]
    pub dm_synced_at_ms: HashMap<String, u64>,
}

impl Default for HomeCache {
    fn default() -> Self {
        Self {
            version: CACHE_VERSION,
            saved_at_ms: 0,
            account_fingerprint: String::new(),
            home_me: None,
            my_avatar: None,
            left_tab: "rooms".to_string(),
            active_kind: "place".to_string(),
            last_server_url: None,
            last_dm: None,
            spaces: Vec::new(),
            friends: Vec::new(),
            dm_groups: Vec::new(),
            dm_notes: HashMap::new(),
            dm_has_more: HashMap::new(),
            dm_synced_id: HashMap::new(),
            dm_synced_at_ms: HashMap::new(),
        }
    }
}

impl HomeCache {
    /// Strip live presence/unread flags, enforce thread/message caps, and zero all E2EE plaintext.
    pub fn sanitize(&mut self) {
        self.version = CACHE_VERSION;
        for s in &mut self.spaces {
            s.unread = 0;
            s.mentions = 0;
        }
        for f in &mut self.friends {
            f.online = false;
            f.room = None;
            f.base = None;
            f.unread = 0;
            f.status = None;
        }
        for g in &mut self.dm_groups {
            g.unread = 0;
        }
        if let Some(ref fid) = self.last_dm {
            let valid = self.friends.iter().any(|f| &f.id == fid)
                || self.dm_groups.iter().any(|g| &g.id == fid);
            if !valid {
                self.last_dm = None;
            }
        }
        self.dm_notes = trim_thread_map(
            &self.dm_notes,
            self.last_dm.as_deref(),
            MAX_CACHED_DM_THREADS,
            |n| n.at.max(n.id),
        );
        for list in self.dm_notes.values_mut() {
            for note in list.iter_mut() {
                sanitize_e2ee_note(note);
            }
        }
        self.dm_has_more.retain(|k, _| self.dm_notes.contains_key(k));
        self.dm_synced_id.retain(|k, _| self.dm_notes.contains_key(k));
        self.dm_synced_at_ms.retain(|k, _| self.dm_notes.contains_key(k));
        if self
            .last_server_url
            .as_deref()
            .is_some_and(|u| u.trim().is_empty())
        {
            self.last_server_url = None;
        }
    }

    pub fn is_valid_for(&self, cookie: &str, now_ms: u64) -> bool {
        if self.version != CACHE_VERSION {
            return false;
        }
        if cookie.trim().is_empty() {
            return false;
        }
        if self.account_fingerprint != account_fingerprint(cookie) {
            return false;
        }
        if self.saved_at_ms == 0 || now_ms.saturating_sub(self.saved_at_ms) > MAX_CACHE_AGE_MS {
            return false;
        }
        true
    }

    pub fn save_to_base(&mut self, base: &Path) -> std::io::Result<()> {
        if self.account_fingerprint.len() < 16 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "missing account fingerprint",
            ));
        }
        self.sanitize();
        let path = home_cache_path(base, &self.account_fingerprint);
        let bytes = serde_json::to_vec(self)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        write_atomic_private(&path, &bytes)?;
        if let Some(parent) = path.parent() {
            tighten_dir_permissions(parent);
        }
        // Remove legacy v1 file once v2 is persisted so stale v1 data never lingers.
        let _ = std::fs::remove_file(legacy_cache_path(base));
        Ok(())
    }

    pub fn save_sync(&mut self) {
        let _guard = CACHE_IO_LOCK.lock();
        let _ = self.save_to_base(&cache_root_dir());
    }

    pub fn save_if_generation(&mut self, expected_gen: u64) {
        let _ = self.save_to_base_if_generation(&cache_root_dir(), expected_gen);
    }

    pub fn save_to_base_if_generation(
        &mut self,
        base: &Path,
        expected_gen: u64,
    ) -> std::io::Result<bool> {
        let _guard = CACHE_IO_LOCK.lock();
        if CACHE_GEN.load(Ordering::Acquire) != expected_gen {
            return Ok(false);
        }
        self.save_to_base(base)?;
        Ok(true)
    }

    pub fn load_from_base(base: &Path, cookie: &str, now_ms: u64) -> Option<Self> {
        if cookie.trim().is_empty() {
            return None;
        }
        let fp = account_fingerprint(cookie);
        let path = home_cache_path(base, &fp);
        let raw = std::fs::read_to_string(&path).ok()?;
        let mut parsed: Self = serde_json::from_str(&raw).ok()?;
        if !parsed.is_valid_for(cookie, now_ms) {
            return None;
        }
        parsed.sanitize();
        Some(parsed)
    }

    pub fn load_for(cookie: &str, now_ms: u64) -> Option<Self> {
        Self::load_from_base(&cache_root_dir(), cookie, now_ms)
    }
}

/// Local-first per-server snapshot (`cache-v2/<acct_fp_prefix16>/spaces/<url_sha256_16>.json`).
///
/// Rehydrates server info, channels, categories, roles, custom emojis, bounded members, and recent
/// channel messages on frame 0 during server switches and offline cold launches.
/// Never stores raw session cookies or decrypted E2EE plaintext.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SpaceDiskCache {
    pub version: u32,
    pub saved_at_ms: u64,
    pub account_fingerprint: String,
    pub server_url: String,
    pub me: Option<String>,
    pub info: Option<ServerInfo>,
    pub channels: Vec<Channel>,
    pub categories: Vec<Category>,
    pub roles: Vec<Role>,
    pub custom_emojis: Vec<CustomEmoji>,
    pub members: Vec<Member>,
    pub last_room: Option<String>,
    pub messages: HashMap<String, Vec<Message>>,
    pub room_has_more: HashMap<String, bool>,
    #[serde(default)]
    pub room_synced_id: HashMap<String, u64>,
    #[serde(default)]
    pub room_synced_at_ms: HashMap<String, u64>,
    pub room_reads: HashMap<String, u64>,
}

impl Default for SpaceDiskCache {
    fn default() -> Self {
        Self {
            version: CACHE_VERSION,
            saved_at_ms: 0,
            account_fingerprint: String::new(),
            server_url: String::new(),
            me: None,
            info: None,
            channels: Vec::new(),
            categories: Vec::new(),
            roles: Vec::new(),
            custom_emojis: Vec::new(),
            members: Vec::new(),
            last_room: None,
            messages: HashMap::new(),
            room_has_more: HashMap::new(),
            room_synced_id: HashMap::new(),
            room_synced_at_ms: HashMap::new(),
            room_reads: HashMap::new(),
        }
    }
}

fn primary_text_channel_for(channels: &[Channel], last_room: Option<&str>) -> Option<String> {
    let rid = last_room?;
    let ch = channels.iter().find(|c| c.id == rid)?;
    if ch.kind == "text" {
        return Some(ch.id.clone());
    }
    if let Some(tid) = ch.text_id.as_deref() {
        if channels.iter().any(|c| c.id == tid && c.kind == "text") {
            return Some(tid.to_string());
        }
    }
    channels
        .iter()
        .find(|c| c.kind == "text" && c.name == ch.name)
        .map(|c| c.id.clone())
        .or_else(|| Some(rid.to_string()))
}

impl SpaceDiskCache {
    /// Strip ephemeral rooms, live watch/radio/voice/presence fields, bound channels/messages/members,
    /// and zero all E2EE plaintext (text, files, and persona).
    pub fn sanitize(&mut self) {
        self.version = CACHE_VERSION;
        if let Some(ref mut info) = self.info {
            info.online = None;
            info.voice = None;
        }
        self.channels.retain(|c| c.ephemeral != Some(true));
        for ch in &mut self.channels {
            ch.watch = None;
            ch.radio = None;
            ch.voice_started_at = None;
        }
        if let Some(ref rid) = self.last_room {
            if !self.channels.iter().any(|c| &c.id == rid) {
                self.last_room = None;
            }
        }
        if !self.channels.is_empty() {
            let valid_ch: HashSet<&str> = self.channels.iter().map(|c| c.id.as_str()).collect();
            self.messages.retain(|cid, _| valid_ch.contains(cid.as_str()));
            self.room_reads.retain(|cid, _| valid_ch.contains(cid.as_str()));
        }
        let primary_text = primary_text_channel_for(&self.channels, self.last_room.as_deref());
        self.messages = trim_thread_map(
            &self.messages,
            primary_text.as_deref(),
            MAX_CACHED_CHANNELS_PER_SPACE,
            |m| m.at.max(m.id),
        );
        for list in self.messages.values_mut() {
            for msg in list.iter_mut() {
                sanitize_e2ee_message(msg);
            }
        }
        self.room_has_more
            .retain(|cid, _| self.messages.contains_key(cid));
        self.room_synced_id
            .retain(|cid, _| self.messages.contains_key(cid));
        self.room_synced_at_ms
            .retain(|cid, _| self.messages.contains_key(cid));

        // Sanitize and bound members (prioritizing self + cached message authors + admins/mods).
        let msg_authors: HashSet<String> = self
            .messages
            .values()
            .flat_map(|list| list.iter().map(|m| m.author.clone()))
            .collect();
        for m in &mut self.members {
            m.online = false;
            m.voice = None;
            m.status = None;
        }
        if self.members.len() > MAX_CACHED_MEMBERS {
            let me_id = self.me.as_deref();
            self.members.sort_by(|a, b| {
                let rank = |m: &Member| -> u8 {
                    if me_id == Some(m.id.as_str()) {
                        0
                    } else if msg_authors.contains(&m.id) {
                        1
                    } else if m.admin || m.is_mod == Some(true) || m.mod_role == Some(true) {
                        2
                    } else {
                        3
                    }
                };
                rank(a).cmp(&rank(b)).then_with(|| a.id.cmp(&b.id))
            });
            self.members.truncate(MAX_CACHED_MEMBERS);
        }
    }

    pub fn is_valid_for(&self, cookie: &str, server_url: &str, now_ms: u64) -> bool {
        if self.version != CACHE_VERSION {
            return false;
        }
        if cookie.trim().is_empty() || server_url.trim().is_empty() {
            return false;
        }
        if self.account_fingerprint != account_fingerprint(cookie) {
            return false;
        }
        if !same_server_url(&self.server_url, server_url) {
            return false;
        }
        if self.saved_at_ms == 0 || now_ms.saturating_sub(self.saved_at_ms) > MAX_CACHE_AGE_MS {
            return false;
        }
        true
    }

    pub fn save_to_base(&mut self, base: &Path) -> std::io::Result<()> {
        if self.account_fingerprint.len() < 16 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "missing account fingerprint",
            ));
        }
        let Some(path) = space_cache_path(base, &self.account_fingerprint, &self.server_url) else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "empty server_url",
            ));
        };
        self.sanitize();
        let bytes = serde_json::to_vec(self)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        write_atomic_private(&path, &bytes)?;
        if let Some(dir) = path.parent() {
            tighten_dir_permissions(dir);
            if let Some(acct) = dir.parent() {
                tighten_dir_permissions(acct);
            }
            prune_oldest_space_files(dir, &path, MAX_DISK_SPACES);
        }
        Ok(())
    }

    pub fn save_sync(&mut self) {
        let _guard = CACHE_IO_LOCK.lock();
        let _ = self.save_to_base(&cache_root_dir());
    }

    pub fn save_if_generation(&mut self, expected_gen: u64) {
        let _ = self.save_to_base_if_generation(&cache_root_dir(), expected_gen);
    }

    pub fn save_to_base_if_generation(
        &mut self,
        base: &Path,
        expected_gen: u64,
    ) -> std::io::Result<bool> {
        let _guard = CACHE_IO_LOCK.lock();
        if CACHE_GEN.load(Ordering::Acquire) != expected_gen {
            return Ok(false);
        }
        self.save_to_base(base)?;
        Ok(true)
    }

    pub fn load_from_base(
        base: &Path,
        cookie: &str,
        server_url: &str,
        now_ms: u64,
    ) -> Option<Self> {
        if cookie.trim().is_empty() || server_url.trim().is_empty() {
            return None;
        }
        let fp = account_fingerprint(cookie);
        let path = space_cache_path(base, &fp, server_url)?;
        let raw = std::fs::read_to_string(&path).ok()?;
        let mut parsed: Self = serde_json::from_str(&raw).ok()?;
        if !parsed.is_valid_for(cookie, server_url, now_ms) {
            return None;
        }
        parsed.sanitize();
        Some(parsed)
    }

    pub fn load_for(cookie: &str, server_url: &str, now_ms: u64) -> Option<Self> {
        Self::load_from_base(&cache_root_dir(), cookie, server_url, now_ms)
    }
}

#[derive(Deserialize)]
struct SavedAtHeader {
    #[serde(default)]
    saved_at_ms: u64,
}

fn read_space_saved_at_ms(path: &Path) -> u64 {
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(hdr) = serde_json::from_str::<SavedAtHeader>(&raw) {
            if hdr.saved_at_ms > 0 {
                return hdr.saved_at_ms;
            }
        }
    }
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn prune_oldest_space_files(dir: &Path, keep_path: &Path, max_files: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(PathBuf, bool, u64)> = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let is_keep = path == keep_path;
        let ts = if is_keep {
            u64::MAX
        } else {
            read_space_saved_at_ms(&path)
        };
        entries.push((path, is_keep, ts));
    }
    if entries.len() <= max_files {
        return;
    }
    // Sort newest first (always keeping the file we just saved), then remove the tail.
    entries.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.0.cmp(&b.0))
    });
    for (path, _, _) in entries.into_iter().skip(max_files) {
        let _ = std::fs::remove_file(path);
    }
}

pub fn load_home(cookie: &str, now_ms: u64) -> Option<HomeCache> {
    HomeCache::load_for(cookie, now_ms)
}

pub fn load_space(cookie: &str, server_url: &str, now_ms: u64) -> Option<SpaceDiskCache> {
    SpaceDiskCache::load_for(cookie, server_url, now_ms)
}

/// Remove a single space's cached snapshot from disk (e.g. when refused, left, or evicted).
pub fn remove_space(cookie: &str, server_url: &str) {
    remove_space_in_base(&cache_root_dir(), cookie, server_url);
}

pub fn remove_space_in_base(base: &Path, cookie: &str, server_url: &str) {
    if cookie.trim().is_empty() || server_url.trim().is_empty() {
        return;
    }
    let _guard = CACHE_IO_LOCK.lock();
    let fp = account_fingerprint(cookie);
    if let Some(path) = space_cache_path(base, &fp, server_url) {
        let _ = std::fs::remove_file(path);
    }
}

/// Wipe the entire v2 cache directory and any legacy `startup-cache.json`, bumping `CACHE_GEN`
/// under `CACHE_IO_LOCK` so in-flight background writes can never resurrect cleared data.
pub fn clear() {
    clear_in_base(&cache_root_dir());
}

pub fn clear_in_base(base: &Path) {
    let _guard = CACHE_IO_LOCK.lock();
    CACHE_GEN.fetch_add(1, Ordering::AcqRel);
    let _ = std::fs::remove_dir_all(cache_v2_dir(base));
    let _ = std::fs::remove_file(legacy_cache_path(base));
}

#[cfg(test)]
mod tests {
    use super::*;
    use rooftop_core::{
        e2ee::EncryptedMessageEnvelope,
        profiles::MessagePersona,
        protocol::{FileRef, RadioState, VoiceState, WatchState},
    };

    fn unique_test_dir(tag: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "rooftop-cache-v2-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn dummy_e2ee_env() -> EncryptedMessageEnvelope {
        EncryptedMessageEnvelope {
            v: 1,
            suite: "mls-xwing-dm-v1".into(),
            epoch: 3,
            sender_device: "dev-1".into(),
            iv_b64: "bm9uY2U=".into(),
            ct_b64: "Y2lwaGVydGV4dA==".into(),
            sig_b64: "c2ln".into(),
        }
    }

    fn dummy_persona() -> MessagePersona {
        MessagePersona {
            id: Some("alt-1".into()),
            name: "Secret Alias".into(),
            handle: Some("secret_handle".into()),
            avatar: Some("secret-avatar-id".into()),
            color: Some("#ff00aa".into()),
            style: None,
        }
    }

    fn dummy_file_ref() -> FileRef {
        FileRef {
            id: "secret-file".into(),
            name: Some("secret.png".into()),
            mime: "image/png".into(),
            size: Some(1234),
            width: 100,
            height: 100,
            poster: None,
            spoiler: None,
            alt: Some("secret alt".into()),
            encrypted: Some(true),
        }
    }

    fn sample_member(id: &str, name: &str, online: bool) -> Member {
        Member {
            id: id.into(),
            name: name.into(),
            admin: false,
            mod_role: None,
            is_mod: None,
            platform_owner: None,
            rooftop_team: None,
            profile_banner: None,
            early26: None,
            o4b: None,
            werewolf: None,
            banned: None,
            ban_note: None,
            online,
            status: Some("away".into()),
            avatar: None,
            mood: None,
            color: None,
            handle: None,
            account_handle: None,
            player: None,
            left: None,
            role_ids: None,
            bot: None,
            client_version: None,
            voice: online.then(|| VoiceState {
                channel: "r1".into(),
                muted: false,
                deafened: false,
                server_deafened: None,
                screen: None,
                cam: None,
                listen: None,
                reconnecting: None,
                layers: None,
                no_clips: None,
                recording: None,
            }),
        }
    }

    fn sample_msg(id: u64, ch: &str, author: &str, text: &str, encrypted: bool) -> Message {
        Message {
            id,
            channel: ch.into(),
            author: author.into(),
            name: "Nora".into(),
            text: text.into(),
            at: 1000 + id,
            files: encrypted.then(|| vec![dummy_file_ref()]),
            reactions: None,
            reply: None,
            wizz: None,
            sound: None,
            heard: None,
            event: None,
            embeds: None,
            webhook: None,
            edited: None,
            quiet: None,
            nonce: None,
            persona: encrypted.then(dummy_persona),
            e2ee: encrypted.then(dummy_e2ee_env),
        }
    }

    fn sample_note(id: u64, from: &str, text: &str, encrypted: bool) -> DirectNote {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "from": from,
            "name": "Heri",
            "text": text,
            "at": 2000 + id,
            "files": encrypted.then(|| vec![dummy_file_ref()]),
            "persona": encrypted.then(dummy_persona),
            "e2ee": encrypted.then(dummy_e2ee_env),
        }))
        .expect("direct note")
    }

    fn sample_space(cookie: &str, server: &str, now_ms: u64) -> SpaceDiskCache {
        let mut ch_voice: Channel = serde_json::from_value(serde_json::json!({
            "id": "r1",
            "name": "Salon",
            "kind": "voice",
            "position": 0,
            "textId": "t1",
            "voiceStartedAt": 1700000000000u64
        }))
        .unwrap();
        ch_voice.watch = Some(WatchState {
            video_id: "vid1".into(),
            provider: None,
            kind: None,
            title: "Clip".into(),
            playing: true,
            at_ms: 500,
            updated_at: now_ms,
            live: None,
            by: "u2".into(),
            host_only: None,
            queue: vec![],
        });
        ch_voice.radio = Some(RadioState {
            url: "https://radio.example/stream".into(),
            preset_id: None,
            title: "LoFi".into(),
            genre: None,
            by: "u2".into(),
            host_only: None,
            started_at: now_ms,
        });
        let ch_eph: Channel = serde_json::from_value(serde_json::json!({
            "id": "r_eph", "name": "Temp", "kind": "voice", "position": 1, "ephemeral": true
        }))
        .unwrap();
        let ch_text: Channel = serde_json::from_value(serde_json::json!({
            "id": "t1", "name": "Salon", "kind": "text", "position": 0
        }))
        .unwrap();
        let info: ServerInfo = serde_json::from_value(serde_json::json!({
            "app": "rooftop",
            "protocol": 2,
            "name": "Squad",
            "online": 42,
            "voice": 7
        }))
        .unwrap();
        let mut messages = HashMap::new();
        messages.insert(
            "t1".into(),
            vec![
                sample_msg(10, "t1", "u2", "Salut en clair", false),
                sample_msg(11, "t1", "u2", "TOP_SECRET_ROOM_PLAINTEXT", true),
            ],
        );
        let mut room_has_more = HashMap::new();
        room_has_more.insert("t1".into(), true);
        let mut room_reads = HashMap::new();
        room_reads.insert("t1".into(), 10);

        SpaceDiskCache {
            version: CACHE_VERSION,
            saved_at_ms: now_ms,
            account_fingerprint: account_fingerprint(cookie),
            server_url: server.to_string(),
            me: Some("u1".into()),
            info: Some(info),
            channels: vec![ch_voice, ch_eph, ch_text],
            categories: vec![Category {
                id: "cat1".into(),
                name: "Général".into(),
                position: 0,
            }],
            roles: vec![Role {
                id: "role1".into(),
                name: "Admin".into(),
                color: "#ffaa00".into(),
                badge: None,
                icon: None,
                position: 0,
                hoist: true,
                perms: 1,
                is_default: None,
                is_system: None,
            }],
            custom_emojis: vec![],
            members: vec![
                sample_member("u1", "Alice", true),
                sample_member("u2", "Nora", true),
            ],
            last_room: Some("r1".into()),
            messages,
            room_has_more,
            room_synced_id: HashMap::new(),
            room_synced_at_ms: HashMap::new(),
            room_reads,
        }
    }

    fn sample_home(cookie: &str, now_ms: u64) -> HomeCache {
        let mut dm_notes = HashMap::new();
        dm_notes.insert(
            "f1".into(),
            vec![
                sample_note(1, "f1", "Coucou", false),
                sample_note(2, "f1", "TOP_SECRET_DM_PLAINTEXT", true),
            ],
        );
        let mut dm_has_more = HashMap::new();
        dm_has_more.insert("f1".into(), true);
        HomeCache {
            version: CACHE_VERSION,
            saved_at_ms: now_ms,
            account_fingerprint: account_fingerprint(cookie),
            home_me: Some("h1".into()),
            my_avatar: Some("preset:2".into()),
            left_tab: "rooms".into(),
            active_kind: "dm".into(),
            last_server_url: Some("https://squad.rooftop.gg".into()),
            last_dm: Some("f1".into()),
            spaces: vec![SpaceEntry {
                slug: "squad".into(),
                name: "Squad".into(),
                kind: "mine".into(),
                talked: 100,
                added: 50,
                access: "private".into(),
                owner: Some(true),
                icon: None,
                banner: None,
                unread: 9,
                mentions: 3,
            }],
            friends: vec![FriendPerson {
                id: "f1".into(),
                name: "Heri".into(),
                display_name: None,
                online: true,
                status: Some("online".into()),
                mood: Some("AFK".into()),
                mood_emoji: None,
                mood_until: None,
                color: None,
                avatar: None,
                room: Some("Salon".into()),
                base: Some("https://squad.rooftop.gg".into()),
                unread: 4,
                last_at: 2002,
                blocked: false,
                official: false,
                rooftop_team: false,
                profile_banner: None,
                early26: false,
                o4b: false,
                werewolf: false,
            }],
            dm_groups: vec![DmGroup {
                id: "g:1".into(),
                name: "Squad".into(),
                icon: None,
                owner: Some("h1".into()),
                people: vec![],
                unread: 5,
                last_at: 2005,
            }],
            dm_notes,
            dm_has_more,
            dm_synced_id: HashMap::new(),
            dm_synced_at_ms: HashMap::new(),
        }
    }

    #[test]
    fn multi_server_roundtrip_isolation_and_zero_e2ee_plaintext() {
        let dir = unique_test_dir("roundtrip");
        let now = 1_800_000_000_000u64;

        let mut home = sample_home("cookie-alice", now);
        home.save_to_base(&dir).unwrap();

        let mut sp_hub = sample_space("cookie-alice", "https://hub.rooftop.gg/", now);
        let mut sp_squad = sample_space("cookie-alice", "https://squad.rooftop.gg/", now + 1000);
        sp_hub.save_to_base(&dir).unwrap();
        sp_squad.save_to_base(&dir).unwrap();

        let fp = account_fingerprint("cookie-alice");
        let home_disk = std::fs::read_to_string(home_cache_path(&dir, &fp)).unwrap();
        let squad_disk = std::fs::read_to_string(
            space_cache_path(&dir, &fp, "https://squad.rooftop.gg").unwrap(),
        )
        .unwrap();

        // Raw cookie and E2EE plaintext (text, files, persona) must NEVER appear on disk!
        for raw in [&home_disk, &squad_disk] {
            assert!(!raw.contains("cookie-alice"), "raw cookie leaked");
            assert!(!raw.contains("TOP_SECRET_"), "E2EE text plaintext leaked");
            assert!(!raw.contains("Secret Alias"), "E2EE persona name leaked");
            assert!(!raw.contains("secret-avatar-id"), "E2EE persona avatar leaked");
            assert!(!raw.contains("secret-file"), "E2EE attachment descriptor leaked");
        }

        // Home reload verifies live presence/unread stripped & E2EE note sanitized
        let loaded_home = HomeCache::load_from_base(&dir, "cookie-alice", now + 5000).unwrap();
        assert_eq!(loaded_home.spaces.len(), 1);
        assert_eq!(loaded_home.spaces[0].unread, 0);
        assert_eq!(loaded_home.spaces[0].mentions, 0);
        assert!(!loaded_home.friends[0].online);
        assert!(loaded_home.friends[0].room.is_none());
        assert!(loaded_home.friends[0].base.is_none());
        assert_eq!(loaded_home.friends[0].unread, 0);
        assert_eq!(loaded_home.dm_groups[0].unread, 0);
        assert_eq!(loaded_home.dm_has_more.get("f1"), Some(&true));
        let enc_note = &loaded_home.dm_notes["f1"][1];
        assert!(enc_note.e2ee.is_some());
        assert!(enc_note.text.is_empty());
        assert!(enc_note.files.is_none());
        assert!(enc_note.persona.is_none());

        // Both spaces load independently with normalized URL matching
        let loaded_hub =
            SpaceDiskCache::load_from_base(&dir, "cookie-alice", "HTTPS://HUB.ROOFTOP.GG", now + 5000)
                .expect("hub should load");
        let loaded_squad = SpaceDiskCache::load_from_base(
            &dir,
            "cookie-alice",
            "https://squad.rooftop.gg",
            now + 5000,
        )
        .expect("squad should load");
        assert_eq!(loaded_hub.me.as_deref(), Some("u1"));
        assert_eq!(loaded_squad.channels.len(), 2, "ephemeral channel stripped");
        assert!(loaded_squad.channels.iter().all(|c| c.watch.is_none() && c.radio.is_none() && c.voice_started_at.is_none()));
        assert!(loaded_squad.info.as_ref().unwrap().online.is_none());
        assert!(loaded_squad.info.as_ref().unwrap().voice.is_none());
        assert!(loaded_squad.members.iter().all(|m| !m.online && m.voice.is_none() && m.status.is_none()));
        assert_eq!(loaded_squad.room_has_more.get("t1"), Some(&true));
        assert_eq!(loaded_squad.room_reads.get("t1"), Some(&10));
        let enc_msg = &loaded_squad.messages["t1"][1];
        assert!(enc_msg.e2ee.is_some());
        assert!(enc_msg.text.is_empty());
        assert!(enc_msg.files.is_none());
        assert!(enc_msg.persona.is_none());

        // Cross-account isolation & 30-day TTL
        assert!(HomeCache::load_from_base(&dir, "cookie-bob", now + 5000).is_none());
        assert!(
            SpaceDiskCache::load_from_base(&dir, "cookie-bob", "https://squad.rooftop.gg", now + 5000)
                .is_none()
        );
        assert!(HomeCache::load_from_base(&dir, "cookie-alice", now + MAX_CACHE_AGE_MS + 1).is_none());
        assert!(
            SpaceDiskCache::load_from_base(
                &dir,
                "cookie-alice",
                "https://squad.rooftop.gg",
                now + 1000 + MAX_CACHE_AGE_MS + 1
            )
            .is_none()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn enforces_space_lru_channel_dm_message_and_member_bounds() {
        let dir = unique_test_dir("bounds");
        let now = 1_800_000_000_000u64;

        // 1. MAX_DISK_SPACES = 16 LRU eviction on disk
        for idx in 0..(MAX_DISK_SPACES + 4) {
            let mut sp = sample_space(
                "cookie-lru",
                &format!("https://s{idx}.rooftop.gg"),
                now + (idx as u64) * 1000,
            );
            sp.save_to_base(&dir).unwrap();
        }
        for idx in 0..4 {
            assert!(
                SpaceDiskCache::load_from_base(
                    &dir,
                    "cookie-lru",
                    &format!("https://s{idx}.rooftop.gg"),
                    now + 50_000
                )
                .is_none(),
                "oldest space s{idx} must be evicted"
            );
        }
        for idx in 4..(MAX_DISK_SPACES + 4) {
            assert!(
                SpaceDiskCache::load_from_base(
                    &dir,
                    "cookie-lru",
                    &format!("https://s{idx}.rooftop.gg"),
                    now + 50_000
                )
                .is_some(),
                "recent space s{idx} must be retained"
            );
        }

        // 2. MAX_CACHED_CHANNELS_PER_SPACE = 20, MAX_CACHED_MSGS_PER_THREAD = 50, MAX_CACHED_MEMBERS = 500
        let mut big = SpaceDiskCache {
            version: CACHE_VERSION,
            saved_at_ms: now + 99_000,
            account_fingerprint: account_fingerprint("cookie-lru"),
            server_url: "https://big.rooftop.gg".into(),
            me: Some("self-999".into()),
            last_room: Some("ch0".into()),
            ..Default::default()
        };
        for c in 0..(MAX_CACHED_CHANNELS_PER_SPACE + 8) {
            let cid = format!("ch{c}");
            big.channels.push(
                serde_json::from_value(serde_json::json!({
                    "id": cid, "name": cid, "kind": "text", "position": c as i64
                }))
                .unwrap(),
            );
            let msgs: Vec<Message> = (0..(MAX_CACHED_MSGS_PER_THREAD as u64 + 20))
                .map(|m| sample_msg((c as u64) * 100 + m + 1, &cid, "author-777", "hi", false))
                .collect();
            big.messages.insert(cid.clone(), msgs);
            big.room_has_more.insert(cid, true);
        }
        for m in 0..(MAX_CACHED_MEMBERS + 120) {
            big.members.push(sample_member(&format!("u-{m:04}"), "Member", false));
        }
        big.members.push(sample_member("self-999", "Me", true));
        big.members.push(sample_member("author-777", "Author", false));
        big.sanitize();
        assert_eq!(big.messages.len(), MAX_CACHED_CHANNELS_PER_SPACE);
        assert!(big.messages.contains_key("ch0"), "primary channel must be kept");
        assert_eq!(big.messages["ch0"].len(), MAX_CACHED_MSGS_PER_THREAD);
        assert_eq!(big.room_has_more.len(), MAX_CACHED_CHANNELS_PER_SPACE);
        assert_eq!(big.members.len(), MAX_CACHED_MEMBERS);
        assert!(big.members.iter().any(|m| m.id == "self-999"), "self must be prioritized");
        assert!(big.members.iter().any(|m| m.id == "author-777"), "cached message author must be prioritized");

        // 3. MAX_CACHED_DM_THREADS = 24
        let mut home = sample_home("cookie-lru", now + 99_000);
        home.last_dm = Some("f0".into());
        home.friends.clear();
        home.dm_notes.clear();
        for i in 0..(MAX_CACHED_DM_THREADS + 6) {
            let fid = format!("f{i}");
            home.friends.push(FriendPerson {
                id: fid.clone(),
                name: fid.clone(),
                display_name: None,
                online: false,
                status: None,
                mood: None,
                mood_emoji: None,
                mood_until: None,
                color: None,
                avatar: None,
                room: None,
                base: None,
                unread: 0,
                last_at: i as u64,
                blocked: false,
                official: false,
                rooftop_team: false,
                profile_banner: None,
                early26: false,
                o4b: false,
                werewolf: false,
            });
            let notes: Vec<DirectNote> = (0..(MAX_CACHED_MSGS_PER_THREAD as u64 + 15))
                .map(|m| sample_note((i as u64) * 100 + m + 1, &fid, "yo", false))
                .collect();
            home.dm_notes.insert(fid.clone(), notes);
            home.dm_has_more.insert(fid, true);
        }
        home.sanitize();
        assert_eq!(home.dm_notes.len(), MAX_CACHED_DM_THREADS);
        assert!(home.dm_notes.contains_key("f0"), "primary DM must be kept");
        assert_eq!(home.dm_notes["f0"].len(), MAX_CACHED_MSGS_PER_THREAD);
        assert_eq!(home.dm_has_more.len(), MAX_CACHED_DM_THREADS);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_space_and_clear_with_generation_guard() {
        let dir = unique_test_dir("evict");
        let now = 1_800_000_000_000u64;

        // Seed legacy v1 file + v2 home + 2 spaces
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(legacy_cache_path(&dir), b"{}").unwrap();
        let mut home = sample_home("cookie-alice", now);
        let mut sp1 = sample_space("cookie-alice", "https://one.rooftop.gg", now);
        let mut sp2 = sample_space("cookie-alice", "https://two.rooftop.gg", now);
        home.save_to_base(&dir).unwrap();
        sp1.save_to_base(&dir).unwrap();
        sp2.save_to_base(&dir).unwrap();
        assert!(!legacy_cache_path(&dir).exists(), "saving v2 home removes legacy v1 cache");

        // Evicting one space leaves home + other space intact
        remove_space_in_base(&dir, "cookie-alice", "https://one.rooftop.gg/");
        assert!(SpaceDiskCache::load_from_base(&dir, "cookie-alice", "https://one.rooftop.gg", now + 10).is_none());
        assert!(SpaceDiskCache::load_from_base(&dir, "cookie-alice", "https://two.rooftop.gg", now + 10).is_some());
        assert!(HomeCache::load_from_base(&dir, "cookie-alice", now + 10).is_some());

        // Capture generation before sign-out clear, then verify stale writes cannot resurrect data
        std::fs::write(legacy_cache_path(&dir), b"{}").unwrap();
        let gen_before_clear = current_generation();
        clear_in_base(&dir);
        assert!(!cache_v2_dir(&dir).exists());
        assert!(!legacy_cache_path(&dir).exists());

        assert!(!home.save_to_base_if_generation(&dir, gen_before_clear).unwrap());
        assert!(!sp2.save_to_base_if_generation(&dir, gen_before_clear).unwrap());
        assert!(!cache_v2_dir(&dir).exists(), "stale generation write must not resurrect cleared cache");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
