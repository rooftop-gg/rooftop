//! A room decided: its topic being set, its history, its text, the lobby, the order of its rooms.
use super::*;

/// Only auto-open the server's lobby room when waiting in Rooms mode, never when inside Messages.
pub(super) fn should_auto_open_lobby(view: &ActiveView, left_tab: LeftTab, has_channels: bool) -> bool {
    *view == ActiveView::Place && left_tab != LeftTab::Friends && has_channels
}

/// Where a channel's words go: strictly a text channel itself. Voice channels have no embedded text chat.
pub(super) fn room_text_in(channels: &[Channel], room_id: &str) -> Option<String> {
    let room = channels.iter().find(|c| c.id == room_id)?;
    (room.kind == "text").then(|| room.id.clone())
}

/// Voice and text channels are strictly separated: a voice room has no paired text channel.
pub(crate) fn own_text_in(_channels: &[Channel], _room_id: &str) -> Option<String> {
    None
}

/// How long a topic typed for a new room waits for the room to show up in the server's list.
pub(super) const ROOM_TOPIC_WAIT: Duration = Duration::from_secs(30);

/// A topic typed while creating a room. The protocol's room `create` carries none, so it is sent with `topic` once
/// the room shows up in the server's list, on the connection that asked for it.
#[derive(Debug, Clone)]
pub struct PendingRoomTopic {
    pub conn_id: u64,
    /// The room's name as the server keeps it (`clean_name`).
    pub name: String,
    /// `voice` or `text`, as asked for.
    pub kind: &'static str,
    pub topic: String,
    /// The rooms that were there when it was asked for: none of them is the new one.
    pub known_ids: HashSet<String>,
    pub at: Instant,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RoomTopicStep {
    /// The new room is there: its id.
    Send(String),
    /// Not listed yet.
    Wait,
    /// Waited too long, or the room already has this topic.
    Forget,
}

/// What « Nouveau salon » makes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RoomKind {
    Text,
    #[default]
    Voice,
    Category,
}

/// What « Nouveau salon » holds beside the name and the topic.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomDraft {
    pub kind: RoomKind,
    pub private: bool,
    /// Text only, and always private.
    pub encrypted: bool,
    /// The category it goes in.
    pub category: Option<String>,
    /// The category being renamed: the window then has its name alone.
    pub renaming: Option<String>,
}

impl RoomDraft {
    pub fn set_kind(&mut self, kind: RoomKind) {
        self.kind = kind;
        self.encrypted &= kind == RoomKind::Text;
    }

    pub fn set_private(&mut self, on: bool) {
        self.private = on;
        self.encrypted &= on;
    }

    pub fn set_encrypted(&mut self, on: bool) {
        self.encrypted = on && self.kind == RoomKind::Text;
        self.private |= self.encrypted;
    }
}

/// Whether a topic waited longer than `ROOM_TOPIC_WAIT` for its room.
pub(super) fn room_topic_expired(pending: &PendingRoomTopic, now: Instant) -> bool {
    now.saturating_duration_since(pending.at) >= ROOM_TOPIC_WAIT
}

/// What a waiting topic does when connection `conn_id` lists its rooms: it goes to a room of the kind asked for, named
/// the same (as the server compares names), whose id was not there when it was asked for.
pub(super) fn room_topic_step(pending: &PendingRoomTopic, conn_id: u64, channels: &[Channel], now: Instant) -> RoomTopicStep {
    if room_topic_expired(pending, now) {
        return RoomTopicStep::Forget;
    }
    if conn_id != pending.conn_id {
        return RoomTopicStep::Wait;
    }
    let name = pending.name.trim().to_lowercase();
    let Some(room) = channels.iter().find(|c| {
        c.kind == pending.kind && !pending.known_ids.contains(&c.id) && c.name.trim().to_lowercase() == name
    }) else {
        return RoomTopicStep::Wait;
    };
    if room.topic.as_deref().unwrap_or("").trim() == pending.topic.trim() {
        return RoomTopicStep::Forget;
    }
    RoomTopicStep::Send(room.id.clone())
}

pub(super) const ROOM_HISTORY_PENDING_TTL: Duration = Duration::from_secs(10);

pub(super) fn should_fetch_room_history(
    online: bool,
    text_channel_id: &str,
    synced: &HashSet<String>,
    pending_since: Option<Instant>,
    now: Instant,
) -> bool {
    if !online || synced.contains(text_channel_id) {
        return false;
    }
    !pending_since.is_some_and(|at| now.saturating_duration_since(at) < ROOM_HISTORY_PENDING_TTL)
}

/// Pure helper computing a new ordered list of channel IDs when `dragged` is dropped
/// before (`insert_before == true`) or after (`insert_before == false`) `target`.
/// Returns `None` if the drop is invalid or produces no order change.
pub fn compute_reordered_ids(
    current: &[String],
    dragged: &str,
    target: &str,
    insert_before: bool,
) -> Option<Vec<String>> {
    if dragged == target {
        return None;
    }
    let from = current.iter().position(|id| id == dragged)?;
    let mut next = current.to_vec();
    let moved = next.remove(from);
    let target_idx = next.iter().position(|id| id == target)?;
    let insert_idx = if insert_before { target_idx } else { target_idx + 1 };
    next.insert(insert_idx, moved);
    if next == current {
        return None;
    }
    Some(next)
}
