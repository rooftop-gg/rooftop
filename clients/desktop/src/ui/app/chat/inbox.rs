//! The inbox: unread and mentioned channels, bookmarks, moving to the next unread channel.
use crate::ui::*;

impl RooftopApp {
    pub fn toggle_bookmark(&mut self, item: crate::store::BookmarkItem, cx: &mut Context<Self>) {
        let added = self.store.toggle_bookmark(item);
        self.store.save();
        let w = Words::new(self.store.lang);
        self.push_toast(if added {
            w.t("Enregistré dans les favoris", "Saved to bookmarks")
        } else {
            w.t("Retiré des favoris", "Removed from bookmarks")
        });
        cx.notify();
    }

    pub fn remove_bookmark(&mut self, space_base: &str, channel_id: &str, msg_id: u64, cx: &mut Context<Self>) {
        if self.store.remove_bookmark(space_base, channel_id, msg_id) {
            self.store.save();
            cx.notify();
        }
    }

    pub(in crate::ui) fn inbox_channel_is_muted(&self, ch_id: &str) -> bool {
        if self.is_current_space_muted() {
            return true;
        }
        if self.room_notify_now(ch_id).as_deref() == Some("muted") {
            return true;
        }
        self.channels
            .iter()
            .find(|c| c.kind == "voice" && self.text_channel_for_room(&c.id).as_deref() == Some(ch_id))
            .is_some_and(|v| self.room_notify_now(&v.id).as_deref() == Some("muted"))
    }

    pub fn inbox_unread_channels(&self) -> Vec<(String, String, u32)> {
        if !self.rooms_synced {
            return Vec::new();
        }
        self.channels
            .iter()
            .filter_map(|ch| {
                let u = self.room_unread.get(&ch.id).copied().unwrap_or(0);
                (u > 0 && !self.inbox_channel_is_muted(&ch.id)).then(|| (ch.id.clone(), ch.name.clone(), u))
            })
            .collect()
    }

    pub(in crate::ui) fn refresh_inbox_mentions(&mut self) {
        self.inbox_mentions = None;
        if self.inbox_tab != InboxTab::Mentions || !self.rooms_synced || self.is_current_space_muted() {
            return;
        }
        let Some(me) = self.my_member() else { return };
        let name = me.name.trim();
        if name.is_empty() || name.contains(['"', '“', '”', '«', '»']) {
            return;
        }
        let q = format!(r#"mentions:"{name}""#);
        self.inbox_mentions = Some((self.active_server_url.clone(), q.clone(), Vec::new()));
        let _ = self.net_cmd_tx.send(NetCommand::Search {
            q, before: None, sort: Some(crate::protocol::SearchSort::Newest),
        });
    }

    /// Keep read mentions too. Local lines cover encrypted rooms and messages newer than the search.
    pub(in crate::ui) fn recent_mentions(&self) -> Vec<(&str, &str, &Message)> {
        if !self.rooms_synced || self.is_current_space_muted() {
            return Vec::new();
        }
        let remote = self.inbox_mentions.as_ref()
            .filter(|(base, _, _)| base == &self.active_server_url)
            .map(|(_, _, hits)| hits.as_slice()).unwrap_or_default();
        let (_, aliases) = self.my_mention_aliases_cached();
        // Fold the roster just once per list, not once per candidate message.
        let needles: Vec<_> = aliases.iter().map(|name| fold_mention_str(name)).collect();
        let longer: Vec<_> = self.members.values()
            .map(|m| fold_mention_str(m.name.trim()))
            .filter(|n| needles.iter().any(|a| n.len() > a.len() && n.starts_with(a)))
            .collect();
        let mut rows = Vec::new();
        let mut seen = HashSet::new();
        for ch in self.channels.iter().filter(|ch| ch.kind == "text") {
            if self.inbox_channel_is_muted(&ch.id) { continue; }
            let room = self.channels.iter().find(|r| r.kind == "voice"
                && r.text_id.as_deref() == Some(ch.id.as_str())).unwrap_or(ch);
            let held = self.messages.get(&ch.id).map(Vec::as_slice).unwrap_or_default();
            for m in held.iter().rev().take(100).chain(remote.iter().filter(|m| m.channel == ch.id)) {
                if !seen.insert(m.id) || Some(&m.author) == self.me.as_ref() || !m.text.contains('@')
                    || m.event.is_some() || m.sound.is_some() || self.is_member_blocked(&m.author)
                    || !text_mentions_any(&m.text, &aliases, &longer, false)
                { continue; }
                rows.push((room.id.as_str(), room.name.as_str(), m));
            }
        }
        rows.sort_unstable_by_key(|(_, _, m)| std::cmp::Reverse((m.at, m.id)));
        rows.truncate(50);
        rows
    }

    pub fn inbox_mention_channels(&self) -> Vec<(String, String, u32)> {
        if !self.rooms_synced {
            return Vec::new();
        }
        self.channels
            .iter()
            .filter_map(|ch| {
                let m = self.room_mentions.get(&ch.id).copied().unwrap_or(0);
                (m > 0 && !self.inbox_channel_is_muted(&ch.id)).then(|| (ch.id.clone(), ch.name.clone(), m))
            })
            .collect()
    }

    pub fn inbox_other_space_mentions(&self) -> Vec<(String, String, String, u32)> {
        let active_slug = self.rooms_synced.then(|| self.current_space_slug()).flatten();
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for s in &self.spaces {
            if active_slug.as_deref() == Some(s.slug.as_str())
                || self.is_space_muted(&s.slug)
                || !seen.insert(s.slug.as_str())
            {
                continue;
            }
            let m = self
                .live_space_unread(&s.slug)
                .map(|(_, m)| m)
                .unwrap_or(s.mentions);
            if m == 0 {
                continue;
            }
            if let Some(url) = self.space_url(&s.slug) {
                out.push((s.slug.clone(), s.name.clone(), url, m));
            }
        }
        out
    }

    pub fn inbox_unread_counts(&self) -> (u32, u32) {
        let room_unread: u32 = self
            .inbox_unread_channels()
            .into_iter()
            .map(|(_, _, u)| u)
            .fold(0u32, u32::saturating_add);
        let friends_unread: u32 = self
            .friends
            .iter()
            .map(|f| f.unread)
            .fold(0u32, u32::saturating_add);
        let groups_unread: u32 = self
            .dm_groups
            .iter()
            .map(|g| g.unread)
            .fold(0u32, u32::saturating_add);
        let asks: u32 = self.friend_asks.len().min(u32::MAX as usize) as u32;
        let active_mentions: u32 = self
            .inbox_mention_channels()
            .into_iter()
            .map(|(_, _, m)| m)
            .fold(0u32, u32::saturating_add);
        let other_mentions: u32 = self
            .inbox_other_space_mentions()
            .into_iter()
            .map(|(_, _, _, m)| m)
            .fold(0u32, u32::saturating_add);
        (
            room_unread
                .saturating_add(friends_unread)
                .saturating_add(groups_unread)
                .saturating_add(asks),
            active_mentions.saturating_add(other_mentions),
        )
    }

    pub fn mark_all_server_channels_read(&mut self, cx: &mut Context<Self>) {
        self.mark_all_rooms_read();
        self.dismiss_new_banner();
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Tous les salons marqués comme lus", "All channels marked as read"));
        cx.notify();
    }

    pub fn switch_adjacent_channel(&mut self, delta: isize, cx: &mut Context<Self>) {
        let ids: Vec<String> = self
            .channels
            .iter()
            .filter(|c| !c.kind.eq_ignore_ascii_case("category"))
            .map(|c| c.id.clone())
            .collect();
        let current = match &self.active_view {
            ActiveView::Room { channel_id, .. } => Some(channel_id.as_str()),
            _ => None,
        };
        if let Some(next_id) = crate::store::adjacent_channel_id(&ids, current, delta) {
            self.peek_room(&next_id);
            cx.notify();
        }
    }

    pub fn switch_adjacent_unread_channel(&mut self, delta: isize, cx: &mut Context<Self>) {
        let current = match &self.active_view {
            ActiveView::Room { channel_id, .. } => Some(channel_id.as_str()),
            _ => None,
        };
        let mut ordered: Vec<String> = self
            .standalone_text_channels()
            .into_iter()
            .map(|c| c.id)
            .collect();
        ordered.extend(self.sorted_voice_channels().into_iter().map(|c| c.id));
        let ids: Vec<String> = ordered
            .into_iter()
            .filter(|id| {
                current == Some(id.as_str())
                    || self.room_has_new(id)
                    || self.room_mention_count(id) > 0
            })
            .collect();
        if let Some(next_id) = crate::store::adjacent_channel_id(&ids, current, delta) {
            self.peek_room(&next_id);
            cx.notify();
        }
    }

    pub fn mark_space_read(&mut self, slug: &str, cx: &mut Context<Self>) {
        let clean = slug.trim().to_ascii_lowercase();
        let valid = !clean.is_empty()
            && clean.len() <= 64
            && clean.as_bytes()[0].is_ascii_alphanumeric()
            && clean.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if !valid {
            return;
        }
        if self.current_space_slug().is_some_and(|s| s.eq_ignore_ascii_case(&clean)) {
            self.mark_all_server_channels_read(cx);
            return;
        }
        if let Some(parked) = self.voice_space.as_mut()
            && crate::store::space_slug(&self.http.front_url, &parked.url)
                .is_some_and(|s| s.eq_ignore_ascii_case(&clean))
        {
            parked.room_unread.clear();
            parked.room_mentions.clear();
            parked.room_fresh_id.retain(|k, _| k.starts_with("dm:"));
        }
        self.snapshot_space_unread(&clean, 0, 0);
        let _ = self.home_cmd_tx.send(HomeCommand::SpaceRead(clean));
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Serveur marqué comme lu", "Server marked as read"));
        cx.notify();
    }

    pub fn category_has_unread(&self, cat_id: &str) -> bool {
        self.channels
            .iter()
            .filter(|c| c.category_id.as_deref() == Some(cat_id))
            .any(|c| {
                self.room_has_new(&c.id)
                    || self.room_mention_count(&c.id) > 0
                    || self.is_manual_unread(&c.id)
            })
    }

    pub fn mark_category_read(&mut self, cat_id: &str) {
        let ids: Vec<String> = self
            .channels
            .iter()
            .filter(|c| c.category_id.as_deref() == Some(cat_id))
            .map(|c| c.id.clone())
            .collect();
        for id in ids {
            if self.room_has_new(&id) || self.room_mention_count(&id) > 0 || self.is_manual_unread(&id) {
                self.mark_room_read(&id);
            }
        }
    }
}
