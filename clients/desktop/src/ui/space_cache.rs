//! The servers kept at hand (their voice, their rooms and lines, within bounds), and which of them a network event is for.
use super::*;

/// Maximum simultaneous connected spaces kept warm in the foreground (active view + parked voice + idle warm pool).
pub(super) const WARM_SPACE_POOL_MAX: usize = crate::net::MAX_NET_POOL_CONNS;

/// Synchronous UI-side routing decision for a `NetEvent::From { conn_id, .. }` envelope.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum NetEventRoute {
    Active,
    Parked,
    Warm(usize),
    Drop,
}

pub(super) fn next_server_conn_id(counter: &mut u64) -> u64 {
    let mut next = counter.wrapping_add(1);
    if next == 0 {
        next = 1;
    }
    *counter = next;
    next
}

#[cfg(test)]
pub(super) fn route_net_event(conn_id: u64, active_conn_id: u64, parked_conn_id: Option<u64>) -> NetEventRoute {
    route_net_event_with_warm(conn_id, active_conn_id, parked_conn_id, &[])
}

pub(super) fn route_net_event_with_warm(
    conn_id: u64,
    active_conn_id: u64,
    parked_conn_id: Option<u64>,
    warm_conn_ids: &[u64],
) -> NetEventRoute {
    if conn_id == 0 {
        return NetEventRoute::Drop;
    }
    if conn_id == active_conn_id {
        NetEventRoute::Active
    } else if parked_conn_id == Some(conn_id) {
        NetEventRoute::Parked
    } else if let Some(idx) = warm_conn_ids.iter().position(|id| *id == conn_id) {
        NetEventRoute::Warm(idx)
    } else {
        NetEventRoute::Drop
    }
}

/// What we know of a space we are not looking at: the one where we talk, kept while we look at
/// another one (`NetCommand::Park`), and swapped back when we come back to it.
#[derive(Debug, Clone, Default)]
pub struct VoiceSpace {
    pub conn_id: u64,
    pub url: String,
    pub status: Option<ConnStatus>,
    pub info: Option<ServerInfo>,
    pub me: Option<String>,
    pub upload_token: Option<String>,
    pub invite: Option<String>,
    pub staff: bool,
    pub caps: Option<crate::protocol::PlaceCapabilities>,
    pub channels: Vec<Channel>,
    pub categories: Vec<Category>,
    pub roles: Vec<crate::protocol::Role>,
    pub custom_emojis: Vec<CustomEmoji>,
    pub server_events: Vec<crate::protocol::ServerEvent>,
    pub members: HashMap<String, Member>,
    pub last_room: Option<String>,
    pub room_unread: HashMap<String, u32>,
    pub room_mentions: HashMap<String, u32>,
    pub room_fresh_id: HashMap<String, u64>,
    pub room_reads: HashMap<String, u64>,
}

impl VoiceSpace {
    /// Trades what the app shows with what this space holds: the space we look at becomes this one, and
    /// this one keeps the other (twice gives everything back).
    pub(super) fn swap_with(&mut self, app: &mut RooftopApp) {
        std::mem::swap(&mut self.conn_id, &mut app.active_conn_id);
        std::mem::swap(&mut self.url, &mut app.active_server_url);
        let mut status = Some(app.conn_status);
        std::mem::swap(&mut self.status, &mut status);
        app.conn_status = status.unwrap_or(ConnStatus::Connecting);
        std::mem::swap(&mut self.info, &mut app.server_info);
        std::mem::swap(&mut self.me, &mut app.me);
        std::mem::swap(&mut self.upload_token, &mut app.server_upload_token);
        std::mem::swap(&mut self.invite, &mut app.server_invite);
        std::mem::swap(&mut self.staff, &mut app.server_is_staff);
        std::mem::swap(&mut self.caps, &mut app.server_caps);
        std::mem::swap(&mut self.channels, &mut app.channels);
        std::mem::swap(&mut self.categories, &mut app.categories);
        std::mem::swap(&mut self.roles, &mut app.roles);
        std::mem::swap(&mut self.custom_emojis, &mut app.custom_emojis);
        std::mem::swap(&mut self.server_events, &mut app.server_events);
        std::mem::swap(&mut self.members, &mut app.members);
        std::mem::swap(&mut self.last_room, &mut app.last_room);
        std::mem::swap(&mut self.room_unread, &mut app.room_unread);
        std::mem::swap(&mut self.room_mentions, &mut app.room_mentions);
        std::mem::swap(&mut self.room_fresh_id, &mut app.room_fresh_id);
        std::mem::swap(&mut self.room_reads, &mut app.room_reads);
    }

    /// The space's name, as its card says, else its address.
    pub fn name(&self) -> String {
        self.info
            .as_ref()
            .map(|i| i.name.clone())
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| crate::store::space_label(&self.url))
    }
}

pub(super) const SPACE_CACHE_MAX_SPACES: usize = 12;

pub(super) const SPACE_CACHE_MAX_CHANNELS: usize = 20;

pub(super) const SPACE_CACHE_MAX_MESSAGES: usize = 50;

/// Freshness window (10 min) for preferring incremental `after` delta sync over a background full latest page.
/// Never used as a hard-miss wipe: cached spaces stay readable on frame 0 (and offline) across sessions.
pub(super) const SPACE_CACHE_FRESH_TTL_MS: u64 = 600_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PendingSpaceAction {
    Settings,
    PickIcon,
    Delete,
}

/// Bounded in-memory view snapshot of a previously visited space so switching servers renders on frame 0
/// while the fresh WebSocket reconciles live state (`Welcome` + `History`) in the background.
#[derive(Debug, Clone, Default)]
pub struct CachedSpace {
    pub me: Option<String>,
    pub saved_at_ms: u64,
    pub info: Option<ServerInfo>,
    pub channels: Vec<Channel>,
    pub categories: Vec<Category>,
    pub roles: Vec<crate::protocol::Role>,
    pub custom_emojis: Vec<CustomEmoji>,
    pub server_events: Vec<crate::protocol::ServerEvent>,
    pub members: HashMap<String, Member>,
    pub last_room: Option<String>,
    pub messages: HashMap<String, Vec<Message>>,
    pub room_has_more: HashMap<String, bool>,
    pub room_synced_id: HashMap<String, u64>,
    pub room_synced_at_ms: HashMap<String, u64>,
    pub room_unread: HashMap<String, u32>,
    pub room_mentions: HashMap<String, u32>,
    pub room_fresh_id: HashMap<String, u64>,
    pub room_reads: HashMap<String, u64>,
}

impl CachedSpace {
    #[cfg(test)]
    pub fn is_fresh(&self, now_ms: u64) -> bool {
        self.saved_at_ms > 0 && now_ms.saturating_sub(self.saved_at_ms) < SPACE_CACHE_FRESH_TTL_MS
    }

    pub fn from_disk(disk: crate::startup_cache::SpaceDiskCache) -> Self {
        let mut members = HashMap::with_capacity(disk.members.len());
        for m in disk.members {
            members.insert(m.id.clone(), m);
        }
        Self {
            me: disk.me,
            saved_at_ms: disk.saved_at_ms,
            info: disk.info,
            channels: disk.channels,
            categories: disk.categories,
            roles: disk.roles,
            custom_emojis: disk.custom_emojis,
            server_events: Vec::new(),
            members,
            last_room: disk.last_room,
            messages: disk.messages,
            room_has_more: disk.room_has_more,
            room_synced_id: disk.room_synced_id,
            room_synced_at_ms: disk.room_synced_at_ms,
            room_unread: HashMap::new(),
            room_mentions: HashMap::new(),
            room_fresh_id: HashMap::new(),
            room_reads: disk.room_reads,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SpaceViewCache {
    pub(super) entries: HashMap<String, (Instant, CachedSpace)>,
    pub(super) order: VecDeque<String>,
}

impl SpaceViewCache {
    pub(super) fn key(url: &str) -> Option<String> {
        let k = url.trim().trim_end_matches('/').to_ascii_lowercase();
        (!k.is_empty()).then_some(k)
    }

    pub fn insert(&mut self, url: &str, snap: CachedSpace, priority_channel: Option<&str>) {
        self.insert_at(url, snap, priority_channel, Instant::now());
    }

    pub fn insert_at(&mut self, url: &str, mut snap: CachedSpace, priority_channel: Option<&str>, now: Instant) {
        let Some(k) = Self::key(url) else {
            return;
        };
        let mut ranked: Vec<(bool, u64, String, Vec<Message>)> = snap
            .messages
            .drain()
            .filter(|(_, list)| !list.is_empty())
            .map(|(cid, list)| {
                let is_pri = priority_channel == Some(cid.as_str());
                let max_id = list.iter().map(|m| m.id).max().unwrap_or(0);
                (is_pri, max_id, cid, list)
            })
            .collect();
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        for (_, _, cid, mut list) in ranked.into_iter().take(SPACE_CACHE_MAX_CHANNELS) {
            if list.len() > SPACE_CACHE_MAX_MESSAGES {
                let start = list.len() - SPACE_CACHE_MAX_MESSAGES;
                list.drain(..start);
            }
            snap.messages.insert(cid, list);
        }
        snap.room_has_more.retain(|cid, _| snap.messages.contains_key(cid));
        snap.room_synced_id.retain(|cid, _| snap.messages.contains_key(cid));
        snap.room_synced_at_ms.retain(|cid, _| snap.messages.contains_key(cid));
        self.order.retain(|existing| existing != &k);
        self.order.push_back(k.clone());
        self.entries.insert(k, (now, snap));
        while self.order.len() > SPACE_CACHE_MAX_SPACES {
            if let Some(evicted) = self.order.pop_front() {
                self.entries.remove(&evicted);
            }
        }
    }

    pub fn get(&mut self, url: &str) -> Option<CachedSpace> {
        self.get_at(url, Instant::now())
    }

    pub fn get_at(&mut self, url: &str, _now: Instant) -> Option<CachedSpace> {
        let k = Self::key(url)?;
        let (_, snap) = self.entries.get(&k)?;
        let snap = snap.clone();
        self.order.retain(|existing| existing != &k);
        self.order.push_back(k);
        Some(snap)
    }

    pub fn remove(&mut self, url: &str) {
        if let Some(k) = Self::key(url) {
            self.entries.remove(&k);
            self.order.retain(|existing| existing != &k);
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
    }
}
