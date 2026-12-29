//! Single source of truth for Desktop presence resolution and live reconciliation
//! between Home (`FriendPerson`), Server (`Member`), and local self status (`store.status`).
//!
//! Every Desktop UI surface (members sidebar, friends list, DM header, DM dock, user profile
//! card, group info panel, home presence rail, quick switcher, mention autocomplete, room
//! settings, invite cards, voice stage, send-to modal) must read presence through these helpers
//! so the same person never shows conflicting status indicators across views.

use crate::{
    home::FriendPerson,
    i18n::Words,
    protocol::Member,
    store::PresenceStatus,
    ui::{
        RooftopApp,
        chrome::AvatarStatus,
        mentions_word_eq,
        modals::verified_member_handle,
    },
};

/// Canonical presence snapshot for any user, friend, member, bot, official account, or self.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedPresence {
    pub status: AvatarStatus,
    pub online: bool,
    pub in_voice: bool,
    pub is_bot: bool,
    pub is_official: bool,
    pub is_self: bool,
}

impl ResolvedPresence {
    /// Canonical presence for the signed-in local user.
    pub fn for_self(store_status: PresenceStatus, in_voice: bool) -> Self {
        let status = AvatarStatus::from_presence(store_status);
        Self {
            status,
            online: store_status != PresenceStatus::Invisible || in_voice,
            in_voice,
            is_bot: false,
            is_official: false,
            is_self: true,
        }
    }

    /// Canonical presence for an official Rooftop system account.
    pub fn official() -> Self {
        Self {
            status: AvatarStatus::Online,
            online: true,
            in_voice: false,
            is_bot: false,
            is_official: true,
            is_self: false,
        }
    }

    /// Canonical presence for a server bot member.
    pub fn bot(online: bool, in_voice: bool) -> Self {
        let effective_online = online || in_voice;
        Self {
            status: AvatarStatus::from_member(effective_online, true, None),
            online: effective_online,
            in_voice,
            is_bot: true,
            is_official: false,
            is_self: false,
        }
    }

    /// Canonical localized status label shared across Dock, Profile Card, DM Header,
    /// Friends List, Group Info, Switcher, and Invite Cards.
    pub fn label(&self, self_status: PresenceStatus, w: Words) -> &'static str {
        if self.is_official {
            return w.t("Support officiel Rooftop", "Official Rooftop Support");
        }
        if self.is_bot {
            return if self.online {
                w.t("Bot actif", "Bot active")
            } else {
                w.t("Bot hors ligne", "Bot offline")
            };
        }
        if self.is_self && self_status == PresenceStatus::Invisible {
            return w.status_invisible();
        }
        match self.status {
            AvatarStatus::Online => w.status_online(),
            AvatarStatus::Away => w.status_away(),
            AvatarStatus::Busy => w.status_busy(),
            AvatarStatus::Bot => w.t("Bot actif", "Bot active"),
            AvatarStatus::Offline => w.t("Hors ligne", "Offline"),
        }
    }
}

/// Normalizes a wire status string to the canonical shown subset (`"away"` / `"busy"`),
/// returning `None` for `"online"`, `"invisible"`, or empty values.
pub(crate) fn normalize_shown_status(raw: Option<&str>) -> Option<String> {
    match raw.map(str::trim) {
        Some("away") => Some("away".to_string()),
        Some("busy") => Some("busy".to_string()),
        _ => None,
    }
}

/// Pure, deterministic reconciliation between an optional server `Member` and its verified
/// Home `FriendPerson`. Calling this from member-first or friend-first surfaces yields the
/// exact same `ResolvedPresence`.
pub(crate) fn resolve_person_presence(
    member: Option<&Member>,
    friend: Option<&FriendPerson>,
    home_synced: bool,
) -> ResolvedPresence {
    if member.is_none() && friend.is_some_and(|f| f.official) {
        return ResolvedPresence::official();
    }
    let member_in_voice = member.is_some_and(|m| m.voice.is_some());
    if let Some(m) = member
        && m.bot == Some(true)
    {
        return ResolvedPresence::bot(m.online, member_in_voice);
    }
    let friend_in_voice = friend.is_some_and(|f| {
        f.online
            && f.room
                .as_deref()
                .map(str::trim)
                .is_some_and(|r| !r.is_empty())
    });
    let in_voice = member_in_voice || friend_in_voice;

    let (online, status_str): (bool, Option<&str>) = match (member, friend) {
        (Some(m), Some(f)) => {
            // Actively seated in voice on this server always displays as present in voice.
            // Otherwise, once Home WS is synced, Home is the canonical cross-server account authority
            // (so stale space cache snapshots never disagree with live friend presence).
            let online = if member_in_voice {
                true
            } else if home_synced {
                f.online
            } else {
                f.online || m.online
            };
            let status_str = if !online {
                None
            } else if f.online {
                f.status
                    .as_deref()
                    .filter(|s| matches!(s.trim(), "away" | "busy"))
                    .or_else(|| {
                        if home_synced && f.status.is_some() {
                            f.status.as_deref()
                        } else {
                            m.status
                                .as_deref()
                                .filter(|s| matches!(s.trim(), "away" | "busy"))
                                .or(f.status.as_deref())
                        }
                    })
            } else {
                m.status.as_deref()
            };
            (online, status_str)
        }
        (Some(m), None) => {
            let online = m.online || member_in_voice;
            (online, online.then_some(m.status.as_deref()).flatten())
        }
        (None, Some(f)) => (f.online, f.online.then_some(f.status.as_deref()).flatten()),
        (None, None) => (false, None),
    };

    ResolvedPresence {
        status: AvatarStatus::from_friend(online, status_str),
        online,
        in_voice,
        is_bot: false,
        is_official: false,
        is_self: false,
    }
}

impl RooftopApp {
    /// Canonical presence for the signed-in user.
    pub fn presence_for_self(&self) -> ResolvedPresence {
        let in_voice = self.active_voice_channel.is_some()
            || self
                .me
                .as_deref()
                .and_then(|id| self.members.get(id))
                .is_some_and(|m| m.voice.is_some());
        ResolvedPresence::for_self(self.store.status, in_voice)
    }

    /// Finds the verified Home `FriendPerson` linked to a trusted-server `Member` via
    /// ES256-verified `account_handle` (never mutable display names or untrusted servers).
    pub fn verified_friend_for_member<'a>(&'a self, m: &Member) -> Option<&'a FriendPerson> {
        let handle = verified_member_handle(m, self.is_trusted_rooftop_server())?;
        self.friends.iter().find(|f| !f.official && mentions_word_eq(&f.name, handle))
    }

    /// Finds the verified trusted-server `Member` linked to a Home `FriendPerson`.
    pub fn verified_member_for_friend<'a>(&'a self, f: &FriendPerson) -> Option<&'a Member> {
        if f.official || !self.is_trusted_rooftop_server() {
            return None;
        }
        self.members.values().find(|m| {
            verified_member_handle(m, true)
                .is_some_and(|handle| mentions_word_eq(&f.name, handle))
        })
    }

    /// Canonical presence for a server member, reconciled with self and verified Home friend state.
    pub fn presence_for_member(&self, m: &Member) -> ResolvedPresence {
        if self.me.as_deref() == Some(m.id.as_str()) {
            return ResolvedPresence::for_self(
                self.store.status,
                m.voice.is_some() || self.server_voice_here().is_some(),
            );
        }
        if m.bot == Some(true) {
            return ResolvedPresence::bot(m.online, m.voice.is_some());
        }
        let friend = self.verified_friend_for_member(m);
        resolve_person_presence(Some(m), friend, self.home_synced && self.home_live)
    }

    /// Canonical presence for a Home friend, reconciled with self and verified active-server member state.
    pub fn presence_for_friend(&self, f: &FriendPerson) -> ResolvedPresence {
        if f.official {
            return ResolvedPresence::official();
        }
        if self.home_me.as_deref() == Some(f.id.as_str()) {
            return self.presence_for_self();
        }
        let member = self.verified_member_for_friend(f);
        resolve_person_presence(member, Some(f), self.home_synced && self.home_live)
    }

    /// Canonical presence when a surface holds an optional `Member`, optional `FriendPerson`, or both.
    pub fn presence_for_person(
        &self,
        member: Option<&Member>,
        friend: Option<&FriendPerson>,
    ) -> ResolvedPresence {
        let is_self = member.is_some_and(|m| self.me.as_deref() == Some(m.id.as_str()))
            || (member.is_none()
                && friend.is_some_and(|f| self.home_me.as_deref() == Some(f.id.as_str())));
        if is_self {
            let in_voice = member.is_some_and(|m| m.voice.is_some())
                || self.active_voice_channel.is_some();
            return ResolvedPresence::for_self(self.store.status, in_voice);
        }
        if let Some(m) = member
            && m.bot == Some(true)
        {
            return ResolvedPresence::bot(m.online, m.voice.is_some());
        }
        let linked_friend = friend.or_else(|| member.and_then(|m| self.verified_friend_for_member(m)));
        let linked_member = member.or_else(|| linked_friend.and_then(|f| self.verified_member_for_friend(f)));
        resolve_person_presence(linked_member, linked_friend, self.home_synced && self.home_live)
    }

    /// Mirrors our own local `store.status` onto our active-server `Member` record immediately
    /// so every server-backed list stays in lockstep before the network round-trip finishes.
    pub(in crate::ui) fn sync_self_presence_to_members(&mut self) {
        let Some(me_id) = self.me.clone() else { return };
        if let Some(m) = self.members.get_mut(&me_id) {
            let in_voice = m.voice.is_some();
            m.online = self.store.status != PresenceStatus::Invisible || in_voice;
            m.status = if m.online {
                normalize_shown_status(Some(self.store.status.as_str()))
            } else {
                None
            };
        }
    }

    /// Reconciles one verified Home friend's live presence onto any matching active-server `Member`.
    pub(in crate::ui) fn sync_friend_presence_to_members(&mut self, friend: &FriendPerson) {
        if friend.official || !self.is_trusted_rooftop_server() {
            return;
        }
        let me_id = self.me.as_deref();
        for m in self.members.values_mut() {
            if Some(m.id.as_str()) == me_id {
                continue;
            }
            if verified_member_handle(m, true)
                .is_some_and(|handle| mentions_word_eq(&friend.name, handle))
            {
                m.online = friend.online || m.voice.is_some();
                m.status = if friend.online {
                    normalize_shown_status(friend.status.as_deref())
                } else {
                    None
                };
            }
        }
    }

    /// Reconciles all active-server `Member` rows from synced Home `friends` (used on Home/Server Welcome).
    /// Data flow is strictly one-way (Home -> active trusted server members): server events never mutate
    /// `self.friends`, preserving friend-online notifications and invisible-in-private-voice privacy.
    pub(in crate::ui) fn reconcile_members_from_friends(&mut self) {
        if !self.home_synced || !self.home_live || !self.is_trusted_rooftop_server() {
            return;
        }
        let me_id = self.me.as_deref();
        for m in self.members.values_mut() {
            if Some(m.id.as_str()) == me_id {
                continue;
            }
            let Some(handle) = verified_member_handle(m, true) else {
                continue;
            };
            if let Some(f) = self
                .friends
                .iter()
                .find(|f| !f.official && mentions_word_eq(&f.name, handle))
            {
                m.online = f.online || m.voice.is_some();
                m.status = if f.online {
                    normalize_shown_status(f.status.as_deref())
                } else {
                    None
                };
            }
        }
        self.sync_self_presence_to_members();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::Lang;

    fn mk_friend(id: &str, name: &str, online: bool, status: Option<&str>, room: Option<&str>) -> FriendPerson {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "name": name,
            "online": online,
            "status": status,
            "room": room,
        }))
        .expect("friend")
    }

    fn mk_member(
        id: &str,
        name: &str,
        account_handle: Option<&str>,
        online: bool,
        status: Option<&str>,
        in_voice: bool,
        bot: bool,
    ) -> Member {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "name": name,
            "accountHandle": account_handle,
            "player": !bot,
            "bot": bot,
            "online": online,
            "status": status,
            "voice": if in_voice {
                serde_json::json!({ "channel": "v1", "muted": false, "deafened": false })
            } else {
                serde_json::Value::Null
            },
        }))
        .expect("member")
    }

    #[test]
    fn synced_home_friend_away_overrides_stale_member_online_everywhere() {
        // Reproduces presence divergence: Home WS knows friend is `away`, while cached/lagging
        // server `Member` still reports `online` with no status.
        let friend = mk_friend("f1", "Castella", true, Some("away"), None);
        let member = mk_member("m1", "Castella", Some("Castella"), true, None, false, false);

        let from_both = resolve_person_presence(Some(&member), Some(&friend), true);
        let from_friend_only = resolve_person_presence(None, Some(&friend), true);
        assert_eq!(from_both.status, AvatarStatus::Away);
        assert_eq!(from_both.status, from_friend_only.status);
        assert!(from_both.online);
        assert_eq!(from_both.label(PresenceStatus::Online, Words::new(Lang::Fr)), "Absent");
        assert_eq!(from_both.label(PresenceStatus::Online, Words::new(Lang::En)), "Away");
    }

    #[test]
    fn synced_home_offline_overrides_stale_cached_member_unless_in_voice() {
        let offline_friend = mk_friend("f1", "Castella", false, None, None);
        let stale_member = mk_member("m1", "Castella", Some("Castella"), true, Some("busy"), false, false);
        let res = resolve_person_presence(Some(&stale_member), Some(&offline_friend), true);
        assert_eq!(res.status, AvatarStatus::Offline);
        assert!(!res.online);

        // If actively seated in voice on the server, member is visibly present in voice.
        let voice_member = mk_member("m1", "Castella", Some("Castella"), true, Some("busy"), true, false);
        let res_vc = resolve_person_presence(Some(&voice_member), Some(&offline_friend), true);
        assert_eq!(res_vc.status, AvatarStatus::Busy);
        assert!(res_vc.online);
        assert!(res_vc.in_voice);
    }

    #[test]
    fn self_invisible_and_bot_and_official_use_canonical_labels() {
        let w_fr = Words::new(Lang::Fr);
        let w_en = Words::new(Lang::En);

        let inv = ResolvedPresence::for_self(PresenceStatus::Invisible, false);
        assert_eq!(inv.status, AvatarStatus::Offline);
        assert!(!inv.online);
        assert_eq!(inv.label(PresenceStatus::Invisible, w_fr), "Invisible");
        assert_eq!(inv.label(PresenceStatus::Invisible, w_en), "Invisible");

        let bot_on = ResolvedPresence::bot(true, false);
        assert_eq!(bot_on.status, AvatarStatus::Bot);
        assert_eq!(bot_on.label(PresenceStatus::Online, w_fr), "Bot actif");

        let bot_off = ResolvedPresence::bot(false, false);
        assert_eq!(bot_off.status, AvatarStatus::Offline);
        assert_eq!(bot_off.label(PresenceStatus::Online, w_en), "Bot offline");

        let official = ResolvedPresence::official();
        assert_eq!(official.status, AvatarStatus::Online);
        assert_eq!(official.label(PresenceStatus::Online, w_en), "Official Rooftop Support");
    }

    #[test]
    fn verified_member_handle_blocks_untrusted_server_and_guest_spoofing() {
        let member = mk_member("m1", "Castella", Some("Castella"), true, Some("busy"), false, false);
        assert_eq!(verified_member_handle(&member, true), Some("Castella"));
        assert_eq!(verified_member_handle(&member, false), None);

        let mut guest = member.clone();
        guest.player = Some(false);
        assert_eq!(verified_member_handle(&guest, true), None);
    }
}
