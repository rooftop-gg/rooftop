//! Menus opened at a click, and text selected across several messages.
use crate::ui::*;

impl RooftopApp {
    pub fn open_menu_at(
        &mut self,
        tag: impl Into<String>,
        kind: menu::MenuKind,
        anchor: Point<Pixels>,
        prefer_above: bool,
    ) {
        self.open_menu_anchored(tag, kind, menu::MenuAnchor::Point(anchor), prefer_above);
    }

    pub fn open_menu_from(
        &mut self,
        tag: impl Into<String>,
        kind: menu::MenuKind,
        rect: Option<Bounds<Pixels>>,
        fallback: Point<Pixels>,
        prefer_above: bool,
    ) {
        let anchor = rect
            .map(menu::MenuAnchor::Rect)
            .unwrap_or(menu::MenuAnchor::Point(fallback));
        self.open_menu_anchored(tag, kind, anchor, prefer_above);
    }

    pub(in crate::ui) fn open_menu_anchored(
        &mut self,
        tag: impl Into<String>,
        kind: menu::MenuKind,
        anchor: menu::MenuAnchor,
        prefer_above: bool,
    ) {
        let tag_s = tag.into();
        if self.open_menu.as_ref().map(|m| m.tag.as_str()) == Some(tag_s.as_str()) {
            self.close_menu();
            return;
        }
        if self.pins_panel_open() {
            self.pins_open = None;
        }
        self.clear_hovered_msg();
        self.close_msg_search();
        self.inbox_open = false;
        self.switcher_open = false;
        self.menu_open_seq = self.menu_open_seq.wrapping_add(1);
        if !matches!(
            kind,
            menu::MenuKind::ChatInput(_) | menu::MenuKind::TranslateLang | menu::MenuKind::DraftTranslateLang(_)
        ) {
            self.pending_focus = Some(self.root_focus.clone());
        }
        self.open_menu = Some(menu::OpenMenu::new(tag_s, kind, anchor, prefer_above));
    }

    pub fn close_menu(&mut self) {
        let was_dock_cam = self
            .open_menu
            .as_ref()
            .is_some_and(|m| matches!(m.kind, menu::MenuKind::DockCam));
        if self.pins_panel_open() {
            self.pins_open = None;
        }
        self.open_menu = None;
        self.pending_role_assign = None;
        if was_dock_cam && self.active_view != ActiveView::Settings {
            self.stop_cam_preview();
        }
    }

    pub fn close_menu_sub(&mut self) {
        if let Some(m) = self.open_menu.as_mut() {
            m.sub = None;
            m.armed_confirm = None;
            m.sub_hover_seq = m.sub_hover_seq.wrapping_add(1);
            m.sub_card_hovered = false;
            m.sub_trigger_hovered = false;
            m.sub_close_scheduled = false;
            m.sub_close_fast = false;
            m.sub_pending_hover = None;
            m.sub_flyout_bounds.set(None);
        }
    }

    /// Open a desktop cascading side-flyout submenu beside its trigger row.
    /// Hovering opens immediately when no submenu is open, or after a brief grace when switching
    /// between sibling submenus so diagonal movement into the open flyout stays uninterrupted.
    pub fn open_menu_sub(
        &mut self,
        sub: menu::MenuSub,
        trigger_bounds: Option<Bounds<Pixels>>,
        immediate: bool,
        cx: &mut Context<Self>,
    ) {
        let should_open_now = match self.open_menu.as_mut() {
            None => return,
            Some(m) => {
                if m.sub.as_ref() == Some(&sub) {
                    m.sub_hover_seq = m.sub_hover_seq.wrapping_add(1);
                    m.sub_trigger_hovered = true;
                    m.sub_close_scheduled = false;
                    m.sub_close_fast = false;
                    m.sub_pending_hover = None;
                    if let Some(b) = trigger_bounds {
                        m.sub_anchor_bounds.set(Some(b));
                    }
                    return;
                }
                immediate || m.sub.is_none()
            }
        };

        if should_open_now {
            if matches!(sub, menu::MenuSub::ShareSound) {
                self.refresh_pipewire_audio_apps();
            }
            if let Some(m) = self.open_menu.as_mut() {
                m.sub_seq = m.sub_seq.wrapping_add(1);
                m.sub_hover_seq = m.sub_hover_seq.wrapping_add(1);
                m.sub = Some(sub);
                m.armed_confirm = None;
                m.sub_card_hovered = false;
                m.sub_trigger_hovered = true;
                m.sub_close_scheduled = false;
                m.sub_close_fast = false;
                m.sub_pending_hover = None;
                m.sub_anchor_bounds.set(trigger_bounds);
                m.sub_flyout_bounds.set(None);
                cx.notify();
            }
            return;
        }

        // Switching from one open flyout to another via hover: short grace timer so diagonal
        // movement across an adjacent submenu row toward the open flyout never hijacks it.
        let Some(m) = self.open_menu.as_mut() else {
            return;
        };
        m.sub_hover_seq = m.sub_hover_seq.wrapping_add(1);
        m.sub_close_scheduled = false;
        m.sub_close_fast = false;
        m.sub_pending_hover = Some(sub.clone());
        let open_seq = self.menu_open_seq;
        let seq = m.sub_hover_seq;
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(130))
                .await;
            let _ = this.update(cx, |app, cx| {
                let matches_seq = app.menu_open_seq == open_seq
                    && app.open_menu.as_ref().is_some_and(|m| {
                        m.sub_hover_seq == seq
                            && !m.sub_card_hovered
                            && m.sub_pending_hover.as_ref() == Some(&sub)
                    });
                if matches_seq {
                    app.open_menu_sub(sub, trigger_bounds, true, cx);
                }
            });
        })
        .detach();
    }

    pub fn set_menu_sub_trigger_hovered(&mut self, sub: &menu::MenuSub, hovered: bool) {
        if let Some(m) = self.open_menu.as_mut() {
            if !hovered && m.sub_pending_hover.as_ref() == Some(sub) {
                m.sub_pending_hover = None;
                m.sub_hover_seq = m.sub_hover_seq.wrapping_add(1);
            }
            if m.sub.as_ref() == Some(sub) {
                m.sub_trigger_hovered = hovered;
            }
        }
    }

    pub fn set_menu_sub_card_hovered(&mut self, hovered: bool) {
        if let Some(m) = self.open_menu.as_mut() {
            m.sub_card_hovered = hovered;
            if hovered {
                m.sub_hover_seq = m.sub_hover_seq.wrapping_add(1);
                m.sub_close_scheduled = false;
                m.sub_close_fast = false;
                m.sub_pending_hover = None;
            }
        }
    }

    pub fn on_menu_parent_mouse_move(&mut self, pos: Point<Pixels>, cx: &mut Context<Self>) {
        let open_seq = self.menu_open_seq;
        let Some(m) = self.open_menu.as_mut() else {
            return;
        };
        if m.sub.is_none() {
            return;
        }
        if m.sub_trigger_hovered {
            m.sub_last_trigger_pos = Some(pos);
            return;
        }
        if m.sub_card_hovered || m.sub_pending_hover.is_some() {
            return;
        }
        let in_triangle = m
            .sub_last_trigger_pos
            .zip(m.sub_flyout_bounds.get())
            .is_some_and(|(orig, fly)| menu::point_in_submenu_triangle(pos, orig, fly));
        let want_fast = !in_triangle;
        if m.sub_close_scheduled && (!want_fast || m.sub_close_fast) {
            return;
        }
        m.sub_hover_seq = m.sub_hover_seq.wrapping_add(1);
        m.sub_close_scheduled = true;
        m.sub_close_fast = want_fast;
        let seq = m.sub_hover_seq;
        let delay_ms = if want_fast { 150 } else { 320 };
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(delay_ms))
                .await;
            let _ = this.update(cx, |app, cx| {
                let should_close = app.menu_open_seq == open_seq
                    && app.open_menu.as_ref().is_some_and(|m| {
                        m.sub_hover_seq == seq
                            && !m.sub_card_hovered
                            && !m.sub_trigger_hovered
                            && m.sub_pending_hover.is_none()
                    });
                if should_close {
                    app.close_menu_sub();
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub fn arm_or_confirm_menu(&mut self, key: &str) -> bool {
        if let Some(m) = self.open_menu.as_mut() {
            if m.armed_confirm.as_deref() == Some(key) {
                m.armed_confirm = None;
                return true;
            }
            m.armed_confirm = Some(key.to_string());
        }
        false
    }

    pub fn msg_selection_order(&self, scope: MsgSelectionScope, msg_id: u64) -> Option<usize> {
        match scope {
            MsgSelectionScope::MainChat => self.chat_msg_indices.get(&msg_id).copied(),
            MsgSelectionScope::DmDock(hash) => self
                .dm_dock
                .open
                .iter()
                .find(|id| dm_dock_scope_id(id) == hash)
                .and_then(|id| self.dm_notes.get(id))
                .and_then(|notes| notes.iter().position(|n| n.id == msg_id)),
        }
    }

    pub fn selection_range_for_message(
        &self,
        scope: MsgSelectionScope,
        msg_id: u64,
        text_len: usize,
    ) -> Option<std::ops::Range<usize>> {
        let sel = self.msg_selection.as_ref().filter(|s| s.scope == scope)?;
        selection_range_for_message(sel, msg_id, text_len, |id| {
            self.msg_selection_order(scope, id)
        })
    }

    pub fn msg_selection_includes(&self, msg_id: u64) -> bool {
        let Some(sel) = self.msg_selection.as_ref() else {
            return false;
        };
        if sel.anchor_msg_id == msg_id || sel.focus_msg_id == msg_id {
            return true;
        }
        if sel.anchor_msg_id == sel.focus_msg_id {
            return false;
        }
        let Some(a) = self.msg_selection_order(sel.scope, sel.anchor_msg_id) else {
            return false;
        };
        let Some(b) = self.msg_selection_order(sel.scope, sel.focus_msg_id) else {
            return false;
        };
        let Some(m) = self.msg_selection_order(sel.scope, msg_id) else {
            return false;
        };
        let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
        m >= lo && m <= hi
    }

    pub(in crate::ui) fn selectable_display_text(
        &self,
        is_dm: bool,
        text_channel_id: &str,
        msg_id: u64,
        raw_text: &str,
    ) -> String {
        let display_source = if self.translate_available() {
            let tr_key = Self::translate_msg_key(is_dm, text_channel_id, msg_id);
            let tr_target = self.translate_target_lang();
            self.translated_msgs
                .get(&tr_key)
                .filter(|e| {
                    e.source_text == raw_text
                        && e.target == tr_target
                        && !e.same_language
                        && !e.show_original
                })
                .map(|e| e.text.as_str())
                .unwrap_or(raw_text)
        } else {
            raw_text
        };
        let (clean_text, _) = crate::os_shell::extract_invites(display_source, &self.http.front_url);
        if clean_text.is_empty() {
            return String::new();
        }
        let shown_text = match dm_panel::collapse_long_message(&clean_text) {
            Some((preview, _)) if !self.expanded_long_msgs.contains(&(is_dm, msg_id)) => preview,
            _ => clean_text,
        };
        if crate::format::has_format(&shown_text) {
            let blocks = crate::format::format(&shown_text);
            crate::format::shown(&blocks).0
        } else {
            shown_text
        }
    }

    pub(in crate::ui) fn ordered_selectable_msgs(&self, scope: MsgSelectionScope) -> Vec<(u64, String, String, u64)> {
        let direct_name = |n: &crate::protocol::DirectNote| {
            n.persona.as_ref().map(|p| p.name.trim()).filter(|name| !name.is_empty())
                .unwrap_or(&n.name).to_owned()
        };
        match scope {
            MsgSelectionScope::DmDock(hash) => self
                .dm_dock
                .open
                .iter()
                .find(|id| dm_dock_scope_id(id) == hash)
                .and_then(|id| {
                    self.dm_notes.get(id).map(|notes| {
                        notes
                            .iter()
                            .filter(|n| {
                                n.wizz != Some(true)
                                    && n.sound.is_none()
                                    && n.heard.is_none()
                                    && n.call != Some(true)
                                    && n.system != Some(true)
                                    && !n.text.is_empty()
                                    && room::is_gif_url(&n.text).is_none()
                                    && !room::is_jumbo_emoji(&n.text)
                            })
                            .map(|n| {
                                (
                                    n.id,
                                    self.selectable_display_text(true, id, n.id, &n.text),
                                    direct_name(n),
                                    n.at,
                                )
                            })
                            .filter(|(_, s, ..)| !s.is_empty())
                            .collect()
                    })
                })
                .unwrap_or_default(),
            MsgSelectionScope::MainChat => match &self.active_view {
                ActiveView::Dm { with } => self
                    .dm_notes
                    .get(with)
                    .map(|notes| {
                        notes
                            .iter()
                            .filter(|n| {
                                n.wizz != Some(true)
                                    && n.sound.is_none()
                                    && n.heard.is_none()
                                    && n.call != Some(true)
                                    && n.system != Some(true)
                                    && !n.text.is_empty()
                                    && room::is_gif_url(&n.text).is_none()
                                    && !room::is_jumbo_emoji(&n.text)
                            })
                            .map(|n| {
                                (
                                    n.id,
                                    self.selectable_display_text(true, with, n.id, &n.text),
                                    direct_name(n), n.at,
                                )
                            })
                            .filter(|(_, s, ..)| !s.is_empty())
                            .collect()
                    })
                    .unwrap_or_default(),
                ActiveView::Room { channel_id, .. } => {
                    let text_ch = self
                        .text_channel_for_room(channel_id)
                        .unwrap_or_else(|| channel_id.clone());
                    self.messages
                        .get(&text_ch)
                        .map(|msgs| {
                            msgs.iter()
                                .filter(|m| {
                                    m.sound.is_none()
                                        && m.heard.is_none()
                                        && m.wizz != Some(true)
                                        && m.event.is_none()
                                        && !m.text.is_empty()
                                        && room::is_gif_url(&m.text).is_none()
                                        && !room::is_jumbo_emoji(&m.text)
                                })
                                .map(|m| {
                                    (
                                        m.id,
                                        self.selectable_display_text(false, &text_ch, m.id, &m.text),
                                        msg_display_name(m).to_owned(), m.at,
                                    )
                                })
                                .filter(|(_, s, ..)| !s.is_empty())
                                .collect()
                        })
                        .unwrap_or_default()
                }
                _ => Vec::new(),
            },
        }
    }

    pub fn selected_msg_text(&self) -> Option<String> {
        let sel = self.msg_selection.as_ref()?;
        if sel.anchor_msg_id == sel.focus_msg_id {
            return extract_selected_text(sel, &[]);
        }
        let (ordered, headers): (Vec<_>, Vec<_>) = self.ordered_selectable_msgs(sel.scope)
            .into_iter().map(|(id, text, author, at)| ((id, text), (author, at))).unzip();
        extract_selected_lines(sel, &ordered, |i| {
            let (author, at) = &headers[i];
            match room::local_date_and_hhmm(*at) {
                Some((_, time)) if *at > 0 => format!("[{time}] {author}: "),
                _ => format!("{author}: "),
            }
        })
    }
}
