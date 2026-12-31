//! Blocking someone, and what follows from the list the server keeps: their voice, and what their card shows.
use std::time::{Duration, Instant};

use crate::{
    home::{FriendPerson, HomeCommand},
    i18n::Words,
    protocol::Member,
    ui::{app::spaces::is_trusted_rooftop_host, modals::verified_member_handle, *},
};

/// How long the card waits for the server before it says that nothing changed.
const BLOCK_PATIENCE: Duration = Duration::from_secs(8);

/// What the open card asks before doing it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CardAsk {
    Block,
    Unfriend,
}

/// What the open profile card holds beside who it shows.
#[derive(Debug, Clone, Default)]
pub struct ProfileCard {
    /// Who it was opened on: blocked or removed from the friends, they stay on the card.
    pub person: Option<FriendPerson>,
    pub asking: Option<CardAsk>,
    /// A block or its end on its way to the server, by its nonce.
    pub sending: Option<(String, bool, Instant)>,
    /// The server did not take the last block.
    pub refused: bool,
    /// Whether the inline `+` server role picker is expanded inside the profile card.
    pub roles_open: bool,
}

/// The blocked person an account id or a verified handle leads to. A name shown on a server never does.
pub(in crate::ui) fn blocked_entry<'a>(
    blocked: &'a [FriendPerson],
    account: Option<&str>,
    handle: Option<&str>,
) -> Option<&'a FriendPerson> {
    blocked.iter().find(|one| {
        account == Some(one.id.as_str()) || handle.is_some_and(|handle| mentions_word_eq(&one.name, handle))
    })
}

/// The blocked person behind a member, on any server: one that lies about a handle only hides someone. Naming someone
/// to block asks more (`verified_member_handle`).
pub(in crate::ui) fn blocked_as<'a>(blocked: &'a [FriendPerson], member: &Member) -> Option<&'a FriendPerson> {
    let handle = member.account_handle.as_deref().map(str::trim).filter(|handle| !handle.is_empty())?;
    blocked_entry(blocked, None, Some(handle))
}

/// Whom to name to the server: their account when we know it, else the handle it verified. `None`: nobody to block.
pub(in crate::ui) fn block_target(account: Option<&str>, handle: Option<&str>) -> Option<String> {
    account.map(str::to_string).or_else(|| handle.map(|handle| format!("name:{handle}")))
}

/// The voices of a call the blocked people have: member ids in a server's room, accounts in a private call.
pub(in crate::ui) fn silenced_voices<'a>(
    blocked: &[FriendPerson],
    private_call: bool,
    members: impl Iterator<Item = &'a Member>,
) -> HashSet<String> {
    if blocked.is_empty() {
        return HashSet::new();
    }
    if private_call {
        return blocked.iter().map(|one| one.id.clone()).collect();
    }
    members
        .filter(|m| m.voice.is_some())
        .filter(|m| blocked_as(blocked, m).is_some())
        .map(|m| m.id.clone())
        .collect()
}

impl RooftopApp {
    /// Blocks someone or stops. The list the server sends back is what changes anything here.
    pub fn send_block(&mut self, id: &str, on: bool) {
        self.block_seq = self.block_seq.wrapping_add(1);
        let nonce = format!("block-{}", self.block_seq);
        self.profile_card.refused = false;
        self.profile_card.sending = Some((nonce.clone(), on, Instant::now()));
        let sent = self.home_live
            && self
                .home_cmd_tx
                .send(HomeCommand::BlockFriend { id: id.to_string(), on, nonce: nonce.clone() })
                .is_ok();
        if !sent {
            self.on_block_refused(&nonce);
        }
    }

    /// The server did not take it: said in the card when it is open, else as a notice.
    pub(in crate::ui) fn on_block_refused(&mut self, nonce: &str) {
        let Some((_, on, _)) = self.profile_card.sending.take_if(|(sent, ..)| sent == nonce) else {
            return;
        };
        if on && matches!(self.active_modal, Some(ModalKind::UserProfile { .. })) {
            self.profile_card.refused = true;
            return;
        }
        let w = Words::new(self.store.lang);
        self.push_toast(if on {
            w.t("Blocage impossible pour le moment. Réessaie.", "Could not block right now. Try again.")
        } else {
            crate::ui::errors::server_error_fallback(w)
        });
    }

    /// Whom the account blocked, as the server says it: from here or from another device.
    pub(in crate::ui) fn on_blocked_list(&mut self, list: Vec<FriendPerson>) {
        self.blocked_users = list;
        self.profile_card.sending = None;
        self.profile_card.refused = false;
        self.profile_card.asking = None;
        self.sync_silenced_voices();
    }

    /// Nothing came back in time: the card stops waiting.
    pub(in crate::ui) fn expire_block(&mut self, now: Instant) -> bool {
        let late = self
            .profile_card
            .sending
            .as_ref()
            .filter(|(_, _, at)| now.duration_since(*at) >= BLOCK_PATIENCE)
            .map(|(nonce, ..)| nonce.clone());
        if let Some(nonce) = &late {
            self.on_block_refused(nonce);
        }
        late.is_some()
    }

    /// Keeps the voices of the blocked people silent in the call at hand. What was chosen for each voice (its volume,
    /// cut or not) is left alone, and is found again once they are unblocked.
    pub(in crate::ui) fn sync_silenced_voices(&self) {
        let now = if self.active_voice_channel.is_some() {
            silenced_voices(&self.blocked_users, self.active_voice_is_home, self.voice_members().values())
        } else {
            HashSet::new()
        };
        let mut silenced = self.audio_shared.silenced_peers.lock();
        if *silenced != now {
            *silenced = now;
        }
    }

    /// Someone of the server on screen whom the account blocked: their lines stay out of sight.
    pub(in crate::ui) fn is_member_blocked(&self, id: &str) -> bool {
        !self.blocked_users.is_empty() && self.members.get(id).is_some_and(|m| blocked_as(&self.blocked_users, m).is_some())
    }

    /// The server of the call is one whose handles are verified.
    fn voice_is_trusted(&self) -> bool {
        match &self.voice_space {
            Some(space) => is_trusted_rooftop_host(&space.url, &self.http.front_url),
            None => self.is_trusted_rooftop_server(),
        }
    }

    /// Someone of the front desk, by their account: a friend, someone blocked, a request, or one of a group.
    pub(in crate::ui) fn known_person(&self, id: &str) -> Option<FriendPerson> {
        self.friends
            .iter()
            .chain(&self.blocked_users)
            .chain(&self.friend_asks)
            .chain(&self.friend_asked)
            .find(|one| one.id == id)
            .cloned()
            .or_else(|| {
                let one = self.dm_groups.iter().flat_map(|g| &g.people).find(|one| one.id == id)?;
                serde_json::from_value(serde_json::json!({
                    "id": one.id, "name": one.name, "avatar": one.avatar, "rooftopTeam": one.rooftop_team,
                }))
                .ok()
            })
    }

    /// The voice of the person on the card, when we are in the same call: who they are there, and the room's name.
    pub(in crate::ui) fn voice_with(&self, member: Option<&Member>, account: Option<&str>, handle: Option<&str>) -> Option<(String, String)> {
        let call = self.active_voice_channel.as_deref()?;
        if self.active_voice_is_home {
            let account = account.filter(|id| self.home_me.as_deref() != Some(id))?;
            let here = call == account || self.live_peers.iter().any(|p| p.id == account);
            return here.then(|| (account.to_string(), String::new()));
        }
        let trusted = self.voice_is_trusted();
        // A member of the server on screen is not one of the server we talk in.
        let member = member.filter(|_| self.voice_space.is_none());
        let them = self.voice_members().values().find(|m| {
            m.voice.as_ref().is_some_and(|v| v.channel == call)
                && match member {
                    Some(shown) => shown.id == m.id,
                    None => verified_member_handle(m, trusted).zip(handle).is_some_and(|(a, b)| mentions_word_eq(a, b)),
                }
        })?;
        let rooms = self.voice_space.as_ref().map_or(&self.channels, |space| &space.channels);
        let room = rooms.iter().find(|c| c.id == call).map(|c| c.name.clone()).unwrap_or_default();
        Some((them.id.clone(), room))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person(id: &str, name: &str) -> FriendPerson {
        serde_json::from_value(serde_json::json!({ "id": id, "name": name })).unwrap()
    }
    fn member(id: &str, name: &str, handle: Option<&str>) -> Member {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": name, "accountHandle": handle, "player": handle.is_some(), "admin": false, "online": true,
            "voice": { "channel": "r1", "muted": false, "deafened": false },
        }))
        .unwrap()
    }

    #[test]
    fn someone_who_is_not_a_friend_is_blocked_by_their_verified_handle() {
        assert_eq!(block_target(None, Some("Theo")).as_deref(), Some("name:Theo"));
        assert_eq!(block_target(Some("theo-id"), Some("Theo")).as_deref(), Some("theo-id"));
        assert_eq!(block_target(None, None), None, "a guest has no account to block");
    }

    #[test]
    fn a_blocked_person_is_known_by_account_or_handle_never_by_a_shown_name() {
        let blocked = [person("theo-id", "Theo")];
        assert!(blocked_entry(&blocked, Some("theo-id"), None).is_some());
        assert!(blocked_entry(&blocked, None, Some("theo")).is_some());
        assert!(blocked_entry(&blocked, None, None).is_none());
        let voices = |m: Member| silenced_voices(&blocked, false, [&m].into_iter());
        assert!(voices(member("m1", "Un autre nom", Some("Theo"))).contains("m1"));
        assert!(voices(member("m2", "Theo", Some("Ana"))).is_empty(), "someone else who took the name");
        assert!(voices(member("m3", "Theo", None)).is_empty(), "a guest who took the name");
    }

    #[test]
    fn in_a_private_call_the_voice_is_the_account() {
        let blocked = [person("theo-id", "Theo")];
        assert!(silenced_voices(&blocked, true, [].into_iter()).contains("theo-id"));
        assert!(silenced_voices(&[], true, [].into_iter()).is_empty());
    }
}
