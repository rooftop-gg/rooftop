//! The message list: its scroll position, row heights, staying at the bottom, the scrollbar.
use crate::ui::*;

pub(crate) const CHAT_SCROLL_MEMORY_CAP: usize = 256;
pub(crate) const ROOMS_SCROLL_MEMORY_CAP: usize = 128;
/// Bounded LRU capacity of pre-measured `gpui::ListState` instances kept warm across switches.
pub(crate) const CHAT_LIST_LRU_CAP: usize = 8;
/// Only measure every row eagerly for tiny threads; larger threads use `with_uniform_item_height`
/// so opening a room never stalls the UI thread shaping hundreds of off-screen messages.
pub(crate) const CHAT_MEASURE_ALL_CAP: usize = 24;
/// Fallback row height estimate for virtualized chat lists (> `CHAT_MEASURE_ALL_CAP` rows).
pub(crate) const CHAT_ESTIMATED_ROW_H: f32 = 46.0;

/// Cached already-measured `gpui::ListState` for a recently viewed room or DM.
pub(in crate::ui) struct CachedChatList {
    pub list: gpui::ListState,
    pub rows: std::rc::Rc<Vec<(room::ChatRowKey, u64)>>,
    pub style: (u32, bool),
    pub seq: u64,
}

/// Resolves a saved anchor message ID against ordered message IDs, falling back to the nearest
/// surviving neighbor after it (or the last message before it) when the exact anchor was deleted.
pub(crate) fn resolve_anchor_message_id(visible_ids: &[u64], anchor_id: u64) -> Option<(u64, bool)> {
    if visible_ids.is_empty() {
        return None;
    }
    if visible_ids.contains(&anchor_id) {
        return Some((anchor_id, true));
    }
    if let Some(&after) = visible_ids.iter().find(|&&id| id > anchor_id) {
        return Some((after, false));
    }
    visible_ids.last().copied().map(|id| (id, false))
}

/// Saved viewport position for a conversation, anchored to the top visible row key so new
/// messages arriving while away never drift the reader's place.
#[derive(Clone, Debug)]
pub(in crate::ui) struct SavedChatScroll {
    pub pinned_bottom: bool,
    pub anchor_key: Option<room::ChatRowKey>,
    pub fallback_msg_id: Option<u64>,
    pub offset_in_item: f32,
    pub px_above: f32,
    pub seq: u64,
}

/// Pending scroll restore applied once the switched conversation's rows are bound and laid out.
#[derive(Clone, Debug)]
pub(in crate::ui) struct PendingChatScrollRestore {
    pub conv: String,
    pub anchor_key: Option<room::ChatRowKey>,
    pub fallback_msg_id: Option<u64>,
    pub offset_in_item: f32,
    pub px_above: f32,
    pub frames_left: u8,
}

/// Canonical server key used to namespace room scroll positions so identically named/ID'd channels
/// on different servers never collide.
pub(crate) fn normalize_server_scroll_key(url: &str) -> String {
    url.trim().trim_end_matches('/').to_lowercase()
}

/// Inserts a bounded LRU entry into `map`, evicting the oldest entry when exceeding `cap`.
pub(crate) fn insert_bounded_lru<V>(
    map: &mut HashMap<String, V>,
    key: String,
    val: V,
    cap: usize,
    seq_of: impl Fn(&V) -> u64,
) {
    map.insert(key, val);
    while map.len() > cap {
        let Some(oldest) = map
            .iter()
            .min_by_key(|(_, v)| seq_of(v))
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        map.remove(&oldest);
    }
}

/// Compute exact scroll-top (pixels above viewport) to center a row `[item_top, item_top + item_h]`
/// inside a viewport of height `vp_h` and scrollable maximum `max_y`.
pub(crate) fn compute_centered_scroll_y(item_top: f32, item_h: f32, vp_h: f32, max_y: f32) -> f32 {
    if vp_h <= 0.0 || max_y <= 0.0 {
        return 0.0;
    }
    let want = if item_h >= vp_h {
        (item_top - 16.0).max(0.0)
    } else {
        item_top - (vp_h - item_h) * 0.5
    };
    want.clamp(0.0, max_y)
}

/// Viewport guardrail: true iff the target row is visibly framed inside the viewport and close to
/// its centered target scroll offset (never too high, too low, or clipped at an edge).
pub(crate) fn is_row_settled_in_viewport(
    item_top: f32,
    item_h: f32,
    scroll_y: f32,
    vp_h: f32,
    max_y: f32,
) -> bool {
    if vp_h <= 0.0 {
        return false;
    }
    let want = compute_centered_scroll_y(item_top, item_h, vp_h, max_y);
    if (scroll_y - want).abs() <= 20.0 {
        return true;
    }
    let item_bottom = item_top + item_h;
    let vp_bottom = scroll_y + vp_h;
    let visible = if item_h >= vp_h {
        item_top <= scroll_y + 32.0 && item_bottom >= vp_bottom - 32.0
    } else {
        item_top >= scroll_y + 8.0 && item_bottom <= vp_bottom - 8.0
    };
    visible && (scroll_y - want).abs() <= vp_h * 0.2
}

impl RooftopApp {
    pub(in crate::ui) fn has_active_jump_for(&self, key: &str) -> bool {
        self.jump_to.as_ref().is_some_and(|(k, _)| k == key)
            || self
                .chat_jump_settle
                .as_ref()
                .is_some_and(|s| s.key == key && Instant::now() <= s.until)
    }

    pub fn chat_conv_key(&self, is_dm: bool, target_id: &str) -> String {
        if is_dm {
            format!("dm:{target_id}")
        } else {
            format!(
                "room:{}:{target_id}",
                normalize_server_scroll_key(&self.active_server_url)
            )
        }
    }

    pub fn room_chat_conv_key(&self, room_id: &str) -> String {
        let text_ch = self
            .text_channel_for_room(room_id)
            .unwrap_or_else(|| room_id.to_string());
        self.chat_conv_key(false, &text_ch)
    }

    pub(in crate::ui) fn has_saved_scroll_up_for(&self, conv: &str) -> bool {
        if self
            .chat_scroll_restore
            .as_ref()
            .is_some_and(|r| r.conv == conv)
        {
            return true;
        }
        self.chat_scroll_memory
            .get(conv)
            .is_some_and(|s| !s.pinned_bottom)
    }

    pub(in crate::ui) fn is_viewing_room_text(&self, text_channel: &str) -> bool {
        match &self.active_view {
            ActiveView::Room { channel_id, .. } => {
                channel_id == text_channel
                    || self.text_channel_for_room(channel_id).as_deref() == Some(text_channel)
            }
            _ => false,
        }
    }

    pub(in crate::ui) fn is_viewing_dm(&self, with: &str) -> bool {
        matches!(&self.active_view, ActiveView::Dm { with: cur } if cur == with)
    }

    fn record_chat_scroll_entry(&mut self, conv: String, entry: SavedChatScroll) {
        insert_bounded_lru(
            &mut self.chat_scroll_memory,
            conv,
            entry,
            CHAT_SCROLL_MEMORY_CAP,
            |v| v.seq,
        );
    }

    /// Snapshots the currently bound conversation's scroll position into bounded LRU memory.
    /// Never overwrites a pending restore that has not finished laying out yet.
    pub fn save_current_chat_scroll(&mut self) {
        if self.chat_list_conv.is_empty() {
            return;
        }
        let conv = self.chat_list_conv.clone();
        if self
            .chat_scroll_restore
            .as_ref()
            .is_some_and(|r| r.conv == conv)
        {
            return;
        }
        self.chat_scroll_seq = self.chat_scroll_seq.wrapping_add(1);
        let seq = self.chat_scroll_seq;
        let max_y = f32::from(self.chat_list.max_offset_for_scrollbar().y);
        let top = self.chat_list.logical_scroll_top();
        let rows = self.chat_list_rows.as_slice();
        let at_bottom = self.chat_pinned_bottom
            || max_y <= 4.0
            || self.chat_px_below() <= 24.0
            || top.item_ix >= rows.len();
        if at_bottom {
            self.record_chat_scroll_entry(
                conv,
                SavedChatScroll {
                    pinned_bottom: true,
                    anchor_key: None,
                    fallback_msg_id: None,
                    offset_in_item: 0.0,
                    px_above: 0.0,
                    seq,
                },
            );
            return;
        }
        let anchor_key = rows.get(top.item_ix).map(|(k, _)| k.clone());
        let fallback_msg_id = rows[top.item_ix..]
            .iter()
            .find_map(|(k, _)| match k {
                room::ChatRowKey::Line(id) => Some(*id),
                _ => None,
            })
            .or_else(|| {
                rows[..top.item_ix].iter().rev().find_map(|(k, _)| match k {
                    room::ChatRowKey::Line(id) => Some(*id),
                    _ => None,
                })
            });
        let px_above = self.chat_px_above().max(0.0);
        let offset_in_item = f32::from(top.offset_in_item).max(0.0);
        self.record_chat_scroll_entry(
            conv,
            SavedChatScroll {
                pinned_bottom: false,
                anchor_key,
                fallback_msg_id,
                offset_in_item,
                px_above,
                seq,
            },
        );
    }

    /// Parks the active measured `ListState` into the bounded LRU cache so returning to this
    /// conversation later reuses all row measurements in <1ms.
    fn park_current_chat_list(&mut self) {
        if self.chat_list_conv.is_empty() || self.chat_list_rows.is_empty() {
            return;
        }
        let conv = std::mem::take(&mut self.chat_list_conv);
        let rows = std::mem::replace(&mut self.chat_list_rows, std::rc::Rc::new(Vec::new()));
        let style = self.chat_list_style;
        let list = std::mem::replace(&mut self.chat_list, Self::new_chat_list_state(0));
        self.chat_list_lru_seq = self.chat_list_lru_seq.wrapping_add(1);
        let seq = self.chat_list_lru_seq;
        insert_bounded_lru(
            &mut self.chat_list_lru,
            conv,
            CachedChatList { list, rows, style, seq },
            CHAT_LIST_LRU_CAP,
            |c| c.seq,
        );
    }

    /// Saves the outgoing conversation's scroll position, parks its measured `ListState` in the
    /// bounded LRU cache, and detaches `chat_list_conv` so navigation mutations never clobber it.
    pub fn detach_chat_scroll_for_navigation(&mut self) {
        self.save_current_chat_scroll();
        self.park_current_chat_list();
        self.chat_list_conv.clear();
        self.chat_list_rows = std::rc::Rc::new(Vec::new());
    }

    /// Restores a previously scrolled-up position for `target_conv` if one exists, otherwise pins
    /// to bottom. Returns `true` when restoring a scrolled-up position (callers must not yank
    /// scroll to bottom or to the unread divider).
    pub fn restore_or_pin_chat_scroll(&mut self, target_conv: &str) -> bool {
        if self.chat_list_conv != target_conv {
            self.detach_chat_scroll_for_navigation();
        } else {
            self.save_current_chat_scroll();
        }
        if let Some(saved) = self.chat_scroll_memory.get(target_conv).cloned()
            && !saved.pinned_bottom
        {
            self.chat_jump_settle = None;
            self.chat_pinned_bottom = false;
            self.new_jump_pending = false;
            self.chat_glide.cancel();
            self.chat_scroll_restore = Some(PendingChatScrollRestore {
                conv: target_conv.to_string(),
                anchor_key: saved.anchor_key,
                fallback_msg_id: saved.fallback_msg_id,
                offset_in_item: saved.offset_in_item,
                px_above: saved.px_above,
                frames_left: 6,
            });
            return true;
        }
        self.chat_scroll_restore = None;
        self.pin_chat_to_bottom();
        false
    }

    pub fn restore_or_pin_room_chat_scroll(&mut self, room_id: &str) -> bool {
        let conv = self.room_chat_conv_key(room_id);
        self.restore_or_pin_chat_scroll(&conv)
    }

    pub fn save_rooms_scroll(&mut self) {
        let key = normalize_server_scroll_key(&self.active_server_url);
        if key.is_empty() {
            return;
        }
        // Never overwrite a saved offset if the outgoing server never synced its channels yet.
        if self
            .pending_rooms_scroll_restore
            .as_ref()
            .is_some_and(|(k, _)| k == &key)
        {
            return;
        }
        let y = (-f32::from(self.rooms_scroll.offset().y)).max(0.0);
        self.rooms_scroll_seq = self.rooms_scroll_seq.wrapping_add(1);
        insert_bounded_lru(
            &mut self.rooms_scroll_memory,
            key,
            (y, self.rooms_scroll_seq),
            ROOMS_SCROLL_MEMORY_CAP,
            |v| v.1,
        );
    }

    pub fn restore_rooms_scroll(&mut self) {
        let key = normalize_server_scroll_key(&self.active_server_url);
        let y = self
            .rooms_scroll_memory
            .get(&key)
            .map(|(off, _)| *off)
            .unwrap_or(0.0);
        let handle = self.rooms_scroll.clone();
        if self.rooms_synced && !self.channels.is_empty() {
            self.pending_rooms_scroll_restore = None;
            self.set_scroll_handle_programmatic("rooms", &handle, y);
        } else {
            // Defer non-zero restore until `Welcome` populates channels so loading frames
            // (`max_offset == 0`) never clamp the offset back to 0.
            self.pending_rooms_scroll_restore = (y > 0.5 && !key.is_empty()).then_some((key, y));
            self.set_scroll_handle_programmatic("rooms", &handle, 0.0);
        }
    }

    pub fn save_members_scroll(&mut self) {
        let key = normalize_server_scroll_key(&self.active_server_url);
        if key.is_empty() {
            return;
        }
        if self
            .pending_members_scroll_restore
            .as_ref()
            .is_some_and(|(k, _)| k == &key)
        {
            return;
        }
        let base_handle = self.members_scroll.0.borrow().base_handle.clone();
        let y = (-f32::from(base_handle.offset().y)).max(0.0);
        self.members_scroll_seq = self.members_scroll_seq.wrapping_add(1);
        insert_bounded_lru(
            &mut self.members_scroll_memory,
            key,
            (y, self.members_scroll_seq),
            ROOMS_SCROLL_MEMORY_CAP,
            |v| v.1,
        );
    }

    pub fn restore_members_scroll(&mut self) {
        let key = normalize_server_scroll_key(&self.active_server_url);
        let y = self
            .members_scroll_memory
            .get(&key)
            .map(|(off, _)| *off)
            .unwrap_or(0.0);
        let base_handle = self.members_scroll.0.borrow().base_handle.clone();
        if self.rooms_synced && !self.members.is_empty() {
            self.pending_members_scroll_restore = None;
            self.set_scroll_handle_programmatic("members", &base_handle, y);
        } else {
            self.pending_members_scroll_restore = (y > 0.5 && !key.is_empty()).then_some((key, y));
            self.set_scroll_handle_programmatic("members", &base_handle, 0.0);
        }
    }

    /// Applies deferred per-server sidebar restores once channels and members are hydrated.
    pub(in crate::ui) fn flush_pending_server_scrolls(&mut self) {
        let key = normalize_server_scroll_key(&self.active_server_url);
        if let Some((pending_key, y)) = self.pending_rooms_scroll_restore.clone() {
            if pending_key == key && !self.channels.is_empty() {
                self.pending_rooms_scroll_restore = None;
                let handle = self.rooms_scroll.clone();
                self.set_scroll_handle_programmatic("rooms", &handle, y);
            } else if pending_key != key {
                self.pending_rooms_scroll_restore = None;
            }
        }
        if let Some((pending_key, y)) = self.pending_members_scroll_restore.clone() {
            if pending_key == key && !self.members.is_empty() {
                self.pending_members_scroll_restore = None;
                let base_handle = self.members_scroll.0.borrow().base_handle.clone();
                self.set_scroll_handle_programmatic("members", &base_handle, y);
            } else if pending_key != key {
                self.pending_members_scroll_restore = None;
            }
        }
    }

    /// Isolates `dm_info_scroll` per DM target so switching conversations never leaks panel scroll.
    pub(in crate::ui) fn switch_dm_info_scroll(&mut self, target_dm: &str) {
        if self.dm_info_scroll_conv == target_dm {
            return;
        }
        if !self.dm_info_scroll_conv.is_empty() {
            let prev_key = self.dm_info_scroll_conv.clone();
            let y = (-f32::from(self.dm_info_scroll.offset().y)).max(0.0);
            self.dm_info_scroll_seq = self.dm_info_scroll_seq.wrapping_add(1);
            insert_bounded_lru(
                &mut self.dm_info_scroll_memory,
                prev_key,
                (y, self.dm_info_scroll_seq),
                ROOMS_SCROLL_MEMORY_CAP,
                |v| v.1,
            );
        }
        self.dm_info_scroll_conv = target_dm.to_string();
        let next_y = self
            .dm_info_scroll_memory
            .get(target_dm)
            .map(|(off, _)| *off)
            .unwrap_or(0.0);
        let handle = self.dm_info_scroll.clone();
        self.set_scroll_handle_programmatic("dm-info", &handle, next_y);
    }

    pub fn pin_chat_to_bottom(&mut self) {
        self.chat_jump_settle = None;
        self.chat_scroll_restore = None;
        self.chat_pinned_bottom = true;
        self.chat_glide.cancel();
        self.chat_list.scroll_to_end();
        if !self.chat_list_conv.is_empty() {
            self.chat_scroll_seq = self.chat_scroll_seq.wrapping_add(1);
            let conv = self.chat_list_conv.clone();
            let seq = self.chat_scroll_seq;
            self.record_chat_scroll_entry(
                conv,
                SavedChatScroll {
                    pinned_bottom: true,
                    anchor_key: None,
                    fallback_msg_id: None,
                    offset_in_item: 0.0,
                    px_above: 0.0,
                    seq,
                },
            );
        }
    }

    /// Drops all cached `ListState` measurements (used on sign-out / account switch).
    pub(in crate::ui) fn clear_chat_list_lru(&mut self) {
        self.chat_list_lru.clear();
        self.chat_list_lru_seq = 0;
    }

    fn new_chat_list_state(row_count: usize) -> gpui::ListState {
        if row_count <= CHAT_MEASURE_ALL_CAP {
            gpui::ListState::new(row_count, gpui::ListAlignment::Bottom, px(CHAT_OVERDRAW))
                .measure_all()
        } else {
            gpui::ListState::new(row_count, gpui::ListAlignment::Bottom, px(CHAT_OVERDRAW))
                .with_uniform_item_height(px(CHAT_ESTIMATED_ROW_H))
        }
    }

    /// Gives the thread's list this frame's rows, by key and height sum: new rows are spliced in where
    /// they differ, rows whose sum changed are measured again. Says whether rows came, went or lost
    /// their measure: then the list's pixel edges are only right after its next layout.
    pub(crate) fn sync_chat_list(
        &mut self,
        conv: String,
        rows: std::rc::Rc<Vec<(room::ChatRowKey, u64)>>,
        font_scale: f32,
        english: bool,
    ) -> bool {
        let style = (font_scale.to_bits(), english);
        if conv != self.chat_list_conv {
            self.save_current_chat_scroll();
            self.park_current_chat_list();
            self.chat_list_conv = conv.clone();
            if let Some(hit) = self.chat_list_lru.remove(&conv).filter(|c| c.style == style) {
                self.chat_list = hit.list;
                self.chat_list_rows = hit.rows;
                self.chat_list_style = hit.style;
                self.chat_list_remeasure = false;
                // Reconcile only rows that changed while we were away, reusing all cached measurements.
                let old: &[(room::ChatRowKey, u64)] = self.chat_list_rows.as_slice();
                let new_rows: &[(room::ChatRowKey, u64)] = rows.as_slice();
                let max_same = old.len().min(new_rows.len());
                let head = old.iter().zip(new_rows).take_while(|(a, b)| a.0 == b.0).count();
                let tail = old
                    .iter()
                    .rev()
                    .zip(new_rows.iter().rev())
                    .take(max_same - head)
                    .take_while(|(a, b)| a.0 == b.0)
                    .count();
                let reshaped = head + tail != old.len() || head + tail != new_rows.len();
                if reshaped {
                    self.chat_list.splice(head..old.len() - tail, new_rows.len() - head - tail);
                }
                let changed: Vec<usize> = (0..head)
                    .chain(new_rows.len() - tail..new_rows.len())
                    .filter(|&ix| {
                        let was = if ix < head { ix } else { ix + old.len() - new_rows.len() };
                        old[was].1 != new_rows[ix].1
                    })
                    .collect();
                if changed.len() > 32 {
                    self.chat_list.remeasure();
                } else {
                    for ix in changed {
                        self.chat_list.remeasure_items(ix..ix + 1);
                    }
                }
                self.chat_list_rows = rows;
                if self.jump_to.is_none()
                    && self.chat_jump_settle.is_none()
                    && !self
                        .chat_scroll_restore
                        .as_ref()
                        .is_some_and(|r| r.conv == conv)
                    && let Some(saved) = self.chat_scroll_memory.get(&conv).cloned()
                    && !saved.pinned_bottom
                {
                    self.chat_pinned_bottom = false;
                    self.new_jump_pending = false;
                    self.chat_glide.cancel();
                    self.chat_scroll_restore = Some(PendingChatScrollRestore {
                        conv,
                        anchor_key: saved.anchor_key,
                        fallback_msg_id: saved.fallback_msg_id,
                        offset_in_item: saved.offset_in_item,
                        px_above: saved.px_above,
                        frames_left: 6,
                    });
                }
                return reshaped;
            }
            self.chat_list = Self::new_chat_list_state(rows.len());
            self.chat_list_rows = rows;
            self.chat_list_style = style;
            self.chat_list_remeasure = false;
            if self.jump_to.is_none()
                && self.chat_jump_settle.is_none()
                && !self
                    .chat_scroll_restore
                    .as_ref()
                    .is_some_and(|r| r.conv == conv)
                && let Some(saved) = self.chat_scroll_memory.get(&conv).cloned()
                && !saved.pinned_bottom
            {
                self.chat_pinned_bottom = false;
                self.new_jump_pending = false;
                self.chat_glide.cancel();
                self.chat_scroll_restore = Some(PendingChatScrollRestore {
                    conv,
                    anchor_key: saved.anchor_key,
                    fallback_msg_id: saved.fallback_msg_id,
                    offset_in_item: saved.offset_in_item,
                    px_above: saved.px_above,
                    frames_left: 6,
                });
            }
            return true;
        }
        if style == self.chat_list_style
            && !self.chat_list_remeasure
            && std::rc::Rc::ptr_eq(&self.chat_list_rows, &rows)
        {
            return false;
        }
        let mut remeasured = false;
        if style != self.chat_list_style || std::mem::take(&mut self.chat_list_remeasure) {
            self.chat_list_style = style;
            self.chat_list.remeasure();
            remeasured = true;
        }
        let old: &[(room::ChatRowKey, u64)] = self.chat_list_rows.as_slice();
        let new_rows: &[(room::ChatRowKey, u64)] = rows.as_slice();
        let max_same = old.len().min(new_rows.len());
        let head = old.iter().zip(new_rows).take_while(|(a, b)| a.0 == b.0).count();
        let tail = old
            .iter()
            .rev()
            .zip(new_rows.iter().rev())
            .take(max_same - head)
            .take_while(|(a, b)| a.0 == b.0)
            .count();
        let reshaped = head + tail != old.len() || head + tail != new_rows.len();
        if reshaped {
            self.chat_list.splice(head..old.len() - tail, new_rows.len() - head - tail);
        }
        let changed: Vec<usize> = (0..head)
            .chain(new_rows.len() - tail..new_rows.len())
            .filter(|&ix| {
                let was = if ix < head { ix } else { ix + old.len() - new_rows.len() };
                old[was].1 != new_rows[ix].1
            })
            .collect();
        remeasured |= !changed.is_empty();
        if changed.len() > 32 {
            self.chat_list.remeasure();
        } else {
            for ix in changed {
                self.chat_list.remeasure_items(ix..ix + 1);
            }
        }
        self.chat_list_rows = rows;
        reshaped || remeasured
    }

    /// Row `ix` of the thread in the list's measured pixels: its top and its height, when the list
    /// has measured it. The list keeps no position while it sits at its end, so the row is put at
    /// the top for an instant to read where it starts, then the view goes back where it was.
    pub(in crate::ui) fn chat_row_px(&self, ix: usize) -> Option<(f32, f32)> {
        if self.chat_list.viewport_bounds().size.height <= px(0.) || ix >= self.chat_list.item_count() {
            return None;
        }
        let was_top = self.chat_list.logical_scroll_top();
        let was_tail = was_top.item_ix >= self.chat_list.item_count();
        let was = self.chat_list.scroll_px_offset_for_scrollbar();
        self.chat_list.scroll_to(gpui::ListOffset { item_ix: ix, offset_in_item: px(0.) });
        let top = -f32::from(self.chat_list.scroll_px_offset_for_scrollbar().y);
        let height = self.chat_list.bounds_for_item(ix).map(|b| f32::from(b.size.height));
        if was_tail {
            self.chat_list.scroll_to_end();
        } else {
            self.chat_list.set_offset_from_scrollbar(was);
        }
        height.map(|h| (top, h))
    }

    /// The thread shows no list (nothing written yet): save any live scroll first, then detach.
    pub(crate) fn forget_chat_list(&mut self) {
        if !self.chat_list_rows.is_empty() {
            self.save_current_chat_scroll();
        }
        self.chat_list_conv.clear();
        self.chat_list_rows = std::rc::Rc::new(Vec::new());
    }

    /// Pixels of measured lines above the thread's view. The list measures `CHAT_OVERDRAW` beyond each
    /// edge, so below that this is exact once the list has been laid out.
    pub(crate) fn chat_px_above(&self) -> f32 {
        -f32::from(self.chat_list.scroll_px_offset_for_scrollbar().y)
    }

    /// Pixels of measured lines below the thread's view (see `chat_px_above`).
    pub(crate) fn chat_px_below(&self) -> f32 {
        (f32::from(self.chat_list.max_offset_for_scrollbar().y) - self.chat_px_above()).max(0.0)
    }

    pub fn is_chat_at_bottom(&self) -> bool {
        if self.chat_pinned_bottom {
            return true;
        }
        f32::from(self.chat_list.max_offset_for_scrollbar().y) <= 4.0 || self.chat_px_below() <= 40.0
    }

    pub fn chat_distance_from_bottom(&self) -> f32 {
        if self.chat_pinned_bottom {
            return 0.0;
        }
        self.chat_px_below()
    }

    /// Page Up / Page Down turn a page of the thread last touched: 85 % of what is
    /// in view, so the last lines of the old page stay in sight to keep one's place. Works while writing,
    /// where the keys move nothing else.
    pub(in crate::ui) fn page_chat(&mut self, ev: &KeyDownEvent, cx: &mut Context<Self>) -> bool {
        let m = &ev.keystroke.modifiers;
        if m.control || m.alt || m.shift || m.platform {
            return false;
        }
        let up = match ev.keystroke.key.as_str() {
            "pageup" => true,
            "pagedown" => false,
            _ => return false,
        };
        if self.active_modal.is_none()
            && let At::Dock(id) = self.touched.clone()
        {
            cx.notify();
            return self.dm_dock_page(&id, up);
        }
        if self.active_modal.is_some()
            || !matches!(self.active_view, ActiveView::Room { .. } | ActiveView::Dm { .. })
        {
            return false;
        }
        let view = f32::from(self.chat_list.viewport_bounds().size.height);
        if view <= 0.0 || f32::from(self.chat_list.max_offset_for_scrollbar().y) <= 1.0 {
            return false;
        }
        self.chat_jump_settle = None;
        self.chat_scroll_restore = None;
        let page = view * 0.85;
        let was_pinned = self.chat_pinned_bottom;
        if up {
            self.chat_pinned_bottom = false;
            self.chat_glide.glide_by(-page.min(self.chat_px_above()));
        } else {
            let below = self.chat_px_below();
            self.chat_glide.glide_by(page.min(below));
            if below - page <= 24.0 {
                self.chat_pinned_bottom = true;
            }
        }
        self.on_chat_pinned_changed(was_pinned);
        cx.notify();
        true
    }

    pub(in crate::ui) fn on_chat_pinned_changed(&mut self, was_pinned: bool) {
        if !was_pinned && self.chat_pinned_bottom && self.last_window_focused {
            self.clear_active_unread();
        }
    }

    /// The thread's scrollbar thumb taken at `y` (window pixels), or the track clicked there: a click above
    /// or below the thumb turns a page toward it, as a system scrollbar does; on the thumb, it starts a drag.
    pub(crate) fn chat_scrollbar_down(&mut self, y: f32, track_top: f32, track_h: f32, cx: &mut Context<Self>) {
        let Some((top, thumb_h, _)) = chat_thumb(&self.chat_list, track_h) else {
            return;
        };
        self.chat_jump_settle = None;
        self.chat_scroll_restore = None;
        self.chat_glide.cancel();
        let thumb_top = track_top + top;
        let was_pinned = self.chat_pinned_bottom;
        if y < thumb_top || y > thumb_top + thumb_h {
            let page = track_h * 0.85;
            let above = self.chat_px_above();
            let max = f32::from(self.chat_list.max_offset_for_scrollbar().y);
            let next = if y < thumb_top { (above - page).max(0.0) } else { (above + page).min(max) };
            self.chat_list.set_offset_from_scrollbar(point(px(0.), px(-next)));
            self.chat_pinned_bottom = max - next <= 24.0;
        } else {
            self.chat_scrollbar_drag = Some(y - thumb_top);
            self.chat_list.scrollbar_drag_started();
            self.chat_pinned_bottom = false;
        }
        self.on_chat_pinned_changed(was_pinned);
        cx.notify();
    }

    /// The held thumb follows the pointer: its top under the pointer where it was taken, the thread with it.
    pub(crate) fn chat_scrollbar_move(&mut self, y: f32, track_top: f32, track_h: f32, cx: &mut Context<Self>) {
        let (Some(grab), Some((_, thumb_h, max))) = (self.chat_scrollbar_drag, chat_thumb(&self.chat_list, track_h)) else {
            return;
        };
        let was_pinned = self.chat_pinned_bottom;
        let travel = (track_h - thumb_h).max(1.0);
        let at = ((y - grab - track_top) / travel).clamp(0.0, 1.0) * max;
        self.chat_list.set_offset_from_scrollbar(point(px(0.), px(-at)));
        self.chat_pinned_bottom = max - at <= 24.0;
        self.on_chat_pinned_changed(was_pinned);
        cx.notify();
    }

    pub(crate) fn chat_scrollbar_up(&mut self, cx: &mut Context<Self>) {
        if self.chat_scrollbar_drag.take().is_some() {
            self.chat_list.scrollbar_drag_ended();
            cx.notify();
        }
    }

    pub fn handle_chat_wheel(
        &mut self,
        ev: &ScrollWheelEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // When hovering an overflowing inline message edit box, let the wheel scroll its own ScrollHandle
        // instead of scrolling the surrounding message list away.
        if self.writing.editing.is_some()
            && self.writing.edit_rect.get().is_some_and(|b| b.contains(&ev.position))
            && self.writing.edit_view.read(cx).scroll_handle.max_offset().y > px(0.5)
        {
            return;
        }
        let delta_y = ev.delta.pixel_delta(window.line_height()).y;
        if delta_y == px(0.0) {
            return;
        }
        self.chat_jump_settle = None;
        self.chat_scroll_restore = None;
        let was_pinned = self.chat_pinned_bottom;
        if !ev.delta.precise() {
            // The list does not see this wheel: the glide moves it (`room::chat_wheel_catcher`).
            cx.stop_propagation();
            if delta_y > px(0.0) {
                self.chat_pinned_bottom = false;
            }
            let left = self.chat_glide.add_wheel_delta(delta_y);
            if delta_y < px(0.0) && self.chat_px_below() - left <= 24.0 {
                self.chat_pinned_bottom = true;
            }
            self.on_chat_pinned_changed(was_pinned);
            cx.notify();
        } else {
            self.chat_glide.cancel();
            if delta_y > px(0.0) {
                self.chat_pinned_bottom = false;
            } else if delta_y < px(0.0) && self.chat_px_below() + f32::from(delta_y) <= 28.0 {
                self.chat_pinned_bottom = true;
            }
            self.on_chat_pinned_changed(was_pinned);
        }
    }
}
