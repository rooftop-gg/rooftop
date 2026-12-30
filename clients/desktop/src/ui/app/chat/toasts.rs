//! Message toasts: who sent it, showing it, opening its conversation.
use crate::ui::*;

impl RooftopApp {
    pub(in crate::ui) fn resolve_dm_sender(
        &self,
        with: &str,
        from: &str,
        note_name: &str,
        persona: Option<&crate::profiles::MessagePersona>,
    ) -> (String, Option<String>) {
        let friend_from = self.friends.iter().find(|f| f.id == from);
        let friend_with = self.friends.iter().find(|f| f.id == with);
        let group_member = is_group_id(with)
            .then(|| self.dm_groups.iter().find(|g| g.id == with))
            .flatten()
            .and_then(|g| g.people.iter().find(|p| p.id == from));
        let persona_name = persona
            .map(|p| p.name.trim())
            .filter(|s| !s.is_empty());
        let sender_name = if let Some(pn) = persona_name {
            pn.to_string()
        } else if !note_name.trim().is_empty() {
            note_name.trim().to_string()
        } else if let Some(f) = friend_from.or(friend_with) {
            f.name.clone()
        } else if let Some(gm) = group_member {
            gm.name.clone()
        } else {
            Words::new(self.store.lang).t("Ami", "Friend").to_string()
        };
        let avatar_id = persona
            .and_then(|p| p.avatar.clone())
            .or_else(|| friend_from.and_then(|f| f.avatar.clone()))
            .or_else(|| group_member.and_then(|gm| gm.avatar.clone()))
            .or_else(|| friend_with.and_then(|f| f.avatar.clone()));
        (sender_name, avatar_id)
    }

    pub(in crate::ui) fn push_msg_toast(
        &mut self,
        is_dm: bool,
        target_id: String,
        space_url: Option<String>,
        sender_name: String,
        context_label: Option<String>,
        avatar_id: Option<String>,
        avatar_is_home: bool,
        webhook_color: Option<u32>,
        preview: String,
        is_mention: bool,
        msg_id: Option<u64>,
    ) {
        if self.effective_alert_status() == PresenceStatus::Busy || !self.store.notify.in_app_toasts {
            return;
        }
        // Coalesce rapid messages from the same thread so the latest sender & preview stay on top.
        self.msg_toasts.retain(|t| {
            !(t.is_dm == is_dm && t.target_id == target_id && t.space_url == space_url)
        });
        let id = self.msg_toast_seq;
        self.msg_toast_seq = self.msg_toast_seq.wrapping_add(1);
        let avatar_space_url = space_url
            .clone()
            .or_else(|| (!is_dm && !avatar_is_home).then(|| self.active_server_url.clone()));
        self.msg_toasts.push(MsgToast {
            id,
            is_dm,
            target_id,
            msg_id,
            space_url,
            sender_name,
            context_label,
            avatar_id,
            avatar_is_home,
            avatar_space_url,
            webhook_color,
            preview,
            is_mention,
            expires: Instant::now() + Duration::from_secs(6),
        });
        while self.msg_toasts.len() > 3 {
            self.msg_toasts.remove(0);
        }
    }

    pub fn open_msg_toast_target(
        &mut self,
        is_dm: bool,
        target_id: &str,
        space_url: Option<&str>,
        msg_id: Option<u64>,
    ) {
        self.msg_toasts
            .retain(|t| !(t.is_dm == is_dm && t.target_id == target_id));
        self.active_modal = None;
        if is_dm {
            if target_id.trim().is_empty() {
                self.open_messages();
            } else if let Some(mid) = msg_id.filter(|&id| id > 0) {
                self.jump_to_dm_message(target_id, mid);
            } else {
                self.open_dm(target_id);
            }
        } else if let Some(room_name) = target_id.strip_prefix("voice:") {
            let target_base = space_url
                .filter(|u| !u.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| self.active_server_url.clone());
            if !room_name.trim().is_empty() && !target_base.trim().is_empty() {
                self.friend_voice_toasts.clear();
                self.send_telemetry("feat_friend_voice_notify", "joined".to_string());
                self.join_voice_in(&target_base, PendingVoice::Name(room_name.to_string()));
            }
        } else {
            if let Some(url) = space_url
                .filter(|u| !u.trim().is_empty() && !crate::store::same_server_url(u, &self.active_server_url))
            {
                if self.is_place_server(url) {
                    self.space_voice_chat_open = true;
                    let was_parked = self
                        .voice_space
                        .as_ref()
                        .is_some_and(|v| crate::store::same_server_url(&v.url, url));
                    if was_parked {
                        self.open_space(url.to_string());
                        self.pending_space_landing = false;
                    } else {
                        self.pending_join_room = Some(target_id.to_string());
                        self.pending_jump_msg = msg_id
                            .filter(|&id| id > 0)
                            .map(|id| (target_id.to_string(), id));
                        self.open_space(url.to_string());
                        return;
                    }
                }
            }
            // Clicking a room message alert should always reveal the chat column (unfold & exit fullscreen).
            self.space_voice_chat_open = true;
            if self.focused_stream(stream_view::StreamMode::Fullscreen).is_some() {
                self.stream_focus = None;
            }
            let in_this_voice = self.server_voice_here() == Some(target_id);
            if in_this_voice {
                self.leave_settings_if_needed();
                self.active_view = ActiveView::Room {
                    channel_id: target_id.to_string(),
                    read_only: false,
                };
                self.clear_room_unread(target_id);
                if let Some(mid) = msg_id.filter(|&id| id > 0) {
                    self.open_message(target_id, mid);
                } else {
                    self.ensure_room_history(target_id);
                    self.pin_chat_to_bottom();
                }
                self.auto_focus_chat = Some(At::Main);
            } else if let Some(mid) = msg_id.filter(|&id| id > 0) {
                self.open_message(target_id, mid);
            } else {
                self.peek_room(target_id);
            }
        }
    }
}
