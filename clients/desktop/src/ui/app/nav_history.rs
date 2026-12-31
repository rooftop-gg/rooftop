//! Back / Forward view history for mouse side buttons (Mouse4/Mouse5) and keyboard shortcuts
//! (`Alt+Left` / `Alt+Right`, `Cmd+[` / `Cmd+]`). Tracks visited channels, servers, DMs, Home,
//! Games, and Loot without ever disrupting an active voice call.

use crate::ui::*;

pub(crate) const NAV_HISTORY_CAP: usize = 64;

/// A restorable top-level navigation destination.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NavEntry {
    Room {
        server_url: String,
        channel_id: String,
    },
    Dm {
        with: String,
    },
    Home,
    Discover,
    Loot,
}

impl RooftopApp {
    /// Returns the current navigation destination, ignoring transient overlays (`Door`, `Place`,
    /// `Settings`, `Admin`).
    pub(in crate::ui) fn current_nav_entry(&self) -> Option<NavEntry> {
        match &self.active_view {
            ActiveView::Room { channel_id, .. } if !channel_id.is_empty() => Some(NavEntry::Room {
                server_url: self.active_server_url.clone(),
                channel_id: channel_id.clone(),
            }),
            ActiveView::Dm { with } if !with.is_empty() => Some(NavEntry::Dm { with: with.clone() }),
            ActiveView::Home => Some(NavEntry::Home),
            ActiveView::Discover => Some(NavEntry::Discover),
            ActiveView::Loot => Some(NavEntry::Loot),
            _ => None,
        }
    }

    /// True when the given mouse side button (`"mouse4"` or `"mouse5"`) is bound to Push-to-Talk
    /// or Push-to-Mute, so pressing it outside voice never accidentally navigates history.
    pub(in crate::ui) fn is_mouse_nav_button_bound(&self, button: &str) -> bool {
        (self.store.input_mode == InputMode::Ptt
            && self.ptt_key_name().eq_ignore_ascii_case(button))
            || (self.store.input_mode == InputMode::Voice
                && self
                    .ptm_key_name()
                    .is_some_and(|k| k.eq_ignore_ascii_case(button)))
    }

    /// Synchronizes the navigation history stack with the current `active_view`.
    /// Called each frame and before stepping back/forward so every channel, server, and DM click
    /// is recorded automatically.
    pub(in crate::ui) fn sync_nav_history(&mut self) {
        if self.active_view == ActiveView::Door {
            self.nav_history.clear();
            self.nav_cursor = 0;
            self.nav_replaying = false;
            return;
        }
        let Some(cur) = self.current_nav_entry() else {
            return;
        };
        if self.nav_replaying {
            self.nav_replaying = false;
            if self.nav_history.get(self.nav_cursor) == Some(&cur) {
                return;
            }
        }
        if self.nav_history.is_empty() {
            self.nav_history.push(cur);
            self.nav_cursor = 0;
            return;
        }
        if self.nav_history.get(self.nav_cursor) == Some(&cur) {
            return;
        }
        self.nav_history.truncate(self.nav_cursor + 1);
        self.nav_history.push(cur);
        if self.nav_history.len() > NAV_HISTORY_CAP {
            let drop_n = self.nav_history.len() - NAV_HISTORY_CAP;
            self.nav_history.drain(..drop_n);
        }
        self.nav_cursor = self.nav_history.len() - 1;
    }

    /// Steps backward (`delta < 0`) or forward (`delta > 0`) through visited views.
    /// Returns `true` when navigation occurred.
    pub(in crate::ui) fn navigate_history(&mut self, delta: isize) -> bool {
        if delta == 0
            || self.active_view == ActiveView::Door
            || self.active_modal.is_some()
        {
            return false;
        }
        // Pressing Back from Settings closes them straight back to the previous view.
        if delta < 0 {
            if self.active_view == ActiveView::Settings {
                self.leave_settings_if_needed();
                self.close_menu();
                return true;
            }
        }

        self.sync_nav_history();
        if self.nav_history.is_empty() {
            return false;
        }
        let cur = self.current_nav_entry();
        let step: isize = if delta < 0 { -1 } else { 1 };
        // When on a transient view absent from history (e.g. `ActiveView::Place`), stepping Back
        // starts at `nav_cursor` so the most recently visited room/DM is restored instead of skipped.
        let mut idx = if cur.is_none() && delta < 0 {
            self.nav_cursor.min(self.nav_history.len() - 1) as isize
        } else {
            self.nav_cursor as isize + step
        };
        while idx >= 0 && (idx as usize) < self.nav_history.len() {
            let entry = &self.nav_history[idx as usize];
            if Some(entry) != cur.as_ref() && self.is_nav_entry_reachable(entry) {
                let target = entry.clone();
                self.nav_cursor = idx as usize;
                self.nav_replaying = true;
                self.close_menu();
                self.apply_nav_entry(target);
                return true;
            }
            idx += step;
        }
        false
    }

    fn is_nav_entry_reachable(&self, entry: &NavEntry) -> bool {
        match entry {
            NavEntry::Room {
                server_url,
                channel_id,
            } => {
                let same_server = server_url.is_empty()
                    || crate::store::same_server_url(server_url, &self.active_server_url);
                if same_server {
                    self.channels
                        .iter()
                        .any(|c| c.id == *channel_id && !c.kind.eq_ignore_ascii_case("category"))
                } else {
                    !server_url.is_empty()
                        && (self
                            .space_url("hub")
                            .is_some_and(|u| crate::store::same_server_url(&u, server_url))
                            || self.spaces.iter().any(|sp| {
                                self.space_url(&sp.slug)
                                    .is_some_and(|u| crate::store::same_server_url(&u, server_url))
                            })
                            || self
                                .voice_space
                                .as_ref()
                                .is_some_and(|vs| crate::store::same_server_url(&vs.url, server_url)))
                }
            }
            NavEntry::Dm { with } => {
                self.friends.iter().any(|f| f.id == *with)
                    || self.dm_groups.iter().any(|g| g.id == *with)
                    || self.dm_notes.contains_key(with)
            }
            NavEntry::Home | NavEntry::Discover | NavEntry::Loot => true,
        }
    }

    fn apply_nav_entry(&mut self, entry: NavEntry) {
        match entry {
            NavEntry::Room {
                server_url,
                channel_id,
            } => {
                let same_server = server_url.is_empty()
                    || crate::store::same_server_url(&server_url, &self.active_server_url);
                if same_server {
                    self.peek_room(&channel_id);
                } else {
                    // Switch server FIRST so `save_current_space_snapshot()` records the outgoing
                    // server's own `last_room` and `restore_space_snapshot()` does not clobber our
                    // target `channel_id`.
                    self.open_space(server_url);
                    self.last_room = Some(channel_id.clone());
                    if self.channels.iter().any(|c| c.id == channel_id) {
                        if self.rooms_synced {
                            self.peek_room(&channel_id);
                        } else {
                            self.pending_open_lobby = false;
                            self.pending_space_landing = false;
                            self.pending_cached_landing = true;
                            self.active_view = ActiveView::Room {
                                channel_id,
                                read_only: true,
                            };
                        }
                    }
                }
            }
            NavEntry::Dm { with } => self.open_dm(&with),
            NavEntry::Home => self.go_home(),
            NavEntry::Discover => {
                self.detach_chat_scroll_for_navigation();
                self.inline_video_embed_url = None;
                self.inline_video_embed_view = None;
                self.inline_video_embed_rect.set(None);
                self.leave_settings_if_needed();
                self.close_menu();
                self.close_msg_search();
                self.pending_cached_landing = false;
                let entering = self.active_view != ActiveView::Discover;
                self.active_view = ActiveView::Discover;
                if entering {
                    let handle = self.discover_scroll.clone();
                    self.set_scroll_handle_programmatic("discover-page", &handle, 0.0);
                }
                if self.directory.places.is_none() {
                    self.directory.places = self.directory.known.clone();
                }
            }
            NavEntry::Loot => self.open_loot(),
        }
    }
}
