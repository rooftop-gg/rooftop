//! The outbox across a restart: the queue and its files, one folder per account, everything sealed (AES-256-GCM) under a
//! key of this computer, so that nothing written in an encrypted conversation is in clear on the disk. Written by one
//! thread, in order: the window never waits for the disk. Signing out erases the folder, its key included.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::time::Duration;

use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{LineState, OutFile, Pending, Up, normalize_server_url};

/// What is kept at most; past it a message waits in memory only.
pub const MAX_MESSAGES: usize = 200;
pub const MAX_BYTES: u64 = 512 * 1024 * 1024;
/// A message nobody asked for again in a month is let go.
const MAX_AGE_MS: u64 = 30 * 24 * 60 * 60 * 1000;

#[derive(Serialize, Deserialize)]
struct KeptFile {
    key: String,
    name: String,
    mime: String,
    width: u32,
    height: u32,
    spoiler: bool,
    alt: Option<String>,
    up: Option<Up>,
    refused: Option<String>,
    #[serde(default)]
    disk_path: Option<String>,
    #[serde(default)]
    size_hint: u64,
}

#[derive(Serialize, Deserialize)]
struct Kept {
    nonce: String,
    dm: bool,
    place: String,
    #[serde(default)]
    owner: String,
    target: String,
    text: String,
    files: Vec<KeptFile>,
    reply: Option<u64>,
    quiet: bool,
    sealed: bool,
    persona: Option<crate::profiles::MessagePersona>,
    at_ms: u64,
    asked_ms: u64,
    refused: bool,
    #[serde(default)]
    refusal_code: Option<String>,
    #[serde(default)]
    refusal_wait: Option<u32>,
}

enum Order {
    File { owner: String, key: String, bytes: Arc<Vec<u8>> },
    Queue { owner: String, json: Vec<u8>, files: HashSet<String> },
    Wipe,
    Flush(mpsc::Sender<()>),
}

/// The folder, and the thread that writes in it.
pub struct Disk {
    root: PathBuf,
    orders: mpsc::Sender<Order>,
    given: HashSet<String>,
}

/// Local data, never the roaming profile of Windows.
pub fn default_root() -> Option<PathBuf> {
    Some(crate::store::data_root()?.join("rooftop-native").join("outbox"))
}

fn folder(root: &Path, owner: &str) -> PathBuf {
    root.join(Sha256::digest(owner.as_bytes()).iter().take(12).map(|b| format!("{b:02x}")).collect::<String>())
}

fn cipher(root: &Path) -> Result<Aes256Gcm> {
    let path = root.join("key");
    let raw = match std::fs::read(&path) {
        Ok(raw) if raw.len() == 32 => raw,
        _ => {
            let fresh = Aes256Gcm::generate_key(OsRng).to_vec();
            crate::store::write_atomic_private(&path, &fresh).context("keep the outbox key")?;
            fresh
        }
    };
    Aes256Gcm::new_from_slice(&raw).map_err(|_| anyhow!("outbox key"))
}

/// `what` ties the bytes to their owner and their name: a file moved elsewhere does not open.
fn seal(cipher: &Aes256Gcm, what: &str, msg: &[u8]) -> Result<Vec<u8>> {
    let iv = Aes256Gcm::generate_nonce(OsRng);
    let sealed = cipher.encrypt(&iv, Payload { msg, aad: what.as_bytes() }).map_err(|_| anyhow!("seal"))?;
    Ok([iv.as_slice(), &sealed].concat())
}

fn open(cipher: &Aes256Gcm, what: &str, raw: &[u8]) -> Result<Vec<u8>> {
    let (iv, sealed) = raw.split_at_checked(12).context("cut short")?;
    cipher.decrypt(Nonce::from_slice(iv), Payload { msg: sealed, aad: what.as_bytes() }).map_err(|_| anyhow!("not ours, or damaged"))
}

/// A key of ours names a file: never a path.
fn file_name(key: &str) -> Option<String> {
    (!key.is_empty() && key.len() <= 80 && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).then(|| format!("f-{key}"))
}

fn obey(root: &Path, order: Order) -> Result<()> {
    match order {
        Order::File { owner, key, bytes } => {
            let name = file_name(&key).context("file name")?;
            let sealed = seal(&cipher(root)?, &format!("{owner}/{name}"), &bytes)?;
            crate::store::write_atomic_private(&folder(root, &owner).join(name), &sealed)?;
        }
        Order::Queue { owner, json, files } => {
            let here = folder(root, &owner);
            if files.is_empty() && json == b"[]" {
                if here.exists() {
                    std::fs::remove_dir_all(&here)?;
                }
                return Ok(());
            }
            let sealed = seal(&cipher(root)?, &format!("{owner}/queue"), &json)?;
            crate::store::write_atomic_private(&here.join("queue"), &sealed)?;
            for entry in std::fs::read_dir(&here)?.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name != "queue" && !name.strip_prefix("f-").is_some_and(|key| files.contains(key)) {
                    std::fs::remove_file(entry.path())?;
                }
            }
        }
        Order::Wipe => {
            if root.exists() {
                std::fs::remove_dir_all(root)?;
            }
        }
        Order::Flush(done) => drop(done.send(())),
    }
    Ok(())
}

impl Disk {
    pub fn open(root: PathBuf) -> Self {
        let (orders, todo) = mpsc::channel::<Order>();
        let at = root.clone();
        let _ = std::thread::Builder::new().name("outbox".into()).spawn(move || {
            for order in todo {
                if let Err(err) = obey(&at, order) {
                    log::warn!("[outbox] not kept on the disk: {err:#}");
                }
            }
        });
        Self { root, orders, given: HashSet::new() }
    }

    /// Keeps the queue as it is now. A file is written once, before the queue that names it.
    pub fn save(&mut self, owner: &str, items: &[Pending]) {
        let mut room = MAX_BYTES;
        let mut kept = Vec::new();
        // One whose files are still being read would come back without them.
        for one in items.iter().filter(|one| one.reading.is_empty()).take(MAX_MESSAGES) {
            let size = one.files.iter().map(|file| file.bytes.len() as u64).sum::<u64>();
            if size > room {
                continue;
            }
            room -= size;
            kept.push(one);
        }
        let files: HashSet<String> = kept
            .iter()
            .flat_map(|one| &one.files)
            .filter(|file| file.disk_path.is_none())
            .map(|file| file.key.clone())
            .collect();
        self.given.retain(|key| files.contains(key));
        for file in kept.iter().flat_map(|one| &one.files).filter(|file| file.disk_path.is_none()) {
            if self.given.insert(file.key.clone()) {
                let _ = self.orders.send(Order::File { owner: owner.into(), key: file.key.clone(), bytes: file.bytes.clone() });
            }
        }
        let kept: Vec<Kept> = kept
            .into_iter()
            .map(|one| Kept {
                nonce: one.nonce.clone(),
                dm: one.dm,
                place: one.place.clone(),
                owner: one.owner.clone(),
                target: one.target.clone(),
                text: one.text.clone(),
                files: one
                    .files
                    .iter()
                    .map(|file| KeptFile {
                        key: file.key.clone(),
                        name: file.name.clone(),
                        mime: file.mime.clone(),
                        width: file.width,
                        height: file.height,
                        spoiler: file.spoiler,
                        alt: file.alt.clone(),
                        up: file.up.clone(),
                        refused: file.refused.clone(),
                        disk_path: file.disk_path.as_ref().map(|p| p.to_string_lossy().into_owned()),
                        size_hint: file.size_hint,
                    })
                    .collect(),
                reply: one.reply,
                quiet: one.quiet,
                sealed: one.sealed,
                persona: one.persona.clone(),
                at_ms: one.at_ms,
                asked_ms: one.asked_ms,
                refused: one.refused,
                refusal_code: one.refusal_code.clone(),
                refusal_wait: one.refusal_wait,
            })
            .collect();
        if let Ok(json) = serde_json::to_vec(&kept) {
            let _ = self.orders.send(Order::Queue { owner: owner.into(), json, files });
        }
    }

    /// What reads this account's queue back, to be run away from the window. A message that lost a file is not given.
    pub fn reader(&self, owner: &str, now_ms: u64) -> impl FnOnce() -> Vec<Pending> + Send + 'static {
        let (root, owner) = (self.root.clone(), owner.to_string());
        move || read(&root, &owner, now_ms).unwrap_or_default()
    }

    /// Everything kept here is gone when this returns, or a few seconds later on a disk that hangs.
    pub fn wipe(&mut self) {
        self.given.clear();
        let _ = self.orders.send(Order::Wipe);
        self.flush();
    }
    /// Waits for what was asked to be on the disk.
    pub fn flush(&self) {
        let (done, wait) = mpsc::channel();
        if self.orders.send(Order::Flush(done)).is_ok() {
            let _ = wait.recv_timeout(Duration::from_secs(3));
        }
    }
}

fn read(root: &Path, owner: &str, now_ms: u64) -> Result<Vec<Pending>> {
    let here = folder(root, owner);
    let raw = std::fs::read(here.join("queue"))?;
    let cipher = cipher(root)?;
    let kept: Vec<Kept> = serde_json::from_slice(&open(&cipher, &format!("{owner}/queue"), &raw)?)?;
    let back = |file: KeptFile| -> Option<OutFile> {
        if let Some(ref dp) = file.disk_path {
            let p = PathBuf::from(dp);
            let meta = std::fs::metadata(&p).ok()?;
            if file.size_hint > 0 && meta.len() != file.size_hint {
                return None;
            }
            return Some(OutFile {
                key: file.key,
                percent: if file.up.is_some() { 100 } else { 0 },
                up: file.up,
                refused: file.refused,
                width: file.width,
                height: file.height,
                spoiler: file.spoiler,
                alt: file.alt,
                disk_path: Some(p),
                size_hint: meta.len(),
                ..OutFile::new(file.name, file.mime, Arc::new(Vec::new()))
            });
        }
        let name = file_name(&file.key)?;
        let bytes = open(&cipher, &format!("{owner}/{name}"), &std::fs::read(here.join(&name)).ok()?).ok()?;
        Some(OutFile {
            key: file.key,
            percent: if file.up.is_some() { 100 } else { 0 },
            up: file.up,
            refused: file.refused,
            width: file.width,
            height: file.height,
            spoiler: file.spoiler,
            alt: file.alt,
            ..OutFile::new(file.name, file.mime, Arc::new(bytes))
        })
    };
    Ok(kept
        .into_iter()
        .filter(|one| now_ms.saturating_sub(one.asked_ms) <= MAX_AGE_MS)
        .filter_map(|one| {
            Some(Pending {
                nonce: one.nonce,
                dm: one.dm,
                place: if one.dm { String::new() } else { normalize_server_url(&one.place) },
                owner: one.owner,
                target: one.target,
                text: one.text,
                files: one.files.into_iter().map(back).collect::<Option<Vec<_>>>()?,
                reading: Vec::new(),
                reply: one.reply,
                quiet: one.quiet,
                sealed: one.sealed,
                persona: one.persona,
                at_ms: one.at_ms,
                state: LineState::Sending,
                refusal_code: one.refusal_code,
                refusal_wait: one.refusal_wait,
                asked_ms: one.asked_ms,
                sent_at: None,
                left: false,
                refused: one.refused,
                refusals: u32::from(one.refused),
                tries: 0,
                next_at: None,
                since: None,
            })
        })
        .collect())
}
