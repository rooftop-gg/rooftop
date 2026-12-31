//! Direct messages and groups: preferences, requests, opening one, members.
use crate::ui::*;

impl RooftopApp {
    /// The name an account goes by in private messages: ours, a friend, someone of a group, who asks to write to us.
    /// Never its id, which is only for the machines.
    pub(in crate::ui) fn home_person_name(&self, id: &str) -> String {
        if self.home_me.as_deref() == Some(id) {
            return self.display_name();
        }
        self.friends
            .iter()
            .find(|f| f.id == id)
            .map(friend_shown_name)
            .or_else(|| self.dm_groups.iter().flat_map(|g| &g.people).find(|p| p.id == id).map(|p| p.name.as_str()))
            .or_else(|| self.dm_requests.iter().find(|r| r.from == id).map(|r| r.name.as_str()))
            .filter(|name| !name.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Words::new(self.store.lang).t("Ami", "Friend").to_string())
    }

    /// The name of a private conversation: the group's, or the person's.
    pub(in crate::ui) fn dm_name(&self, with: &str) -> String {
        if !is_group_id(with) {
            return self.home_person_name(with);
        }
        self.dm_groups
            .iter()
            .find(|g| g.id == with)
            .map(|g| g.display_name(self.home_me.as_deref().unwrap_or("")))
            .unwrap_or_else(|| Words::new(self.store.lang).t("Groupe", "Group").to_string())
    }

    pub fn pin_dm_message(&mut self, with: &str, id: u64, on: bool) {
        let _ = self.home_cmd_tx.send(HomeCommand::PinDm {
            with: with.to_string(),
            id,
            on,
        });
    }

    /// The pin of a conversation's head: the panel of its pinned messages opens (asked again), or closes.
    pub fn toggle_dm_pins_list(&mut self, with: &str) {
        if self.pins_menu_target() == Some((true, with)) {
            self.close_menu();
            return;
        }
        self.open_dm_pins_list(with);
    }

    /// The panel of a conversation's pinned messages, open (« Voir tous les messages épinglés »).
    pub fn open_dm_pins_list(&mut self, with: &str) {
        if self.pins_menu_target() == Some((true, with)) {
            return;
        }
        self.open_pins_menu(true, with);
        self.pins_open = None;
        self.msg_search_open = false;
        let _ = self.home_cmd_tx.send(HomeCommand::DmPinsShown(with.to_string()));
    }

    pub fn ensure_dm_mutuals(&mut self, person: &str) {
        if self.dm_mutuals_asked.as_deref() == Some(person) {
            return;
        }
        self.dm_mutuals_asked = Some(person.to_string());
        let _ = self.home_cmd_tx.send(HomeCommand::Mutuals(person.to_string()));
    }

    pub fn is_user_blocked(&self, id: &str) -> bool {
        self.blocked_users.iter().any(|u| u.id == id)
    }

    pub fn is_dm_pinned(&self, with: &str) -> bool {
        self.dm_prefs.get(with).is_some_and(|p| p.is_pinned())
    }

    pub fn is_dm_hidden(&self, with: &str) -> bool {
        self.dm_prefs.get(with).is_some_and(|p| p.is_hidden())
    }

    pub fn is_dm_muted(&self, with: &str) -> bool {
        let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
        self.dm_prefs.get(with).is_some_and(|p| p.is_muted_now(now_ms))
    }

    pub fn set_dm_pref(
        &mut self,
        with: &str,
        pinned: Option<bool>,
        hidden: Option<bool>,
        muted: Option<bool>,
        muted_until: Option<Option<u64>>,
    ) {
        let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
        let entry = self
            .dm_prefs
            .entry(with.to_string())
            .or_insert_with(|| crate::home::DmPref {
                with: with.to_string(),
                ..Default::default()
            });
        if let Some(p) = pinned {
            entry.pinned = if p { Some(true) } else { None };
            if p {
                entry.hidden = None;
            }
        }
        if let Some(h) = hidden {
            entry.hidden = if h { Some(true) } else { None };
            if h {
                entry.pinned = None;
            }
        }
        if let Some(false) = muted {
            entry.muted = None;
            entry.muted_until = None;
        } else if let Some(u_opt) = muted_until {
            entry.muted_until = u_opt.filter(|&u| u > now_ms);
            if entry.muted_until.is_some() {
                entry.muted = None;
            }
        } else if let Some(true) = muted {
            entry.muted = Some(true);
            entry.muted_until = None;
        }
        if entry.is_empty(now_ms) {
            self.dm_prefs.remove(with);
        }
        let _ = self.home_cmd_tx.send(HomeCommand::DmPref {
            with: with.to_string(),
            pinned,
            hidden,
            muted,
            muted_until,
        });
    }

    pub fn open_dm(&mut self, with: &str) {
        self.leave_settings_if_needed();
        self.active_view = ActiveView::Dm { with: with.to_string() };
        self.left_tab = LeftTab::Friends;
        self.last_dm = Some(with.to_string());
        if self.pins_panel_open() {
            self.close_menu();
        }
        self.dm_fresh_id.remove(with);
        self.reset_msg_search_for_navigation(true);
        self.mark_startup_cache_dirty();
        self.auto_focus_chat = Some(At::Main);
        self.switch_dm_info_scroll(with);
        let conv = self.chat_conv_key(true, with);
        self.restore_or_pin_chat_scroll(&conv);
        if self.home_live {
            self.sync_dm_history(with);
            self.ensure_dm_e2ee_synced(with);
            let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(with.to_string()));
            let _ = self.home_cmd_tx.send(HomeCommand::DmPins(with.to_string()));
        }
        if let Some(f) = self.friends.iter_mut().find(|x| x.id == with) {
            f.unread = 0;
        }
        if let Some(g) = self.dm_groups.iter_mut().find(|x| x.id == with) {
            g.unread = 0;
        }
        if self.group_renaming.as_deref() != Some(with) {
            self.group_renaming = None;
            self.group_ask = None;
        }
        Self::dismiss_dm_notifications(with);
        if self.is_scope_translate_on(true, with) {
            self.backfill_scope_translations(true, with);
        }
    }

    pub fn open_create_group_modal(&mut self, cx: &mut Context<Self>) {
        self.group_modal = Some(GroupModalMode::Create);
        self.active_modal = Some(ModalKind::GroupDm(GroupModalMode::Create));
        self.group_modal_selected.clear();
        self.group_modal_name.update(cx, |s, cx| {
            s.emplace("", cx);
        });
        self.group_modal_filter.update(cx, |s, cx| {
            s.emplace("", cx);
        });
        cx.notify();
    }

    pub fn open_add_group_members_modal(&mut self, group_id: String, cx: &mut Context<Self>) {
        let mode = GroupModalMode::AddMembers { group_id };
        self.group_modal = Some(mode.clone());
        self.active_modal = Some(ModalKind::GroupDm(mode));
        self.group_modal_selected.clear();
        self.group_modal_filter.update(cx, |s, cx| {
            s.emplace("", cx);
        });
        cx.notify();
    }

    pub fn close_group_modal(&mut self, cx: &mut Context<Self>) {
        self.group_modal = None;
        if matches!(self.active_modal, Some(ModalKind::GroupDm(_))) {
            self.active_modal = None;
        }
        self.group_modal_selected.clear();
        cx.notify();
    }

    pub fn toggle_group_modal_friend(&mut self, friend_id: String, cx: &mut Context<Self>) {
        if self.group_modal_selected.contains(&friend_id) {
            self.group_modal_selected.remove(&friend_id);
        } else {
            let max_pick = match &self.group_modal {
                Some(GroupModalMode::Create) => GROUP_MAX.saturating_sub(1),
                Some(GroupModalMode::AddMembers { group_id }) => {
                    let cur = self
                        .dm_groups
                        .iter()
                        .find(|g| g.id == *group_id)
                        .map(|g| g.people.len())
                        .unwrap_or(1);
                    GROUP_MAX.saturating_sub(cur)
                }
                None => 0,
            };
            if self.group_modal_selected.len() < max_pick {
                self.group_modal_selected.insert(friend_id);
            }
        }
        cx.notify();
    }

    pub fn submit_group_modal(&mut self, cx: &mut Context<Self>) {
        let Some(mode) = self.group_modal.clone() else {
            return;
        };
        let picked: Vec<String> = self.group_modal_selected.iter().cloned().collect();
        match mode {
            GroupModalMode::Create => {
                if picked.len() < 2 {
                    return;
                }
                let raw_name = self.group_modal_name.read(cx).as_str().to_string();
                let name = {
                    let t = raw_name.trim();
                    if t.is_empty() { None } else { Some(t.to_string()) }
                };
                let first = picked[0].clone();
                let rest = picked[1..].to_vec();
                let _ = self.home_cmd_tx.send(HomeCommand::MakeGroup {
                    with: first,
                    add: rest,
                    name,
                    icon: None,
                });
            }
            GroupModalMode::AddMembers { group_id } => {
                if picked.is_empty() {
                    return;
                }
                let _ = self.home_cmd_tx.send(HomeCommand::AddGroup {
                    group: group_id,
                    add: picked,
                });
            }
        }
        self.close_group_modal(cx);
    }

    pub fn start_group_rename(&mut self, group_id: String, current_name: String, window: &mut Window, cx: &mut Context<Self>) {
        self.group_renaming = Some(group_id);
        self.group_rename_input.update(cx, |s, cx| {
            s.emplace(&current_name, cx);
        });
        let focus = self.group_rename_input.read(cx).focus_handle(cx);
        window.focus(&focus, cx);
        cx.notify();
    }

    pub fn commit_group_rename(&mut self, cx: &mut Context<Self>) {
        let Some(group_id) = self.group_renaming.take() else {
            return;
        };
        let next_name = self.group_rename_input.read(cx).as_str().trim().to_string();
        let _ = self.home_cmd_tx.send(HomeCommand::NameGroup {
            group: group_id,
            name: Some(next_name),
            icon: None,
        });
        cx.notify();
    }

    pub fn cancel_group_rename(&mut self, cx: &mut Context<Self>) {
        self.group_renaming = None;
        cx.notify();
    }

    pub fn set_dm_privacy(&mut self, mode: &str) {
        self.dm_privacy = mode.to_string();
        let _ = self.home_cmd_tx.send(HomeCommand::SetPrivacy {
            dm_privacy: Some(mode.to_string()),
            friend_privacy: None,
        });
    }

    pub fn dm_request_action(&mut self, from: &str, action: &str) {
        self.dm_requests.retain(|r| r.from != from);
        let _ = self.home_cmd_tx.send(HomeCommand::DmRequestAction {
            from: from.to_string(),
            action: action.to_string(),
        });
        if action == "ignore" || action == "block" {
            if matches!(&self.active_view, ActiveView::Dm { with } if with == from) {
                self.active_view = ActiveView::Home;
            }
            self.dm_notes.remove(from);
        }
    }

    pub fn open_dm_request(&mut self, from: &str) {
        self.leave_settings_if_needed();
        self.left_tab = LeftTab::Friends;
        self.active_view = ActiveView::Dm { with: from.to_string() };
        self.last_dm = Some(from.to_string());
        self.switch_dm_info_scroll(from);
        let conv = self.chat_conv_key(true, from);
        self.restore_or_pin_chat_scroll(&conv);
        self.send_dm_history(from.to_string(), None);
    }
}
