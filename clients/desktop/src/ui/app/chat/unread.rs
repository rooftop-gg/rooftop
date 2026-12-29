//! Unread counts and read marks: badges, marking read or unread, notifications cleared.
use crate::ui::*;

impl RooftopApp {
    /// What the app's icon counts: only what is for you (friends' words, friend requests, rooms
    /// where someone tagged you), as Electron's `forYou`. A room merely written in never counts.
    pub fn total_unread_count(&self) -> u32 {
        self.unread_badge_breakdown().2
    }

    pub fn dm_unread_count(&self) -> u32 {
        if !self.store.notify_badges {
            return 0;
        }
        let friends_unread = self
            .friends
            .iter()
            .map(|f| f.unread)
            .fold(0u32, u32::saturating_add);
        let groups_unread = self
            .dm_groups
            .iter()
            .map(|g| g.unread)
            .fold(0u32, u32::saturating_add);
        friends_unread.saturating_add(groups_unread)
    }

    /// Everything waiting in Messages: unread DM/group messages plus incoming friend requests
    /// (matches web `peopleWaiting`).
    pub fn messages_unread_count(&self) -> u32 {
        self.unread_badge_breakdown().0
    }

    /// Total unread `@mentions` across rooms (counted on Home and the OS app icon).
    pub fn room_mentions_total(&self) -> u32 {
        self.unread_badge_breakdown().1
    }

    pub(in crate::ui) fn unread_badge_breakdown(&self) -> (u32, u32, u32) {
        // While a cached snapshot is displayed before `Welcome`, rely on `live_space_unread`/`s.mentions`
        // for the target space instead of stale cached `room_mentions` (avoids both double-counting and under-counting).
        let active_mentions: u32 = self
            .inbox_mention_channels()
            .into_iter()
            .map(|(_, _, m)| m)
            .fold(0u32, u32::saturating_add);
        let other_space_mentions: u32 = self
            .inbox_other_space_mentions()
            .into_iter()
            .map(|(_, _, _, m)| m)
            .fold(0u32, u32::saturating_add);
        let mentions = active_mentions.saturating_add(other_space_mentions);
        compute_unread_badge_parts(
            self.store.notify_badges,
            self.dm_unread_count(),
            self.friend_asks.len().min(u32::MAX as usize) as u32,
            mentions,
        )
    }

    pub fn clear_room_unread(&mut self, room_id: &str) {
        self.clear_room_unread_inner(room_id, true);
    }

    /// Clears unread counts/mentions and surfaces the « N nouveaux » pill without hijacking the
    /// user's current scroll position (used on Alt+Tab focus regain, scroll-to-bottom, and live
    /// read-cursor syncs while already in the channel).
    pub fn clear_room_unread_in_place(&mut self, room_id: &str) {
        self.clear_room_unread_inner(room_id, false);
    }

    fn clear_room_unread_inner(&mut self, room_id: &str, jump_to_fresh: bool) {
        // Opened now: what was new is kept for the banner before it is read.
        let opened = matches!(&self.active_view, ActiveView::Room { channel_id, .. } if channel_id == room_id);
        if opened && let Some(tc) = self.text_channel_for_room(room_id) {
            let count = self.room_unread.get(&tc).copied().unwrap_or(0);
            if count > 0 && self.room_fresh_id.contains_key(&tc) {
                let tagged = self.room_mentions.get(&tc).copied().unwrap_or(0);
                self.new_banner = Some(NewBanner { channel: tc, count, tagged });
                if jump_to_fresh {
                    self.new_jump_pending = true;
                } else {
                    self.new_jump_pending = false;
                }
            }
        }
        let tc_opt = self.text_channel_for_room(room_id);
        let had_unread = self.room_unread.get(room_id).copied().unwrap_or(0) > 0
            || self.room_mentions.get(room_id).copied().unwrap_or(0) > 0
            || tc_opt.as_ref().is_some_and(|tc| {
                self.room_unread.get(tc).copied().unwrap_or(0) > 0
                    || self.room_mentions.get(tc).copied().unwrap_or(0) > 0
            });
        self.room_unread.remove(room_id);
        self.room_mentions.remove(room_id);
        let mut sent = self.mark_channel_read_inner(room_id);
        if let Some(ref tc) = tc_opt {
            self.room_unread.remove(tc);
            self.room_mentions.remove(tc);
            sent |= self.mark_channel_read_inner(tc);
        }
        // Opening an unread channel before its `History` arrives still marks it read on the server
        // immediately so phones/other devices dismiss their notifications even if the user leaves
        // or switches channels before history loads.
        if had_unread && !sent && self.rooms_synced {
            let target = tc_opt.as_deref().unwrap_or(room_id);
            if self.room_reads.contains_key(target)
                || self.channels.iter().any(|c| c.id == target && c.kind == "text")
            {
                let _ = self.net_cmd_tx.send(NetCommand::Read {
                    channel: target.to_string(),
                    up_to: JS_SAFE_MAX,
                    rewind: false,
                });
            }
        }
        Self::dismiss_room_notifications(room_id, tc_opt.as_deref());
    }

    /// « Marquer comme lu » on a room's row: its text read to its last line, without opening it.
    pub fn mark_room_read(&mut self, room_id: &str) {
        let tc = self.text_channel_for_room(room_id).unwrap_or_else(|| room_id.to_string());
        self.clear_manual_unread_for(room_id);
        if self.new_banner.as_ref().is_some_and(|b| b.channel == tc || b.channel == room_id) {
            self.new_banner = None;
            self.new_jump_pending = false;
        }
        for key in [room_id, tc.as_str()] {
            self.room_unread.remove(key);
            self.room_mentions.remove(key);
            self.room_fresh_id.remove(key);
        }
        Self::dismiss_room_notifications(room_id, Some(tc.as_str()));
        if self.room_reads.contains_key(&tc) || self.channels.iter().any(|c| c.id == tc && c.kind == "text") {
            // The server keeps it at the channel's last message, whatever is asked beyond.
            let _ = self.net_cmd_tx.send(NetCommand::Read { channel: tc, up_to: JS_SAFE_MAX, rewind: false });
        }
    }

    /// « Tout marquer comme lu »: every room of the place.
    pub fn mark_all_rooms_read(&mut self) {
        self.manual_unread_channel = None;
        self.room_unread.clear();
        self.room_mentions.clear();
        if let Some(slug) = self.current_space_slug() {
            self.snapshot_space_unread(&slug, 0, 0);
        }
        // « New » lines of rooms go too; those of private conversations stay.
        self.room_fresh_id.retain(|key, _| key.starts_with("dm:"));
        let _ = self.net_cmd_tx.send(NetCommand::ReadAll);
        // Dismiss only the active server's channels so unread mentions from other spaces stay intact.
        let mut tags = Vec::with_capacity(self.channels.len() * 2);
        for ch in &self.channels {
            tags.push(format!("room:{}", ch.id));
            tags.push(format!("mention:{}", ch.id));
        }
        os_shell::dismiss_desktop_notifications(&tags);
    }

    pub(in crate::ui) fn dismiss_room_notifications(room_id: &str, text_channel: Option<&str>) {
        let mut tags = vec![format!("room:{room_id}"), format!("mention:{room_id}")];
        if let Some(tc) = text_channel.filter(|tc| *tc != room_id) {
            tags.push(format!("room:{tc}"));
            tags.push(format!("mention:{tc}"));
        }
        os_shell::dismiss_desktop_notifications(&tags);
    }

    pub(in crate::ui) fn dismiss_dm_notifications(with: &str) {
        os_shell::dismiss_desktop_notifications(&[
            format!("dm:{with}"),
            format!("wizz:{with}"),
            format!("call:{with}"),
            format!("online:{with}"),
        ]);
    }

    pub(in crate::ui) fn queue_user_attention(&mut self, critical: bool) {
        if self.last_window_focused {
            return;
        }
        self.pending_cancel_attention = false;
        self.pending_user_attention = Some(self.pending_user_attention.unwrap_or(false) || critical);
    }

    /// Resolve a sender's already-loaded avatar to a cached PNG path without ever caching a fallback
    /// placeholder under a real remote avatar URL (and scoped to the explicit `space_base` when set).
    pub(in crate::ui) fn notif_avatar_path(
        &self,
        file: Option<&str>,
        is_home: bool,
        space_base: Option<&str>,
        fallback_name: &str,
    ) -> Option<std::path::PathBuf> {
        if let Some(idx) = crate::profiles::preset_avatar_index(file) {
            let img = self.images.preset_avatar(idx)?;
            return os_shell::cache_notification_avatar(&format!("preset:{idx}"), &img);
        }
        if let Some(f) = file.map(str::trim).filter(|s| !s.is_empty() && *s != "none") {
            let url = if f.starts_with("http://") || f.starts_with("https://") {
                f.to_string()
            } else if is_home {
                self.home_file_url(f)
            } else {
                let base = space_base.unwrap_or(&self.active_server_url);
                format!("{}/files/{f}", base.trim_end_matches('/'))
            };
            let cache_key = crate::assets::canonical_avatar_cache_key(&url);
            // Hit RAM or bounded local disk cache synchronously so one-shot OS notifications carry
            // the real custom avatar even on cold start; if not cached yet, trigger async fetch for
            // subsequent notifications and show the deterministic portrait so this alert isn't blank.
            if let Some(img) = self.images.get_or_load_cached_avatar(&url) {
                return os_shell::cache_notification_avatar(&format!("remote:{cache_key}"), &img);
            }
            let tx = self.async_tx.clone();
            let _ = self
                .images
                .avatar_fetch_state(url, self.http.client.clone(), move || {
                    let _ = tx.send(AsyncResult::RemoteImageReady {
                        remeasure_chat: false,
                    });
                });
            let img = self.images.avatar_for_name(fallback_name)?;
            return os_shell::cache_notification_avatar(&format!("p:{fallback_name}"), &img);
        }
        let img = self.images.avatar_for_name(fallback_name)?;
        os_shell::cache_notification_avatar(&format!("p:{fallback_name}"), &img)
    }

    /// Whether anything in the place is unread (for the menu's « Tout marquer comme lu »).
    pub fn any_room_unread(&self) -> bool {
        self.room_unread.values().any(|n| *n > 0) || self.room_mentions.values().any(|n| *n > 0)
    }

    /// Escape, or the tick: all of it read, the banner and the « New » line go.
    pub fn dismiss_new_banner(&mut self) {
        if let Some(banner) = self.new_banner.take() {
            let needs_read = self.room_has_new(&banner.channel)
                || self.room_mention_count(&banner.channel) > 0
                || self.is_manual_unread(&banner.channel);
            self.room_fresh_id.remove(&banner.channel);
            if needs_read {
                self.mark_room_read(&banner.channel);
            }
        }
        self.new_jump_pending = false;
    }

    pub fn is_room_chat_folded(&self, room_id: &str) -> bool {
        !self.is_text_only_channel(room_id)
    }

    pub fn is_manual_unread(&self, room_or_ch: &str) -> bool {
        let Some(ref mu) = self.manual_unread_channel else {
            return false;
        };
        mu == room_or_ch || self.text_channel_for_room(room_or_ch).as_deref() == Some(mu.as_str())
    }

    pub(in crate::ui) fn clear_manual_unread_for(&mut self, room_or_ch: &str) {
        if self.is_manual_unread(room_or_ch) {
            self.manual_unread_channel = None;
        }
    }

    pub(in crate::ui) fn can_auto_mark_room_read(&self, room_id: &str) -> bool {
        let fullscreen_active = self
            .focused_stream(stream_view::StreamMode::Fullscreen)
            .is_some();
        is_actively_viewing_room_chat(
            true,
            self.is_room_chat_folded(room_id),
            fullscreen_active,
            self.last_window_focused,
            self.is_chat_at_bottom(),
        ) && !self.is_manual_unread(room_id)
    }

    /// Read up to the last line we hold of a text channel: the server keeps it for all our devices.
    pub fn mark_channel_read(&mut self, channel: &str) {
        self.mark_channel_read_inner(channel);
    }

    fn mark_channel_read_inner(&mut self, channel: &str) -> bool {
        // A channel come after the welcome has no mark yet: the server starts one.
        let up_to = match self.room_reads.get(channel) {
            Some(&up_to) => up_to,
            None if self.channels.iter().any(|c| c.id == channel && c.kind == "text") => 0,
            None => return false,
        };
        let Some(last) = self.messages.get(channel).and_then(|lines| lines.iter().map(|m| m.id).max()) else {
            return false;
        };
        if last <= up_to {
            return false;
        }
        self.room_reads.insert(channel.to_string(), last);
        let _ = self.net_cmd_tx.send(NetCommand::Read {
            channel: channel.to_string(),
            up_to: last,
            rewind: false,
        });
        true
    }

    /// « Marquer comme non lu » from a specific message: rewind the read cursor to `msg_id - 1` across devices.
    pub fn mark_message_unread(&mut self, channel: &str, msg_id: u64) {
        let up_to = msg_id.saturating_sub(1);
        self.manual_unread_channel = Some(channel.to_string());
        self.room_reads.insert(channel.to_string(), up_to);
        self.room_fresh_id.insert(channel.to_string(), msg_id);
        let cur = self.room_unread.get(channel).copied().unwrap_or(0);
        self.room_unread.insert(channel.to_string(), cur.max(1));
        let _ = self.net_cmd_tx.send(NetCommand::Read {
            channel: channel.to_string(),
            up_to,
            rewind: true,
        });
    }

    /// « Marquer comme non lu » from a specific DM message: rewind `reads.up_to` to `msg_id - 1` across devices.
    pub fn mark_dm_message_unread(&mut self, with: &str, msg_id: u64) {
        let up_to = msg_id.saturating_sub(1);
        self.dm_fresh_id.insert(with.to_string(), msg_id);
        if let Some(f) = self.friends.iter_mut().find(|x| x.id == with) {
            f.unread = f.unread.max(1);
        }
        let _ = self.home_cmd_tx.send(HomeCommand::MarkReadUpTo {
            with: with.to_string(),
            up_to,
            force: true,
        });
    }

    /// The server said where we stopped reading a channel: its dot and @ say what is left, as its notify setting allows.
    pub(in crate::ui) fn apply_channel_read(&mut self, mark: crate::protocol::ChannelRead, opening: bool) {
        let room_id = self
            .channels
            .iter()
            .find(|c| c.kind == "voice" && self.text_channel_for_room(&c.id).as_deref() == Some(mark.channel.as_str()))
            .map(|c| c.id.clone())
            .unwrap_or_else(|| mark.channel.clone());
        // Keep channel unread/mention maps accurate even while the whole server is snoozed so
        // unmuting or timed snooze expiry restores pre-existing badges immediately (matching Web).
        let mode = self
            .room_notify_now(&room_id)
            .or_else(|| self.room_notify_now(&mark.channel))
            .unwrap_or_else(|| self.default_room_notify_mode().to_string());
        let dot = room_line_alert(&mode, false).dot || (mode != "muted" && self.in_private_space());
        let tagged = if mode == "muted" { 0 } else { mark.tagged };
        let unread = if dot { mark.unread } else { 0 };
        if unread > 0 {
            self.room_unread.insert(mark.channel.clone(), unread);
        } else {
            self.room_unread.remove(&mark.channel);
        }
        if tagged > 0 {
            self.room_mentions.insert(mark.channel.clone(), tagged);
        } else {
            self.room_mentions.remove(&mark.channel);
        }
        // On arrival or explicit rewind, « New » goes over the first line after where we stopped.
        if (opening || mark.rewind) && mark.unread > 0 {
            if mark.rewind {
                self.room_fresh_id.insert(mark.channel.clone(), mark.up_to.saturating_add(1));
            } else {
                self.room_fresh_id.entry(mark.channel.clone()).or_insert(mark.up_to.saturating_add(1));
            }
        }
        // All read elsewhere (another device, the menu): no « New » line left over it, unless it is on screen now.
        let on_screen = !self.in_parked_voice_event
            && match &self.active_view {
                ActiveView::Room { channel_id, .. } => self.text_channel_for_room(channel_id).as_deref() == Some(mark.channel.as_str()),
                _ => false,
            };
        if !opening && !mark.rewind && mark.unread == 0 && !on_screen {
            self.room_fresh_id.remove(&mark.channel);
        }
        let known = self.room_reads.get(&mark.channel).copied().unwrap_or(0);
        if mark.rewind {
            self.room_reads.insert(mark.channel, mark.up_to);
        } else {
            self.room_reads.insert(mark.channel, known.max(mark.up_to));
        }
    }

    /// A room's unread indicator: lines written since its own text was last read (never bleeds #general onto voice rooms without their own text channel).
    pub fn room_has_new(&self, room_id: &str) -> bool {
        let tc = self.own_text_of_room(room_id);
        self.room_unread.get(room_id).copied().unwrap_or(0) > 0
            || tc.as_deref().and_then(|id| self.room_unread.get(id).copied()).unwrap_or(0) > 0
    }

    /// A room's red number: unread lines that tag me in this room's own text channel.
    pub fn room_mention_count(&self, room_id: &str) -> u32 {
        let tc = self.own_text_of_room(room_id);
        self.room_mentions.get(room_id).copied().unwrap_or(0)
            + tc.as_deref()
                .filter(|id| *id != room_id)
                .and_then(|id| self.room_mentions.get(id).copied())
                .unwrap_or(0)
    }

    pub fn clear_active_unread(&mut self) {
        match self.active_view.clone() {
            ActiveView::Dm { with } => {
                let mut had = false;
                if let Some(f) = self.friends.iter_mut().find(|x| x.id == with) {
                    if f.unread > 0 {
                        f.unread = 0;
                        had = true;
                    }
                }
                if let Some(g) = self.dm_groups.iter_mut().find(|x| x.id == with) {
                    if g.unread > 0 {
                        g.unread = 0;
                        had = true;
                    }
                }
                if had {
                    let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(with.clone()));
                }
                Self::dismiss_dm_notifications(&with);
            }
            ActiveView::Room {
                channel_id,
                read_only,
            } => {
                let _ = read_only;
                // `peek_room` pins to bottom and calls `clear_room_unread` directly; focus regain / scroll-to-bottom enter here
                // and must NEVER yank scroll up to an earlier mention on focus regain or scroll-to-bottom.
                if self.can_auto_mark_room_read(&channel_id) {
                    self.clear_room_unread_in_place(&channel_id);
                }
            }
            _ => {}
        }
    }
}
