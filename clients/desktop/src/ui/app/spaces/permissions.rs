//! What I may do here: my role, my rights in a room, when I may talk.
use crate::ui::*;

impl RooftopApp {
    /// This client as a member of the place it is on.
    pub fn my_member(&self) -> Option<&Member> {
        self.me.as_deref().and_then(|id| self.members.get(id))
    }

    /// Our step in a room (`shared/roles.ts` `stepIn`); with no room, in the place itself.
    pub fn my_step(&self, room: Option<&Channel>) -> Step {
        roles::step_in(room, self.my_member())
    }

    /// True when the user is signed into a Rooftop account (independent of their guest/member role on an external self-hosted server).
    pub fn has_rooftop_account(&self) -> bool {
        self.store.account_cookie.is_some() || self.home_me.is_some()
    }

    /// Whether this client is a guest (no signed-in account: talk, write, react only).
    pub fn is_self_guest(&self) -> bool {
        match self.my_member() {
            Some(m) => roles::step_in(None, Some(m)) == Step::Guest,
            None => self.store.account_cookie.is_none() && self.home_me.is_none(),
        }
    }

    /// Server-authoritative place capabilities (with local fallback only for older servers without `welcome.caps`).
    pub fn place_caps(&self) -> crate::protocol::PlaceCapabilities {
        if let Some(caps) = self.server_caps.clone() {
            return caps;
        }
        let open_hub = self.server_info.as_ref().and_then(|i| i.open) == Some(true);
        roles::compute_place_capabilities(
            self.my_member(),
            open_hub,
            self.server_is_staff,
            self.is_self_owner(),
            &self.roles,
        )
    }

    /// Server-authoritative per-channel capabilities (with local fallback only for older servers without `channel.caps`).
    pub fn channel_caps(&self, ch: &Channel) -> crate::protocol::ChannelCapabilities {
        if let Some(caps) = ch.caps.clone() {
            return caps;
        }
        let open_hub = self.server_info.as_ref().and_then(|i| i.open) == Some(true);
        let text_count = self.channels.iter().filter(|c| c.kind == "text").count();
        let p_caps = self.place_caps();
        let room_owner = ch.owner.as_deref().and_then(|id| self.members.get(id));
        roles::compute_channel_capabilities(
            self.my_member(),
            ch,
            open_hub,
            self.server_is_staff,
            self.is_afk_channel(ch),
            text_count,
            false,
            &self.roles,
            &p_caps,
            room_owner,
        )
    }

    /// True when the user has access to at least one Server Settings section.
    pub fn can_open_server_options(&self) -> bool {
        let c = self.place_caps();
        c.manage_server
            || c.manage_roles
            || c.manage_afk
            || c.manage_emojis
            || c.view_audit_log
            || c.ban_members
            || c.rename_others
            || c.transfer_server
            || c.delete_server
            || roles::leads(None, self.my_member())
    }

    /// The owner or a mod of this room: who moderates there (`channel_caps.moderate`).
    pub fn can_manage_room(&self, ch: &Channel) -> bool {
        self.channel_caps(ch).moderate
    }

    /// The owner alone of this room (or space admin on unowned rooms): who may manage secrets/webhooks.
    pub fn owns_room(&self, ch: &Channel) -> bool {
        self.channel_caps(ch).manage_webhooks
    }

    /// Whether we may act on someone in this room (mute, pause, kick, ban, move): above them.
    pub fn outranks_in(&self, room: Option<&Channel>, target: &Member) -> bool {
        roles::outranks_with_roles(room, self.my_member(), Some(target), &self.roles)
    }

    /// Whether we hold Rooftop platform-staff powers on the currently viewed server: strictly on the shared open Hub,
    /// never on someone else's private server.
    pub fn is_hub_staff(&self) -> bool {
        self.server_is_staff && self.server_info.as_ref().and_then(|i| i.open) == Some(true)
    }

    /// True only when connected to a first-party Rooftop-operated space host (never an untrusted third-party
    /// self-hosted server that could forge `rooftopTeam` badges on its member list).
    pub fn is_trusted_rooftop_server(&self) -> bool {
        let place = self.place_url.lock().clone();
        if !is_trusted_rooftop_host(&place, &self.http.front_url) {
            return false;
        }
        if !self.active_server_url.trim().is_empty()
            && !is_trusted_rooftop_host(&self.active_server_url, &self.http.front_url)
        {
            return false;
        }
        true
    }

    /// Server-authoritative room delete check (`ChannelCapabilities.delete`).
    pub fn may_delete_room(&self, ch: &Channel) -> bool {
        self.channel_caps(ch).delete
    }

    /// Server-authoritative room edit check (`ChannelCapabilities.edit`).
    pub fn may_edit_room(&self, ch: &Channel) -> bool {
        self.channel_caps(ch).edit
    }

    /// Room picture edit check: normal room editors, plus AFK room managers (`moderate` or unowned `manage_channels`).
    pub fn may_edit_room_image(&self, ch: &Channel) -> bool {
        if self.may_edit_room(ch) {
            return true;
        }
        self.is_afk_channel(ch)
            && (self.can_manage_room(ch)
                || (ch.owner.is_none() && self.place_caps().manage_channels))
    }

    /// Server-authoritative check for deleting another member's message (`ChannelCapabilities.delete_others_msg`).
    pub fn may_delete_others_msg(&self, room: Option<&Channel>) -> bool {
        room.is_some_and(|r| self.channel_caps(r).delete_others_msg)
    }

    /// Server-authoritative check for pinning/unpinning messages in a channel (`ChannelCapabilities.pin_messages`).
    pub fn may_pin_in_room(&self, ch: &Channel) -> bool {
        self.channel_caps(ch).pin_messages
    }

    /// Server-authoritative check for `/delete N` bulk purge (`ChannelCapabilities.purge_messages`).
    pub fn may_purge_in_room(&self, ch: &Channel) -> bool {
        self.channel_caps(ch).purge_messages
    }

    /// Whether one may write in a room, as the server decides it (`shared/roles.ts` `canIn` for `SEND_MESSAGES`: read
    /// only, overrides, roles), a pause aside (editing, mentions, the read-only bar). Not known yet who one is here:
    /// open unless read only.
    pub fn may_write_room(&self, ch_id: &str) -> bool {
        self.may_say_there(ch_id, false)
    }

    /// The composer's rule, in one place: one writes here only if one may (`may_write_room`) and is not paused.
    pub fn may_send_in(&self, ch_id: &str) -> bool {
        self.may_say_there(ch_id, true)
    }

    fn may_say_there(&self, ch_id: &str, with_pause: bool) -> bool {
        let Some(room) = self.channels.iter().find(|c| c.id == ch_id) else {
            return true;
        };
        if with_pause && self.my_pause_left(&room.id).is_some() {
            return false;
        }
        match self.my_member() {
            Some(me) => {
                if let Some(ref caps) = room.caps {
                    caps.write
                } else {
                    roles::can_in(Some(me), Some(room), roles::PERM_SEND_MESSAGES, &self.roles)
                }
            }
            None => room.readonly != Some(true) || self.can_manage_room(room),
        }
    }

    /// Whether a voice avatar should glow: yourself from your own mic, everyone else from LiveKit.
    pub fn is_speaking(&self, id: &str, is_me: bool) -> bool {
        let shared = &self.audio_shared;
        person_speaking(
            id,
            is_me,
            shared.transmitting.load(Ordering::Relaxed),
            shared.muted.load(Ordering::Relaxed) || shared.deafened.load(Ordering::Relaxed),
            &self.live_peers,
        )
    }

    /// `shared/protocol/voice.ts` `mayTalk`: AFK rooms, mic-locked Chill rooms, and rooms one is paused in stay listen-only.
    pub fn may_talk_in_room(&self, ch_id: &str) -> bool {
        let Some(ch) = self.channels.iter().find(|c| c.id == ch_id) else {
            return true;
        };
        if self.is_afk_channel(ch) || ch.mic_locked == Some(true) {
            return false;
        }
        self.my_pause_left(ch_id).is_none()
    }

    /// How long one is still paused in a room (its own pause, as `channels` and `paused` tell it), if one is.
    pub fn my_pause_left(&self, ch_id: &str) -> Option<Duration> {
        let me = self.me.as_deref()?;
        let from_list = self
            .channels
            .iter()
            .find(|c| c.id == ch_id)
            .and_then(|c| c.pauses.as_ref())
            .and_then(|p| p.get(me).copied());
        let until = self.paused_until.get(ch_id).copied().or(from_list)?;
        let left = until.saturating_sub(crate::ui::now_ms());
        (left > 0).then(|| Duration::from_millis(left))
    }

    pub fn may_talk_in_current_voice(&self) -> bool {
        if self.active_voice_is_home {
            return true;
        }
        let Some(ch) = self.active_voice_channel.as_deref() else {
            return true;
        };
        if self.room_muted.contains(ch) || self.room_deafened.contains(ch) {
            return false;
        }
        // The rooms on screen are another space's: the server of the call says no if we may not.
        if self.voice_space.is_some() {
            return true;
        }
        self.may_talk_in_room(ch)
    }
}

/// True only for first-party Rooftop-operated space servers (`*.rooftop.gg` over HTTPS or hosted under the
/// configured front domain + scheme + port), never untrusted third-party self-hosted servers.
pub fn is_trusted_rooftop_host(base: &str, front_url: &str) -> bool {
    let Ok(target) = url::Url::parse(base.trim()) else {
        return false;
    };
    let Some(host) = target.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    if target.scheme() == "https" && (host == "rooftop.gg" || host.ends_with(".rooftop.gg")) {
        return true;
    }
    if let Ok(front) = url::Url::parse(front_url.trim())
        && let Some(fhost) = front.host_str().map(|h| h.to_ascii_lowercase())
        && target.scheme() == front.scheme()
        && target.port_or_known_default() == front.port_or_known_default()
    {
        let domain = fhost.strip_prefix("new.").unwrap_or(&fhost);
        if !domain.is_empty() && (host == domain || host.ends_with(&format!(".{domain}"))) {
            return true;
        }
    }
    false
}
