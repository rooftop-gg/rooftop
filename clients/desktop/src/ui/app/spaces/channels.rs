//! Channels and categories: their order, creating, renaming, moving, the lobby.
use crate::ui::*;

impl RooftopApp {
    /// True when the active channel is a standalone text-only channel (no paired voice stage).
    pub fn is_text_only_channel(&self, channel_id: &str) -> bool {
        self.channels.iter().any(|c| c.id == channel_id && c.kind == "text")
    }

    /// True when the user may make a voice room: whoever manages the place's channels, on the hub too (20 Dec. 2026).
    pub fn can_create_room(&self) -> bool {
        self.can_reorder_channels()
    }

    /// True when the user can create a standalone text-only channel (owner/admin, MANAGE_CHANNELS role, or platform staff on the shared hub).
    pub fn can_create_text_channel(&self) -> bool {
        self.can_reorder_channels()
    }

    /// True when the user may reorder channels in the current space (`PlaceCapabilities.manage_channels`).
    pub fn can_reorder_channels(&self) -> bool {
        self.place_caps().manage_channels
    }

    /// Permanent voice `Lobby` on the shared hub stays pinned first and cannot be dragged (`ChannelCapabilities.permanent_lobby`).
    pub fn is_pinned_hub_lobby(&self, ch: &Channel) -> bool {
        self.channel_caps(ch).permanent_lobby
    }

    /// All visible sidebar channels (standalone text + voice) ordered by server `position` then name.
    pub fn sorted_all_channels(&self) -> Vec<Channel> {
        let mut all: Vec<Channel> = self.standalone_text_channels();
        all.extend(self.sorted_voice_channels());
        all.sort_by(|a, b| {
            a.position
                .cmp(&b.position)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        all
    }

    /// Optimistically reorder channels (`"all"`, `"text"`, or `"voice"`) and persist over WebSocket.
    pub fn reorder_channel_drop(
        &mut self,
        kind: &str,
        dragged_id: &str,
        target_id: &str,
        insert_before: bool,
    ) {
        if !self.can_reorder_channels() || (kind != "all" && kind != "text" && kind != "voice") {
            return;
        }
        let current_ids: Vec<String> = if kind == "all" {
            self.sorted_all_channels().into_iter().map(|c| c.id).collect()
        } else if kind == "text" {
            self.standalone_text_channels().into_iter().map(|c| c.id).collect()
        } else {
            self.sorted_voice_channels().into_iter().map(|c| c.id).collect()
        };
        let Some(mut new_ids) = compute_reordered_ids(&current_ids, dragged_id, target_id, insert_before) else {
            return;
        };
        let on_open_hub = self.server_info.as_ref().and_then(|i| i.open) == Some(true);
        if on_open_hub && (kind == "voice" || kind == "all") {
            if let Some(lobby_id) = self.find_lobby_room_id() {
                if kind == "voice" {
                    if let Some(pos) = new_ids.iter().position(|id| id == &lobby_id) {
                        if pos != 0 {
                            new_ids.remove(pos);
                            new_ids.insert(0, lobby_id);
                        }
                    }
                } else {
                    let voice_ids: std::collections::HashSet<&str> = self
                        .channels
                        .iter()
                        .filter(|c| c.kind == "voice")
                        .map(|c| c.id.as_str())
                        .collect();
                    new_ids.retain(|id| id != &lobby_id);
                    if let Some(first_v) = new_ids.iter().position(|id| voice_ids.contains(id.as_str())) {
                        new_ids.insert(first_v, lobby_id);
                    } else {
                        new_ids.push(lobby_id);
                    }
                }
            }
            if new_ids == current_ids {
                return;
            }
        }
        // Optimistic local position update so the sidebar updates immediately without flicker.
        let mut pos_map = std::collections::HashMap::<String, i64>::new();
        let mut next_pos: i64 = 1;
        if kind == "all" {
            for id in &new_ids {
                pos_map.insert(id.clone(), next_pos);
                next_pos += 1;
            }
            for ch in &self.channels {
                if !pos_map.contains_key(&ch.id) {
                    pos_map.insert(ch.id.clone(), next_pos);
                    next_pos += 1;
                }
            }
        } else {
            let mut sorted_existing = self.channels.clone();
            sorted_existing.sort_by(|a, b| {
                a.position
                    .cmp(&b.position)
                    .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            });
            let mut iter = new_ids.iter();
            let used: std::collections::HashSet<&str> = new_ids.iter().map(|s| s.as_str()).collect();
            for ch in &sorted_existing {
                if ch.kind == kind && used.contains(ch.id.as_str()) {
                    if let Some(next_id) = iter.next() {
                        pos_map.insert(next_id.clone(), next_pos);
                        next_pos += 1;
                    }
                } else {
                    pos_map.insert(ch.id.clone(), next_pos);
                    next_pos += 1;
                }
            }
        }
        for ch in &mut self.channels {
            if let Some(&p) = pos_map.get(&ch.id) {
                ch.position = p;
            }
        }
        self.send_server_raw(ClientMessage::Channel {
            op: "reorder".into(),
            id: None,
            name: None,
            kind: Some(kind.to_string()),
            ephemeral: None,
            tag: None,
            readonly: None,
            no_invite: None,
            closed: None,
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            ids: Some(new_ids),
            category_id: None,
        });
    }

    pub fn sorted_categories(&self) -> Vec<Category> {
        let mut cats = self.categories.clone();
        cats.sort_by(|a, b| {
            a.position
                .cmp(&b.position)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        cats
    }

    pub fn reorder_category_drop(&mut self, dragged_id: &str, target_id: &str, insert_before: bool) {
        if !self.can_reorder_channels() || dragged_id == target_id {
            return;
        }
        let current_ids: Vec<String> = self.sorted_categories().into_iter().map(|c| c.id).collect();
        let Some(new_ids) = compute_reordered_ids(&current_ids, dragged_id, target_id, insert_before) else {
            return;
        };
        for (idx, cid) in new_ids.iter().enumerate() {
            if let Some(cat) = self.categories.iter_mut().find(|c| &c.id == cid) {
                cat.position = (idx + 1) as i64;
            }
        }
        self.send_server_raw(ClientMessage::Category {
            op: "reorder".into(),
            id: None,
            name: None,
            ids: Some(new_ids),
        });
    }

    pub fn create_category(&mut self, name: String) {
        let clean = name.trim().to_string();
        if clean.is_empty() || !self.can_reorder_channels() {
            return;
        }
        self.send_server_raw(ClientMessage::Category {
            op: "create".into(),
            id: None,
            name: Some(clean),
            ids: None,
        });
    }

    pub fn rename_category(&mut self, id: String, name: String) {
        let clean = name.trim().to_string();
        if clean.is_empty() || !self.can_reorder_channels() {
            return;
        }
        if let Some(cat) = self.categories.iter_mut().find(|c| c.id == id) {
            cat.name = clean.clone();
        }
        self.send_server_raw(ClientMessage::Category {
            op: "rename".into(),
            id: Some(id),
            name: Some(clean),
            ids: None,
        });
    }

    pub fn delete_category(&mut self, id: String) {
        if !self.can_reorder_channels() {
            return;
        }
        self.categories.retain(|c| c.id != id);
        for ch in &mut self.channels {
            if ch.category_id.as_deref() == Some(id.as_str()) {
                ch.category_id = None;
            }
        }
        self.send_server_raw(ClientMessage::Category {
            op: "delete".into(),
            id: Some(id),
            name: None,
            ids: None,
        });
    }

    pub fn set_channel_category(&mut self, channel_id: &str, category_id: Option<String>) {
        if !self.can_reorder_channels() {
            return;
        }
        if let Some(ch) = self.channels.iter_mut().find(|c| c.id == channel_id) {
            if ch.category_id == category_id {
                return;
            }
            ch.category_id = category_id.clone();
        } else {
            return;
        }
        self.send_server_raw(ClientMessage::Channel {
            op: "set_category".into(),
            id: Some(channel_id.to_string()),
            name: None,
            kind: None,
            ephemeral: None,
            tag: None,
            readonly: None,
            no_invite: None,
            closed: None,
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            ids: None,
            category_id: Some(category_id),
        });
    }

    pub fn clone_channel(&mut self, channel_id: &str) {
        if !self.can_reorder_channels() {
            return;
        }
        self.send_server_raw(ClientMessage::Channel {
            op: "clone".into(),
            id: Some(channel_id.to_string()),
            name: None,
            kind: None,
            ephemeral: None,
            tag: None,
            readonly: None,
            no_invite: None,
            closed: None,
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            ids: None,
            category_id: None,
        });
    }

    /// A category in the room window: a new one, or one to rename (its id and its name now).
    pub fn open_category_modal(&mut self, renaming: Option<(String, String)>, cx: &mut Context<Self>) {
        if !self.can_reorder_channels() {
            return;
        }
        let (id, name) = renaming.unzip();
        self.show_room_window(
            RoomDraft { kind: RoomKind::Category, renaming: id, ..RoomDraft::default() },
            name.as_deref().unwrap_or_default(),
            cx,
        );
    }

    /// All `kind == "text"` channels, sorted by position (strictly independent of voice channels).
    pub fn standalone_text_channels(&self) -> Vec<Channel> {
        let mut list: Vec<Channel> = self
            .channels
            .iter()
            .filter(|c| c.kind == "text")
            .cloned()
            .collect();
        list.sort_by(|a, b| a.position.cmp(&b.position).then_with(|| a.id.cmp(&b.id)));
        list
    }

    /// The place's voice rooms in their fixed order (`position`), so a row never moves under the
    /// cursor when someone talks or joins, hiding empty ephemeral rooms (`S7`).
    pub fn sorted_voice_channels(&self) -> Vec<Channel> {
        let mut list: Vec<Channel> = self
            .channels
            .iter()
            .filter(|c| c.kind == "voice")
            .filter(|c| {
                let is_mine = self.active_voice_channel.as_deref() == Some(c.id.as_str())
                    && !self.active_voice_is_home;
                if c.ephemeral == Some(true) {
                    let has_occ = self
                        .members
                        .values()
                        .any(|m| m.voice.as_ref().map(|v| v.channel.as_str()) == Some(c.id.as_str()));
                    if !has_occ && !is_mine {
                        return false;
                    }
                }
                true
            })
            .cloned()
            .collect();

        list.sort_by(|a, b| a.position.cmp(&b.position).then_with(|| a.id.cmp(&b.id)));
        list
    }

    /// The place's Lobby: its permanent voice room nobody owns, named « Lobby » (as the server
    /// seeds it), else the first room in order.
    pub fn lobby_room_id(&self) -> Option<String> {
        let rooms = self.sorted_voice_channels();
        rooms
            .iter()
            .find(|c| c.owner.is_none() && c.name.trim().eq_ignore_ascii_case("lobby"))
            .or_else(|| rooms.first())
            .map(|c| c.id.clone())
    }

    /// Permanent hub `#Lobby` room (`name.eq_ignore_ascii_case("lobby") && owner.is_none()`).
    pub fn find_lobby_room_id(&self) -> Option<String> {
        self.sorted_voice_channels()
            .into_iter()
            .find(|c| c.owner.is_none() && c.name.trim().eq_ignore_ascii_case("lobby"))
            .map(|c| c.id.clone())
    }

    /// True when the active view is the permanent hub `#Lobby` voice room (`owner.is_none()`).
    pub fn is_viewing_universal_lobby(&self) -> bool {
        let ActiveView::Room { channel_id, .. } = &self.active_view else {
            return false;
        };
        self.channels.iter().any(|c| {
            c.id == *channel_id
                && c.kind == "voice"
                && c.owner.is_none()
                && c.name.trim().eq_ignore_ascii_case("lobby")
        })
    }
}
