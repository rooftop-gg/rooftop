//! Our messages the server has not written yet, rooms and conversations alike, their files included: shown under the
//! others from the moment they are sent, sent again by themselves until the server has them (`docs/sending.md`). Each
//! carries a nonce made with it, so a send said twice is written once (`server/place/messages/chat.ts`,
//! `server/home/home.ts`). What is kept across a restart (AES-256-GCM sealed) is `disk.rs`.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::e2ee::E2eeAttachmentDescriptor;
use crate::store::{config_root, same_server_url};

pub mod disk;

/// How long a send over an open connection waits for its message before it is said again.
pub const SEND_WAIT: Duration = Duration::from_secs(15);
/// Trouble shorter than this is nobody's business: the line still says « Envoi… ».
pub const SILENT: Duration = Duration::from_secs(10);
/// Trouble longer than this says « Pas envoyé ». It still leaves by itself.
pub const NOT_SENT: Duration = Duration::from_secs(60);
/// Past this, nothing leaves without a tap.
pub const ALONE_MS: u64 = 24 * 60 * 60 * 1000;
/// Maximum in-memory pending messages retained in the outbox.
pub const MAX_OUTBOX_ITEMS: usize = 200;
/// Immediate reconnect resend burst before pacing remaining queued messages.
pub const OUTBOX_RESEND_BURST: usize = 5;
/// Stagger between reconnect resends beyond [`OUTBOX_RESEND_BURST`] so a large backlog never trips `slow_down`.
pub const OUTBOX_RESEND_PACE_MS: u64 = 80;
/// A cut shorter than this is not told.
const BLINK: Duration = Duration::from_secs(2);
/// Files going up at once, all conversations together.
const LANES: usize = 2;

/// Normalize a room server URL for canonical storage and comparison (trimmed, lowercase, no trailing slash).
/// Empty for DMs.
pub fn normalize_server_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_ascii_lowercase()
}

/// Legacy plaintext `outbox.json` path (removed on sign-out so no stale file remains).
fn legacy_outbox_path() -> PathBuf {
    let mut p = config_root().unwrap_or_else(|| PathBuf::from("."));
    p.push("rooftop-native");
    p.push("outbox.json");
    p
}

/// The wait before try number `tries` + 1: 2 s, 4 s, 8 s… 60 s at most, drawn between half and all of it (`draw`, 0 to 1)
/// so that everyone does not come back in the same second.
pub fn wait_after(tries: u32, draw: f64) -> Duration {
    let full = 2f64.powi(tries.clamp(1, 6) as i32).min(60.0);
    Duration::from_secs_f64(full * (0.5 + 0.5 * draw.clamp(0.0, 1.0)))
}

/// Where a file is on the server, with its keys when it went up encrypted.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Up {
    pub id: String,
    #[serde(default)]
    pub encrypted: Option<E2eeAttachmentDescriptor>,
}

/// One file of a message, as it was picked.
#[derive(Clone, Debug)]
pub struct OutFile {
    /// Its own name here and on the disk; `new_nonce`.
    pub key: String,
    pub name: String,
    pub mime: String,
    pub bytes: Arc<Vec<u8>>,
    /// For large files (>= 16 MiB, up to 1100 MiB), stream straight from disk instead of holding bytes in RAM.
    pub disk_path: Option<std::path::PathBuf>,
    pub size_hint: u64,
    pub width: u32,
    pub height: u32,
    pub spoiler: bool,
    pub alt: Option<String>,
    /// Its picture, small. Made again after a restart.
    pub thumb: Option<Arc<gpui::RenderImage>>,
    pub up: Option<Up>,
    /// What the server answered when it refused the file for what it is: never sent again.
    pub refused: Option<String>,
    pub percent: u8,
    going: bool,
}

impl OutFile {
    pub fn new(name: String, mime: String, bytes: Arc<Vec<u8>>) -> Self {
        let size_hint = bytes.len() as u64;
        Self {
            key: new_nonce(),
            name,
            mime,
            bytes,
            disk_path: None,
            size_hint,
            width: 0,
            height: 0,
            spoiler: false,
            alt: None,
            thumb: None,
            up: None,
            refused: None,
            percent: 0,
            going: false,
        }
    }
}

/// Whether the message can go now: the connection it goes through, and whether this computer has any at all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Link {
    pub up: bool,
    pub device: bool,
}

/// What a line says.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum LineState {
    #[default]
    Sending,
    /// No connection here: it leaves when it is back. Never a failure.
    Offline,
    /// The server cannot take it for now.
    Ours,
    NotSent,
    /// One of its files is refused for what it is: the message waits for that file to be taken off.
    Refused,
}

#[derive(Clone, Debug)]
pub struct Pending {
    pub nonce: String,
    /// A conversation (true) or a room's text.
    pub dm: bool,
    /// The server of a room's text (normalized lowercase trimmed URL without trailing slash), empty for a conversation.
    pub place: String,
    /// Member ID or account ID owning this entry (empty matches any owner).
    pub owner: String,
    /// The text channel, or the friend or group.
    pub target: String,
    pub text: String,
    pub files: Vec<OutFile>,
    /// Files of it still being read here, by ticket: it is on screen, and leaves with them.
    pub reading: Vec<u64>,
    pub reply: Option<u64>,
    /// A reply that does not tell the one it answers (« @ prévenir » turned off).
    pub quiet: bool,
    /// Written in an encrypted conversation: it never leaves in clear.
    pub sealed: bool,
    /// Frozen RP persona & expressive writing style snapshot for this message.
    pub persona: Option<crate::profiles::MessagePersona>,
    /// When it was written here (ms), for its line.
    pub at_ms: u64,
    /// What its line says, as `Outbox::of` found it.
    pub state: LineState,
    /// Structured server/policy refusal code (e.g. `"readonly"`, `"slow_down"`, `"forbidden"`, `"e2ee_required"`).
    pub refusal_code: Option<String>,
    /// Optional retry-after wait in seconds returned by the server.
    pub refusal_wait: Option<u32>,
    /// When someone last asked for it to go (ms): `ALONE_MS` counts from there.
    asked_ms: u64,
    /// When it last went over an open connection: none while it waits.
    sent_at: Option<Instant>,
    /// It left at least once: the next ones need not wait for it.
    left: bool,
    /// The server said no to the message itself: only a tap sends it again.
    refused: bool,
    refusals: u32,
    tries: u32,
    next_at: Option<Instant>,
    /// Since when it has been in trouble.
    since: Option<Instant>,
}

impl Pending {
    fn matches_scope(&self, dm: bool, place: &str) -> bool {
        self.dm == dm && (dm || same_server_url(&self.place, place))
    }

    fn state(&self, now: Instant, now_ms: u64, link: Link) -> LineState {
        let trouble = self.since.map(|since| now.saturating_duration_since(since));
        if self.files.iter().any(|file| file.refused.is_some()) {
            LineState::Refused
        } else if self.refused {
            LineState::NotSent
        } else if !link.up && !link.device {
            if trouble.is_some_and(|lasted| lasted < BLINK) {
                LineState::Sending
            } else {
                LineState::Offline
            }
        } else if self.too_old(now_ms) || trouble.is_some_and(|lasted| lasted >= NOT_SENT) {
            LineState::NotSent
        } else if trouble.is_some_and(|lasted| lasted >= SILENT) {
            LineState::Ours
        } else {
            LineState::Sending
        }
    }

    /// Structured failure code and optional retry wait seconds when explicitly refused.
    pub fn failure_info(&self) -> Option<(Option<&str>, Option<u32>)> {
        self.refused.then_some((self.refusal_code.as_deref(), self.refusal_wait))
    }

    fn too_old(&self, now_ms: u64) -> bool {
        now_ms.saturating_sub(self.asked_ms) > ALONE_MS
    }

    /// The next ones with files do not wait behind it: refused, or in trouble long enough to say so.
    fn stands_aside(&self, now: Instant, now_ms: u64) -> bool {
        self.left
            || self.refused
            || self.too_old(now_ms)
            || self.files.iter().any(|file| file.refused.is_some())
            || self.since.is_some_and(|since| now.saturating_duration_since(since) >= SILENT)
    }

    fn waits(&self, now: Instant, now_ms: u64) -> bool {
        !self.refused && !self.too_old(now_ms) && self.next_at.is_none_or(|at| at <= now)
    }

    fn trouble(&mut self, since: Instant, now: Instant) {
        self.since.get_or_insert(since);
        // Two files that fail together are one try.
        if self.next_at.is_none_or(|at| at <= now) {
            self.tries += 1;
            self.next_at = Some(now + wait_after(self.tries, draw()));
        }
    }

    /// How far its files are, all together.
    pub fn percent(&self) -> u8 {
        let total: u64 = self.files.iter().map(|file| file.bytes.len().max(1) as u64).sum();
        let done: u64 = self.files.iter().map(|file| file.bytes.len().max(1) as u64 * u64::from(file.percent)).sum();
        if total == 0 { 100 } else { (done / total) as u8 }
    }

    /// Its words, then the names of its files.
    pub fn shown(&self) -> String {
        std::iter::once(self.text.as_str())
            .chain(self.files.iter().map(|file| file.name.as_str()))
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

#[derive(Clone, Debug, Default)]
pub struct Outbox {
    items: Vec<Pending>,
    /// Something changed since the last `take_dirty`.
    dirty: bool,
    /// Pictures no line shows any more, for the window to let go of.
    freed: Vec<Arc<gpui::RenderImage>>,
}

fn random() -> u64 {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    RandomState::new().build_hasher().finish()
}

fn draw() -> f64 {
    (random() >> 11) as f64 / (1u64 << 53) as f64
}

/// A send's own name: the time, a counter and a little of the process's randomness, so two devices never pick the same.
pub fn new_nonce() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let n = COUNT.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:x}-{:x}-{:016x}", nanos as u64, n, random() ^ u64::from(std::process::id()))
}

/// A message as it is written, before the outbox has it.
#[derive(Clone, Debug, Default)]
pub struct Draft {
    pub dm: bool,
    pub place: String,
    pub owner: String,
    pub target: String,
    pub text: String,
    pub files: Vec<OutFile>,
    pub reading: Vec<u64>,
    pub reply: Option<u64>,
    pub quiet: bool,
    pub sealed: bool,
    pub persona: Option<crate::profiles::MessagePersona>,
}

fn owner_matches(item_owner: &str, expected_owner: &str) -> bool {
    item_owner.is_empty() || expected_owner.is_empty() || item_owner == expected_owner
}

/// Evict items past [`MAX_OUTBOX_ITEMS`]: oldest refused/failed first, then oldest overall.
fn enforce_item_cap(items: &mut Vec<Pending>, freed: &mut Vec<Arc<gpui::RenderImage>>) {
    while items.len() > MAX_OUTBOX_ITEMS {
        let refused_victim = items
            .iter()
            .enumerate()
            .filter(|(_, item)| item.refused || item.files.iter().any(|f| f.refused.is_some()))
            .min_by_key(|(idx, item)| (item.at_ms, *idx))
            .map(|(idx, _)| idx);
        let victim = refused_victim.unwrap_or_else(|| {
            items
                .iter()
                .enumerate()
                .min_by_key(|(idx, item)| (item.at_ms, *idx))
                .map(|(idx, _)| idx)
                .unwrap_or(0)
        });
        let gone = items.remove(victim);
        freed.extend(gone.files.into_iter().filter_map(|file| file.thumb));
    }
}

impl Outbox {
    /// A new message: on screen from now on. `online`: its connection is there, else its wait is counted from now.
    pub fn push(&mut self, one: Draft, at_ms: u64, online: bool, now: Instant) -> String {
        let nonce = new_nonce();
        let place = if one.dm { String::new() } else { normalize_server_url(&one.place) };
        let sealed = one.sealed || one.files.iter().any(|f| f.up.as_ref().is_some_and(|u| u.encrypted.is_some()));
        self.items.push(Pending {
            nonce: nonce.clone(),
            dm: one.dm,
            place,
            owner: one.owner,
            target: one.target,
            text: one.text,
            files: one.files,
            reading: one.reading,
            quiet: one.quiet && one.reply.is_some(),
            reply: one.reply,
            sealed,
            persona: one.persona,
            at_ms,
            state: LineState::Sending,
            refusal_code: None,
            refusal_wait: None,
            asked_ms: at_ms,
            sent_at: None,
            left: false,
            refused: false,
            refusals: 0,
            tries: 0,
            next_at: None,
            since: (!online).then_some(now),
        });
        enforce_item_cap(&mut self.items, &mut self.freed);
        self.dirty = true;
        nonce
    }

    fn at(&mut self, nonce: &str) -> Option<&mut Pending> {
        self.items.iter_mut().find(|one| one.nonce == nonce)
    }

    /// The messages that leave now, oldest first; each one is on its way once given. In a conversation, one whose files
    /// are still going up holds the next ones with files, unless it is refused or stuck. A text alone waits for no file.
    pub fn due_says(&mut self, dm: bool, place: &str, now: Instant, now_ms: u64) -> Vec<Pending> {
        let mut out = Vec::new();
        let mut held: Vec<(String, bool)> = Vec::new();
        for one in self.items.iter_mut().filter(|one| one.matches_scope(dm, place)) {
            let line = (one.target.clone(), !one.files.is_empty() || !one.reading.is_empty());
            let ready = one.reading.is_empty() && one.files.iter().all(|file| file.up.is_some() && file.refused.is_none());
            if one.sent_at.is_none() && ready && one.waits(now, now_ms) && !held.contains(&line) {
                one.sent_at = Some(now);
                one.left = true;
                out.push(one.clone());
            } else if !one.stands_aside(now, now_ms) {
                held.push(line);
            }
        }
        out
    }

    /// Hold an entry's in-flight timer without marking it refused (e.g. parked voice E2EE waiting to return).
    pub fn hold_pending(&mut self, nonce: &str) {
        if let Some(one) = self.at(nonce) {
            one.sent_at = None;
            one.left = false;
        }
    }

    /// Defer an entry until `at` (used to stagger large reconnect bursts past [`OUTBOX_RESEND_BURST`]).
    pub fn pace_at(&mut self, nonce: &str, at: Instant) {
        if let Some(one) = self.at(nonce) {
            one.sent_at = None;
            one.left = false;
            one.next_at = Some(at);
        }
    }

    /// The files that go up now, with their message's nonce; each one is on its way once given.
    pub fn due_uploads(&mut self, dm: bool, place: &str, now: Instant, now_ms: u64) -> Vec<(String, OutFile)> {
        let mut free = LANES.saturating_sub(self.items.iter().flat_map(|one| &one.files).filter(|file| file.going).count());
        let mut out = Vec::new();
        for one in self.items.iter_mut().filter(|one| one.matches_scope(dm, place) && one.waits(now, now_ms)) {
            for file in one.files.iter_mut().filter(|file| file.up.is_none() && file.refused.is_none() && !file.going) {
                if free == 0 {
                    return out;
                }
                free -= 1;
                file.going = true;
                file.percent = 0;
                out.push((one.nonce.clone(), file.clone()));
            }
        }
        out
    }

    fn file(&mut self, nonce: &str, key: &str) -> Option<&mut OutFile> {
        self.at(nonce)?.files.iter_mut().find(|file| file.key == key)
    }

    /// Whether these files being read already belong to a message sent.
    pub fn reads(&self, ticket: u64) -> bool {
        self.items.iter().any(|one| one.reading.contains(&ticket))
    }

    /// The files of `ticket` are read: they join their message. One left with nothing at all is let go.
    pub fn files_read(&mut self, ticket: u64, files: Vec<OutFile>) -> Option<String> {
        let one = self.items.iter_mut().find(|one| one.reading.contains(&ticket))?;
        one.reading.retain(|of| *of != ticket);
        one.files.extend(files);
        let nonce = one.nonce.clone();
        let nothing = one.reading.is_empty() && one.files.is_empty() && one.text.trim().is_empty();
        self.dirty = true;
        if nothing {
            self.drop_one(&nonce);
        }
        Some(nonce)
    }

    pub fn upload_moves(&mut self, nonce: &str, key: &str, percent: u8) {
        if let Some(file) = self.file(nonce, key).filter(|file| file.going) {
            file.percent = file.percent.max(percent);
        }
    }

    /// The file is on the server. The trouble, if any, is over.
    pub fn upload_done(&mut self, nonce: &str, key: &str, up: Up) {
        let Some(file) = self.file(nonce, key) else { return };
        (file.going, file.percent, file.up) = (false, 100, Some(up));
        if let Some(one) = self.at(nonce) {
            (one.since, one.next_at, one.tries) = (None, None, 0);
        }
        self.dirty = true;
        // The way is open: the others need not sit their wait out.
        self.again();
    }

    /// Refused for what it is: it says why, and never goes again.
    pub fn upload_refused(&mut self, nonce: &str, key: &str, why: &str) {
        if let Some(file) = self.file(nonce, key) {
            (file.going, file.percent, file.refused) = (false, 0, Some(why.to_string()));
            self.dirty = true;
        }
    }

    /// It did not go, through no fault of its own. `began`: when this try started, the trouble counts from there.
    pub fn upload_failed(&mut self, nonce: &str, key: &str, began: Instant, now: Instant) {
        if let Some(file) = self.file(nonce, key) {
            (file.going, file.percent) = (false, 0);
            if let Some(one) = self.at(nonce) {
                one.trouble(began, now);
            }
        }
    }

    /// The files went up in clear and the conversation is encrypted since: they go up again, encrypted.
    pub fn seal_again(&mut self, nonce: &str) {
        if let Some(one) = self.at(nonce) {
            one.sealed = true;
            one.sent_at = None;
            for file in &mut one.files {
                file.up = None;
            }
            self.dirty = true;
        }
    }

    /// « Retirer » on a file: the rest of the message leaves, if there is any.
    pub fn remove_file(&mut self, nonce: &str, key: &str) {
        if let Some(one) = self.at(nonce) {
            let gone = one.files.iter().position(|file| file.key == key).map(|at| one.files.remove(at));
            let empty = one.files.is_empty() && one.text.trim().is_empty();
            self.freed.extend(gone.and_then(|file| file.thumb));
            self.dirty = true;
            if empty {
                self.drop_one(nonce);
            }
        }
    }

    /// What went over the connection without an answer is said again later.
    pub fn tick(&mut self, now: Instant) {
        for one in &mut self.items {
            if let Some(sent) = one.sent_at.filter(|sent| !one.refused && now.saturating_duration_since(*sent) >= SEND_WAIT) {
                one.sent_at = None;
                one.trouble(sent, now);
            }
        }
    }

    /// Its message came: it is written. Says whether it was ours.
    pub fn settle(&mut self, nonce: &str) -> bool {
        let Some(at) = self.items.iter().position(|one| one.nonce == nonce) else { return false };
        let gone = self.items.remove(at);
        self.freed.extend(gone.files.into_iter().filter_map(|file| file.thumb));
        self.dirty = true;
        true
    }

    /// The server said no to it, with an optional structured reason code and retry-after wait seconds.
    pub fn refuse(&mut self, nonce: &str, code: Option<String>, wait: Option<u32>) -> bool {
        let Some(one) = self.at(nonce) else { return false };
        one.refused = true;
        one.refusals += 1;
        one.refusal_code = code;
        one.refusal_wait = wait;
        one.sent_at = None;
        self.dirty = true;
        true
    }

    /// The connection dropped: what was on its way waits for the next one rather than for an answer.
    pub fn connection_lost(&mut self, dm: bool, place: &str, now: Instant) {
        for one in self.items.iter_mut().filter(|one| one.matches_scope(dm, place) && !one.refused) {
            let since = one.sent_at.take().unwrap_or(now);
            one.since.get_or_insert(since);
        }
    }

    /// The connection is back: what waits goes at once, and its trouble is counted anew.
    pub fn connection_back(&mut self, dm: bool, place: &str) {
        for one in self.items.iter_mut().filter(|one| one.matches_scope(dm, place) && !one.refused) {
            (one.sent_at, one.since, one.next_at, one.tries) = (None, None, None, 0);
        }
    }

    /// Drop entries in this scope owned by a different account/member (never touches DMs when pruning a room or other servers).
    pub fn prune_wrong_owner(&mut self, dm: bool, place: &str, owner: &str) -> bool {
        if owner.is_empty() {
            return false;
        }
        let mut removed = false;
        let mut keep = Vec::with_capacity(self.items.len());
        for one in std::mem::take(&mut self.items) {
            if one.matches_scope(dm, place) && !owner_matches(&one.owner, owner) {
                self.freed.extend(one.files.into_iter().filter_map(|file| file.thumb));
                removed = true;
            } else {
                keep.push(one);
            }
        }
        self.items = keep;
        if removed {
            self.dirty = true;
        }
        removed
    }

    /// Mark pending room entries whose channel disappeared from `valid_channels` on `place` as refused
    /// (`code: Some("forbidden")`) instead of silently dropping unsent user text (never touches DMs or other servers).
    pub fn prune_channels(&mut self, place: &str, valid_channels: &HashSet<String>) -> bool {
        let mut changed = false;
        for one in self
            .items
            .iter_mut()
            .filter(|one| !one.dm && same_server_url(&one.place, place) && !valid_channels.contains(&one.target))
        {
            if !one.refused
                || one.refusal_code.as_deref() != Some("forbidden")
                || one.refusal_wait.is_some()
                || one.sent_at.is_some()
            {
                one.refused = true;
                one.refusals = one.refusals.max(1);
                one.refusal_code = Some("forbidden".to_string());
                one.refusal_wait = None;
                one.sent_at = None;
                changed = true;
            }
        }
        if changed {
            self.dirty = true;
        }
        changed
    }

    /// The app is in front again, or something just went through: no more waiting.
    pub fn again(&mut self) {
        for one in &mut self.items {
            one.next_at = None;
        }
    }

    /// « Réessayer »: it goes again, at once, preserving the exact same `nonce`.
    pub fn retry(&mut self, nonce: &str, now_ms: u64) {
        if let Some(one) = self.at(nonce) {
            // Refused twice: the server may not know its files any more.
            if one.refused && one.refusals > 1 {
                for file in &mut one.files {
                    file.up = None;
                }
            }
            one.refusal_code = None;
            one.refusal_wait = None;
            (one.refused, one.sent_at, one.since, one.next_at, one.tries, one.asked_ms) = (false, None, None, None, 0, now_ms);
            self.dirty = true;
        }
    }

    /// Another account: nothing written by the last one is here any more.
    pub fn forget_all(&mut self) {
        let gone = std::mem::take(&mut self.items);
        self.freed.extend(gone.into_iter().flat_map(|one| one.files).filter_map(|file| file.thumb));
        self.dirty = false;
    }

    /// True if any queued message for `place` requires E2EE sealing (used to wake lazy Place E2EE).
    pub fn has_sealed_for_place(&self, place: &str) -> bool {
        let norm = normalize_server_url(place);
        !norm.is_empty() && self.items.iter().any(|item| !item.dm && item.sealed && item.place == norm)
    }

    /// Remove any legacy plaintext `outbox.json` file (called on sign-out / session revocation).
    pub fn remove_legacy_disk_file() {
        let _ = std::fs::remove_file(legacy_outbox_path());
    }

    /// « Supprimer »: let go. Returns `true` if removed.
    pub fn drop_one(&mut self, nonce: &str) -> bool {
        self.settle(nonce)
    }

    pub fn find(&self, nonce: &str) -> Option<&Pending> {
        self.items.iter().find(|one| one.nonce == nonce)
    }

    pub fn set_thumb(&mut self, nonce: &str, key: &str, thumb: Arc<gpui::RenderImage>) {
        let unused = match self.file(nonce, key) {
            Some(file) => file.thumb.replace(thumb),
            None => Some(thumb),
        };
        self.freed.extend(unused);
    }

    /// What waits in one room's text or conversation, oldest first, each with what its line says now.
    pub fn of(&self, dm: bool, place: &str, target: &str, now: Instant, now_ms: u64, link: Link) -> Vec<Pending> {
        let mine = self.items.iter().filter(|one| one.matches_scope(dm, place) && one.target == target);
        mine.map(|one| Pending { state: one.state(now, now_ms, link), ..one.clone() }).collect()
    }

    /// A sum of what every line shows: it changes when a line has to be drawn again.
    pub fn look(&self, now: Instant, now_ms: u64, link: impl Fn(bool) -> Link) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut sum = std::collections::hash_map::DefaultHasher::new();
        for one in &self.items {
            (
                &one.nonce,
                one.state(now, now_ms, link(one.dm)),
                &one.refusal_code,
                one.refusal_wait,
                one.files.len(),
                one.reading.len(),
                one.percent(),
            )
                .hash(&mut sum);
        }
        sum.finish()
    }

    /// What the disk gave back, before what was written since.
    pub fn restore(&mut self, kept: Vec<Pending>) {
        let new: Vec<Pending> = kept
            .into_iter()
            .filter(|one| self.find(&one.nonce).is_none())
            .map(|mut one| {
                one.place = if one.dm { String::new() } else { normalize_server_url(&one.place) };
                one
            })
            .collect();
        self.items.splice(0..0, new);
        enforce_item_cap(&mut self.items, &mut self.freed);
    }

    pub fn take_freed(&mut self) -> Vec<Arc<gpui::RenderImage>> {
        std::mem::take(&mut self.freed)
    }

    pub fn take_dirty(&mut self) -> bool {
        std::mem::take(&mut self.dirty)
    }

    pub fn all(&self) -> &[Pending] {
        &self.items
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
}

#[cfg(test)]
mod tests;
