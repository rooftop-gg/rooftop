//! Older and newer messages, jumping to one message or back to the present.
use crate::ui::*;

impl RooftopApp {
    pub fn jump_to_dm_message(&mut self, with: &str, id: u64) {
        let already_viewing =
            matches!(&self.active_view, ActiveView::Dm { with: cur } if cur == with);
        if already_viewing && self.chat_msg_indices.contains_key(&id) {
            self.jump_to = None;
            self.jump_to_chat_message(id);
            return;
        }
        if !already_viewing {
            self.open_dm(with);
        }
        self.chat_pinned_bottom = false;
        self.jump_to = Some((with.to_string(), id));
    }

    pub fn jump_to_chat_message(&mut self, msg_id: u64) {
        self.jump_flash_msg = Some((msg_id, Instant::now() + Duration::from_millis(1600)));
        self.jump_flash_at = At::Main;
        let active_key = match &self.active_view {
            ActiveView::Dm { with } => Some(with.clone()),
            ActiveView::Room { channel_id, .. } => self
                .text_channel_for_room(channel_id)
                .or_else(|| Some(channel_id.clone())),
            _ => None,
        };
        if let Some(&idx) = self.chat_msg_indices.get(&msg_id) {
            self.chat_scroll_restore = None;
            self.chat_pinned_bottom = false;
            self.chat_glide.cancel();
            if let Some((item_top, item_h)) = self.chat_row_px(idx) {
                let vp_h: f32 = self.chat_list.viewport_bounds().size.height.into();
                let max_y: f32 = self.chat_list.max_offset_for_scrollbar().y.into();
                let target_y = super::scroll::compute_centered_scroll_y(item_top, item_h, vp_h, max_y);
                self.chat_list
                    .set_offset_from_scrollbar(point(px(0.), px(-target_y)));
            } else {
                self.chat_list.scroll_to_reveal_item(idx);
            }
            if let Some(key) = active_key {
                self.chat_jump_settle = Some(ChatJumpSettle {
                    conv: self.chat_list_conv.clone(),
                    key,
                    msg_id,
                    until: Instant::now() + Duration::from_millis(900),
                    frames_left: 8,
                });
            }
        } else if let ActiveView::Room { channel_id, .. } = &self.active_view {
            let room_id = channel_id.clone();
            self.open_message(&room_id, msg_id);
        } else if let ActiveView::Dm { with } = &self.active_view {
            let with_id = with.clone();
            self.jump_to_dm_message(&with_id, msg_id);
        }
    }

    /// Resolve within the conversation only. A server nickname is not a trusted account identity.
    pub fn open_mention_target(&mut self, name: &str, cx: &mut Context<Self>) {
        if broad_mention_kind(name).is_some() {
            return;
        }
        let matches = |candidate: &str| mentions_word_eq(candidate, name);
        match &self.active_view {
            ActiveView::Dm { with } => {
                let id = if let Some(group) = self.dm_groups.iter().find(|g| g.id == *with) {
                    let mut people = group.people.iter().filter(|p| matches(&p.name));
                    let Some(person) = people.next() else { return };
                    if people.next().is_some() {
                        return;
                    }
                    person.id.clone()
                } else {
                    let Some(person) = self.known_person(with) else { return };
                    if !matches(&person.name) && !matches(friend_shown_name(&person)) {
                        return;
                    }
                    person.id
                };
                self.open_user_profile(None, Some(id), cx);
            }
            _ => {
                let mut members = self.members.values().filter(|m| matches(&m.name));
                let Some(member) = members.next() else { return };
                if members.next().is_none() {
                    self.open_user_profile(Some(member.id.clone()), None, cx);
                }
            }
        }
    }

    pub(in crate::ui) fn set_room_newer(&mut self, channel: &str, newer: bool) {
        if newer {
            self.room_newer.insert(channel.to_string());
        } else {
            self.room_newer.remove(channel);
        }
    }

    /// A link to a message (« Copier le lien du message ») or search result: its room's text, on that line.
    pub fn open_message(&mut self, room_id: &str, id: u64) {
        let Some(text_ch) = self.text_channel_for_room(room_id) else {
            return;
        };
        let held = self.messages.get(&text_ch).is_some_and(|lines| lines.iter().any(|m| m.id == id));
        let synced = self.room_history_synced.contains(&text_ch);
        let already_viewing = matches!(&self.active_view, ActiveView::Room { channel_id, .. } if channel_id == room_id);
        let current_history = already_viewing && held && synced;
        // A notification can arrive before the restored window has indexed the new row.
        // Jumping without an index would route straight back to open_message.
        if current_history && self.chat_msg_indices.contains_key(&id) {
            self.jump_to = None;
            self.jump_to_chat_message(id);
            return;
        }
        let connected = self.rooms_synced && !matches!(self.conn_status, ConnStatus::Offline | ConnStatus::Connecting);
        if !held && !connected {
            // Disconnected / reconnecting: defer the jump until Welcome instead of clearing
            // existing rows and losing the `around` command on a dead socket.
            self.pending_jump_msg = Some((room_id.to_string(), id));
            self.peek_room_view(room_id, false);
            return;
        }
        // Only fetch the latest page when the target is held in an unsynced room (partial live lines).
        // When `!held`, skip `peek_room`'s latest-page fetch so it never races with `around: Some(id)`.
        if !current_history {
            self.peek_room_view(room_id, held && !synced);
        }
        self.chat_pinned_bottom = false;
        self.chat_jump_settle = None;
        self.jump_to = Some((text_ch.clone(), id));
        if !held {
            self.room_synced_id.remove(&text_ch);
            self.room_synced_at_ms.remove(&text_ch);
            self.around_in_flight = Some((text_ch.clone(), id));
            let _ = self.net_cmd_tx.send(NetCommand::History {
                channel: text_ch,
                before: None,
                after: None,
                around: Some(id),
            });
        }
    }

    /// The next page toward the present, when the text is away from it.
    pub fn load_newer_messages(&mut self, text_ch: &str) {
        let Some(last) = self.messages.get(text_ch).and_then(|v| v.last()).map(|m| m.id) else {
            return;
        };
        if !self.room_newer.contains(text_ch) || self.newer_asked == Some(last) {
            return;
        }
        self.newer_asked = Some(last);
        let _ = self.net_cmd_tx.send(NetCommand::History {
            channel: text_ch.to_string(),
            before: None,
            after: Some(last),
            around: None,
        });
    }

    /// Sends a room `History` request (fresh latest page when `before` is `None`, or older page
    /// when `before` is `Some(id)`) and records it in per-channel FIFO order for response matching.
    pub(in crate::ui) fn send_room_history(&mut self, channel: String, before: Option<u64>) -> bool {
        if self
            .net_cmd_tx
            .send(NetCommand::History {
                channel: channel.clone(),
                before,
                after: None,
                around: None,
            })
            .is_ok()
        {
            let q = self.room_history_queue.entry(channel).or_default();
            if q.len() >= 16 {
                q.pop_front();
            }
            q.push_back(match before {
                Some(id) => RoomHistoryReq::Older(id),
                None => RoomHistoryReq::Fresh,
            });
            true
        } else {
            false
        }
    }

    /// Sends an incremental room `History` delta request (`after: Some(after_id)`) and records it
    /// in per-channel FIFO order for response matching.
    pub(in crate::ui) fn send_room_history_after(&mut self, channel: String, after_id: u64) -> bool {
        if self
            .net_cmd_tx
            .send(NetCommand::History {
                channel: channel.clone(),
                before: None,
                after: Some(after_id),
                around: None,
            })
            .is_ok()
        {
            let q = self.room_history_queue.entry(channel).or_default();
            if q.len() >= 16 {
                q.pop_front();
            }
            q.push_back(RoomHistoryReq::Delta(after_id));
            true
        } else {
            false
        }
    }

    /// Returns the safe contiguous `after` cursor for incremental delta sync, or `None` when a
    /// full latest-page fetch is required (legacy/stale cache, empty watermark, or away from present).
    /// Never uses raw `messages.last().id` because a live push on an unsynced room can sit past an offline gap.
    pub(in crate::ui) fn delta_sync_cursor(
        live_synced: bool,
        synced_id: Option<u64>,
        synced_at_ms: Option<u64>,
        now_ms: u64,
        away_from_present: bool,
    ) -> Option<u64> {
        if away_from_present {
            return None;
        }
        let after_id = synced_id.filter(|&id| id > 0)?;
        let fresh = synced_at_ms.is_some_and(|ts| {
            ts > 0 && now_ms.saturating_sub(ts) < SPACE_CACHE_FRESH_TTL_MS
        });
        if live_synced || fresh {
            Some(after_id)
        } else {
            None
        }
    }

    /// Reconciles a room's history with the server: uses an incremental `after` delta only from a
    /// proven contiguous per-channel watermark, and a background fresh latest page otherwise.
    pub(in crate::ui) fn sync_room_history(&mut self, text_ch: &str) -> bool {
        let has_cached = self.messages.get(text_ch).is_some_and(|v| !v.is_empty());
        if has_cached {
            if let Some(after_id) = Self::delta_sync_cursor(
                self.room_history_synced.contains(text_ch),
                self.room_synced_id.get(text_ch).copied(),
                self.room_synced_at_ms.get(text_ch).copied(),
                unix_now_ms(),
                self.room_newer.contains(text_ch),
            ) {
                return self.send_room_history_after(text_ch.to_string(), after_id);
            }
        }
        self.send_room_history(text_ch.to_string(), None)
    }

    /// Sends a DM `OpenThread` (fresh latest page when `before` is `None`) or `OlderThread`
    /// (`before: Some(id)`) request and records it in per-thread FIFO order for response matching.
    /// The server marks read what `OpenThread` sends: in a bubble scrolled up, whose last lines nobody sees, the same page
    /// is asked as older than all.
    pub(in crate::ui) fn send_dm_history(&mut self, with: String, before: Option<u64>) -> bool {
        let unseen = self.dm_dock.is_open(&with) && !self.dm_dock_pinned.contains(&with) && !self.is_viewing_dm(&with);
        let cmd = match before.or(unseen.then_some(OLDER_THAN_ALL)) {
            Some(b) => HomeCommand::OlderThread {
                with: with.clone(),
                before: b,
            },
            None => HomeCommand::OpenThread(with.clone()),
        };
        if self.home_cmd_tx.send(cmd).is_ok() {
            let q = self.dm_notes_queue.entry(with).or_default();
            if q.len() >= 16 {
                q.pop_front();
            }
            q.push_back(match before {
                Some(id) => RoomHistoryReq::Older(id),
                None => RoomHistoryReq::Fresh,
            });
            true
        } else {
            false
        }
    }

    /// Sends an incremental DM `OpenThreadAfter` delta request (`after: Some(after_id)`) and records
    /// it in per-thread FIFO order. Older Home servers that ignore `after` reply with `after: None`
    /// and are handled cleanly as a `Fresh` latest page.
    pub(in crate::ui) fn send_dm_history_after(&mut self, with: String, after_id: u64) -> bool {
        if self
            .home_cmd_tx
            .send(HomeCommand::OpenThreadAfter {
                with: with.clone(),
                after: after_id,
            })
            .is_ok()
        {
            let q = self.dm_notes_queue.entry(with).or_default();
            if q.len() >= 16 {
                q.pop_front();
            }
            q.push_back(RoomHistoryReq::Delta(after_id));
            true
        } else {
            false
        }
    }

    /// Reconciles a DM thread with the Home server: uses an incremental `after` delta only from a
    /// proven contiguous per-DM watermark, and a background fresh latest page otherwise.
    pub(in crate::ui) fn sync_dm_history(&mut self, with: &str) -> bool {
        let has_cached = self.dm_notes.get(with).is_some_and(|v| !v.is_empty());
        if has_cached {
            if let Some(after_id) = Self::delta_sync_cursor(
                self.dm_history_synced.contains(with),
                self.dm_synced_id.get(with).copied(),
                self.dm_synced_at_ms.get(with).copied(),
                unix_now_ms(),
                false,
            ) {
                return self.send_dm_history_after(with.to_string(), after_id);
            }
        }
        self.send_dm_history(with.to_string(), None)
    }

    /// Matches a `History`/`Notes` response against the echoed `after`/`before` cursor (authoritative
    /// on current servers) with a FIFO fallback for older servers that do not echo cursors.
    pub(in crate::ui) fn resolve_history_req(
        queues: &mut HashMap<String, VecDeque<RoomHistoryReq>>,
        key: &str,
        echoed_before: Option<u64>,
        echoed_after: Option<u64>,
        ids: impl Iterator<Item = u64>,
    ) -> RoomHistoryReq {
        if let Some(a) = echoed_after {
            if let Some(q) = queues.get_mut(key) {
                if let Some(pos) = q.iter().position(|x| *x == RoomHistoryReq::Delta(a)) {
                    q.drain(..=pos);
                } else if matches!(q.front(), Some(RoomHistoryReq::Delta(_))) {
                    q.pop_front();
                }
                if q.is_empty() {
                    queues.remove(key);
                }
            }
            return RoomHistoryReq::Delta(a);
        }
        if let Some(b) = echoed_before {
            if let Some(q) = queues.get_mut(key) {
                if let Some(pos) = q.iter().position(|x| *x == RoomHistoryReq::Older(b)) {
                    q.drain(..=pos);
                } else if matches!(q.front(), Some(RoomHistoryReq::Older(_))) {
                    q.pop_front();
                }
                if q.is_empty() {
                    queues.remove(key);
                }
            }
            return RoomHistoryReq::Older(b);
        }
        let Some(q) = queues.get_mut(key) else {
            return RoomHistoryReq::Fresh;
        };
        let max_id = ids.max();
        let mut matched = RoomHistoryReq::Fresh;
        while let Some(head) = q.pop_front() {
            match head {
                RoomHistoryReq::Fresh => {
                    matched = RoomHistoryReq::Fresh;
                    break;
                }
                RoomHistoryReq::Delta(_) => {
                    // Server omitted `after` (older server that ignored `after` and sent a full page):
                    // treat as Fresh so cached messages reconcile cleanly.
                    matched = RoomHistoryReq::Fresh;
                    break;
                }
                RoomHistoryReq::Older(cursor) => {
                    // An older page (`id < cursor`) can never contain a message with `id >= cursor`.
                    if max_id.is_none_or(|m| m < cursor) {
                        matched = RoomHistoryReq::Older(cursor);
                        break;
                    }
                }
            }
        }
        if q.is_empty() {
            queues.remove(key);
        }
        matched
    }

    /// « Aller au présent »: the latest page again, the text at its end.
    pub fn go_to_present(&mut self, text_ch: &str) {
        self.room_newer.remove(text_ch);
        self.messages.remove(text_ch);
        self.jump_to = None;
        self.pin_chat_to_bottom();
        self.send_room_history(text_ch.to_string(), None);
    }

    pub fn load_older_messages(&mut self, target: &str, is_dm: bool) {
        if is_dm {
            if let Some(first_id) = self.dm_notes.get(target).and_then(|v| v.first()).map(|n| n.id) {
                self.send_dm_history(target.to_string(), Some(first_id));
            }
        } else if let Some(text_ch) = self.text_channel_for_room(target) {
            if let Some(first_id) = self.messages.get(&text_ch).and_then(|v| v.first()).map(|m| m.id) {
                self.send_room_history(text_ch, Some(first_id));
            }
        }
    }
}
