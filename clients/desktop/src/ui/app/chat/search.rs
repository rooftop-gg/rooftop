//! Searching messages, the pins list, the quick switcher.
use crate::ui::*;

pub(in crate::ui) struct MsgSearchSuggestItem {
    pub label: String,
    pub hint: Option<String>,
    pub insert: String,
}

pub(in crate::ui) struct MsgSearchSuggestions {
    pub heading: &'static str,
    pub replace_start: usize,
    pub replace_end: usize,
    pub items: Vec<MsgSearchSuggestItem>,
    pub hide_chips: bool,
}

impl RooftopApp {
    /// Current search scope key (`dm:<id>`, `home`, or `space:<url>`) so changing scopes clears stale search state.
    pub(in crate::ui) fn current_msg_search_scope(&self) -> String {
        match &self.msg_search_view() {
            ActiveView::Dm { with } => format!("dm:{with}"),
            ActiveView::Room { .. } => format!("space:{}", self.active_server_url.trim_end_matches('/')),
            _ if self.left_tab == LeftTab::Friends || self.active_server_url.trim().is_empty() => {
                "home".to_string()
            }
            _ => format!("space:{}", self.active_server_url.trim_end_matches('/')),
        }
    }

    /// The room or the conversation searched.
    pub(in crate::ui) fn msg_search_view(&self) -> ActiveView {
        self.view_at(&self.msg_search_at)
    }

    /// Default scope mode when opening search from the current view.
    fn default_msg_search_mode(&self) -> MsgSearchScopeMode {
        match &self.msg_search_view() {
            ActiveView::Dm { .. } | ActiveView::Room { .. } => MsgSearchScopeMode::Current,
            _ if self.left_tab == LeftTab::Friends || self.active_server_url.trim().is_empty() => {
                MsgSearchScopeMode::Everywhere
            }
            _ => MsgSearchScopeMode::Current,
        }
    }

    /// Switch the active search scope (`Current`, `AllDms`, or `Everywhere`) and re-run the query immediately.
    pub fn set_msg_search_mode(&mut self, mode: MsgSearchScopeMode, cx: &mut Context<Self>) {
        if self.msg_search_mode == mode {
            return;
        }
        self.msg_search_mode = mode;
        self.msg_search_sel = 0;
        self.msg_search_asked.clear();
        self.msg_search_found = None;
        self.msg_search_origins.clear();
        self.msg_search_due = None;
        let existing = self.msg_search_input.read(cx).as_str().trim().to_string();
        if !existing.is_empty() {
            self.ask_msg_search(None, cx);
        }
        self.pending_focus = Some(self.msg_search_input.focus_handle(cx));
        cx.notify();
    }

    /// Open message search cleanly: closes competing popovers/menus, clears background message hover,
    /// resets stale results if the conversation/server scope changed, and focuses the search input.
    pub fn open_msg_search(
        &mut self,
        initial_query: Option<String>,
        window: Option<&mut Window>,
        cx: &mut Context<Self>,
    ) {
        self.open_msg_search_at(At::Main, initial_query, window, cx);
    }

    /// The same, through the messages read there.
    fn open_msg_search_at(
        &mut self,
        at: At,
        initial_query: Option<String>,
        window: Option<&mut Window>,
        cx: &mut Context<Self>,
    ) {
        self.msg_search_at = at;
        self.clear_hovered_msg();
        self.switcher_open = false;
        self.inbox_open = false;
        self.close_menu();
        let scope = self.current_msg_search_scope();
        let scope_changed = self.msg_search_scope != scope;
        if scope_changed {
            self.msg_search_scope = scope;
            self.msg_search_mode = self.default_msg_search_mode();
            self.msg_search_asked.clear();
            self.msg_search_found = None;
            self.msg_search_origins.clear();
            self.msg_search_due = None;
            if initial_query.is_none() {
                self.msg_search_input.update(cx, |s, cx| {
                    s.emplace("", cx);
                    s.move_to(0, cx);
                });
            }
        }
        self.msg_search_open = true;
        self.msg_search_open_seq = self.msg_search_open_seq.wrapping_add(1);
        self.msg_search_sel = 0;
        if let Some(q) = initial_query {
            let end = q.len();
            self.msg_search_input.update(cx, |s, cx| {
                s.emplace(&q, cx);
                s.move_to(end, cx);
            });
            self.msg_search_asked.clear();
            self.msg_search_found = None;
            self.msg_search_origins.clear();
            self.msg_search_due = Some(Instant::now());
        } else {
            let existing = self.msg_search_input.read(cx).as_str().trim().to_string();
            if !existing.is_empty() && self.msg_search_found.is_none() {
                self.msg_search_asked.clear();
                self.msg_search_due = Some(Instant::now());
            }
        }
        let fh = self.msg_search_input.focus_handle(cx);
        if let Some(window) = window {
            window.focus(&fh, cx);
        } else {
            self.pending_focus = Some(fh);
        }
    }

    /// Toggle message search from a header magnifier button or `Ctrl+F` / `Cmd+F`, in the conversation last touched.
    pub fn toggle_msg_search(&mut self, window: Option<&mut Window>, cx: &mut Context<Self>) {
        if self.msg_search_open {
            self.close_msg_search();
        } else {
            self.open_msg_search_at(self.touched.clone(), None, window, cx);
        }
    }

    /// Close message search without discarding the user's current query in the same scope.
    pub fn close_msg_search(&mut self) {
        self.msg_search_open = false;
        self.msg_search_due = None;
        self.msg_search_sel = 0;
    }

    /// Close message search during view navigation and optionally discard stale cross-scope results.
    pub(in crate::ui) fn reset_msg_search_for_navigation(&mut self, clear_results: bool) {
        self.close_msg_search();
        if clear_results {
            self.msg_search_asked.clear();
            self.msg_search_found = None;
            self.msg_search_origins.clear();
            self.msg_search_scope.clear();
        }
    }

    /// Clear the active search input and results while keeping focus inside the search bar.
    pub fn clear_msg_search_query(&mut self, cx: &mut Context<Self>) {
        self.msg_search_input.update(cx, |s, cx| {
            s.emplace("", cx);
            s.move_to(0, cx);
        });
        self.msg_search_asked.clear();
        self.msg_search_found = None;
        self.msg_search_origins.clear();
        self.msg_search_due = None;
        self.msg_search_sel = 0;
        self.pending_focus = Some(self.msg_search_input.focus_handle(cx));
        cx.notify();
    }

    /// Build contextual autocomplete suggestions (shared between UI rendering and keyboard navigation).
    pub(in crate::ui) fn msg_search_suggestions(
        &self,
        typed: &str,
        is_fr: bool,
    ) -> Option<MsgSearchSuggestions> {
        use crate::search::{SearchSuggestKind, format_filter_value, search_autocomplete_context};

        let ctx = search_autocomplete_context(typed, typed.len())?;
        let is_dm = matches!(self.msg_search_view(), ActiveView::Dm { .. });
        let w = Words::new(self.store.lang);
        let mut items: Vec<MsgSearchSuggestItem> = Vec::new();
        let mut hide_chips = false;
        let heading = match ctx.kind {
            SearchSuggestKind::Empty => {
                hide_chips = true;
                let quick: &[(&str, &str)] = if is_fr {
                    if is_dm {
                        &[
                            ("de:", "Messages d’un membre"),
                            ("mentions:", "Messages qui mentionnent @membre"),
                            ("avec:image", "Contient une image"),
                            ("avec:vidéo", "Contient une vidéo"),
                            ("avec:fichier", "Contient un fichier"),
                            ("épinglé:oui", "Messages épinglés"),
                        ]
                    } else {
                        &[
                            ("de:", "Messages d’un membre"),
                            ("dans:", "Messages d’un salon"),
                            ("mentions:", "Messages qui mentionnent @membre"),
                            ("avec:image", "Contient une image"),
                            ("avec:vidéo", "Contient une vidéo"),
                            ("avec:fichier", "Contient un fichier"),
                            ("épinglé:oui", "Messages épinglés"),
                        ]
                    }
                } else if is_dm {
                    &[
                        ("from:", "Messages from a member"),
                        ("mentions:", "Messages mentioning @member"),
                        ("has:image", "Contains an image"),
                        ("has:video", "Contains a video"),
                        ("has:file", "Contains a file"),
                        ("pinned:true", "Pinned messages"),
                    ]
                } else {
                    &[
                        ("from:", "Messages from a member"),
                        ("in:", "Messages in a channel"),
                        ("mentions:", "Messages mentioning @member"),
                        ("has:image", "Contains an image"),
                        ("has:video", "Contains a video"),
                        ("has:file", "Contains a file"),
                        ("pinned:true", "Pinned messages"),
                    ]
                };
                for (tok, hint) in quick {
                    items.push(MsgSearchSuggestItem {
                        label: (*tok).to_string(),
                        hint: Some((*hint).to_string()),
                        insert: (*tok).to_string(),
                    });
                }
                w.t("FILTRES RAPIDES", "QUICK FILTERS")
            }
            SearchSuggestKind::Member { key, query } => {
                let needle = crate::ui::fold_mention_str(&query);
                let mut seen = std::collections::HashSet::new();
                let mut names: Vec<String> = Vec::new();
                if let ActiveView::Dm { with } = &self.msg_search_view() {
                    let me_name = self.display_name();
                    if !me_name.trim().is_empty() {
                        names.push(me_name);
                    }
                    if let Some(g) = self.dm_groups.iter().find(|g| g.id == *with) {
                        for p in &g.people {
                            if !p.name.trim().is_empty() {
                                names.push(p.name.trim().to_string());
                            }
                        }
                    } else {
                        let peer = self.dm_name(with);
                        if !peer.trim().is_empty() {
                            names.push(peer);
                        }
                    }
                    names.retain(|name| {
                        let folded = crate::ui::fold_mention_str(name);
                        seen.insert(folded.clone())
                            && (needle.is_empty() || folded.contains(&needle))
                    });
                } else {
                    for m in self.members.values() {
                        if m.id == "bot" || m.banned == Some(true) || m.name.trim().is_empty() {
                            continue;
                        }
                        let name = m.name.trim().to_string();
                        let folded = crate::ui::fold_mention_str(&name);
                        if seen.insert(folded.clone())
                            && (needle.is_empty() || folded.contains(&needle))
                        {
                            names.push(name);
                        }
                    }
                }
                names.sort_by(|a, b| {
                    let af = crate::ui::fold_mention_str(a);
                    let bf = crate::ui::fold_mention_str(b);
                    let ap = if !needle.is_empty() && af.starts_with(&needle) { 0u8 } else { 1u8 };
                    let bp = if !needle.is_empty() && bf.starts_with(&needle) { 0u8 } else { 1u8 };
                    ap.cmp(&bp).then_with(|| af.cmp(&bf))
                });
                for name in names.into_iter().take(8) {
                    let insert = format!("{key}:{}", format_filter_value(&name));
                    items.push(MsgSearchSuggestItem {
                        label: format!("@{name}"),
                        hint: None,
                        insert,
                    });
                }
                w.t("MEMBRES", "MEMBERS")
            }
            SearchSuggestKind::Channel { key, query } => {
                if !is_dm {
                    let needle = crate::ui::fold_mention_str(&query);
                    let mut seen = std::collections::HashSet::new();
                    let mut names: Vec<String> = self
                        .channels
                        .iter()
                        .filter(|c| c.kind == "voice" || c.kind == "text")
                        .filter_map(|c| {
                            let name = c.name.trim().to_string();
                            if name.is_empty() {
                                return None;
                            }
                            let folded = crate::ui::fold_mention_str(&name);
                            if !seen.insert(folded.clone()) {
                                return None;
                            }
                            if needle.is_empty() || folded.contains(&needle) {
                                Some(name)
                            } else {
                                None
                            }
                        })
                        .collect();
                    names.sort_by(|a, b| {
                        let af = crate::ui::fold_mention_str(a);
                        let bf = crate::ui::fold_mention_str(b);
                        let ap = if !needle.is_empty() && af.starts_with(&needle) { 0u8 } else { 1u8 };
                        let bp = if !needle.is_empty() && bf.starts_with(&needle) { 0u8 } else { 1u8 };
                        ap.cmp(&bp).then_with(|| af.cmp(&bf))
                    });
                    for name in names.into_iter().take(8) {
                        let insert = format!("{key}:{}", format_filter_value(&name));
                        items.push(MsgSearchSuggestItem {
                            label: format!("# {name}"),
                            hint: None,
                            insert,
                        });
                    }
                }
                w.t("SALONS", "CHANNELS")
            }
            SearchSuggestKind::Has { key, query } => {
                let fr_key = key.eq_ignore_ascii_case("avec");
                let opts: &[(&str, &str)] = if fr_key {
                    &[
                        ("image", "Image ou photo"),
                        ("vidéo", "Fichier vidéo"),
                        ("audio", "Audio ou note vocale"),
                        ("fichier", "Pièce jointe"),
                        ("lien", "Lien URL"),
                        ("embed", "Carte intégrée"),
                    ]
                } else {
                    &[
                        ("image", "Image or photo"),
                        ("video", "Video attachment"),
                        ("audio", "Audio or voice note"),
                        ("file", "Any attachment"),
                        ("link", "URL link"),
                        ("embed", "Rich embed"),
                    ]
                };
                let needle = crate::ui::fold_mention_str(&query);
                for (val, hint) in opts {
                    if needle.is_empty() || crate::ui::fold_mention_str(val).contains(&needle) {
                        let insert = format!("{key}:{val}");
                        items.push(MsgSearchSuggestItem {
                            label: insert.clone(),
                            hint: Some((*hint).to_string()),
                            insert,
                        });
                    }
                }
                w.t("CONTENU", "CONTAINS")
            }
            SearchSuggestKind::Pinned { key, query } => {
                let fr_key = !key.eq_ignore_ascii_case("pinned");
                let opts: &[(&str, &str)] = if fr_key {
                    &[("oui", "Messages épinglés"), ("non", "Messages non épinglés")]
                } else {
                    &[("true", "Pinned messages"), ("false", "Unpinned messages")]
                };
                let needle = crate::ui::fold_mention_str(&query);
                for (val, hint) in opts {
                    if needle.is_empty() || crate::ui::fold_mention_str(val).contains(&needle) {
                        let insert = format!("{key}:{val}");
                        items.push(MsgSearchSuggestItem {
                            label: insert.clone(),
                            hint: Some((*hint).to_string()),
                            insert,
                        });
                    }
                }
                w.t("ÉPINGLÉS", "PINNED")
            }
        };
        if items.is_empty() {
            return None;
        }
        Some(MsgSearchSuggestions {
            heading,
            replace_start: ctx.replace_start,
            replace_end: ctx.replace_end,
            items,
            hide_chips,
        })
    }

    /// Move keyboard highlight up/down through active suggestions or search results.
    pub(in crate::ui) fn step_msg_search_selection(&mut self, delta: isize, cx: &mut Context<Self>) -> bool {
        let typed = self.msg_search_input.read(cx).as_str().to_string();
        let is_fr = self.store.lang == crate::i18n::Lang::Fr;
        let len = if let Some(sug) = self.msg_search_suggestions(&typed, is_fr) {
            sug.items.len()
        } else if let Some(found) = &self.msg_search_found {
            found.messages.len()
        } else {
            0
        };
        if len == 0 {
            return false;
        }
        let cur = self.msg_search_sel.min(len - 1) as isize;
        self.msg_search_sel = (cur + delta).rem_euclid(len as isize) as usize;
        true
    }

    /// Tab-complete the highlighted suggestion when autocomplete is active.
    pub(in crate::ui) fn tab_complete_msg_search(&mut self, cx: &mut Context<Self>) -> bool {
        let typed = self.msg_search_input.read(cx).as_str().to_string();
        let is_fr = self.store.lang == crate::i18n::Lang::Fr;
        let Some(sug) = self.msg_search_suggestions(&typed, is_fr) else {
            return false;
        };
        let idx = self.msg_search_sel.min(sug.items.len().saturating_sub(1));
        let Some(item) = sug.items.get(idx) else {
            return false;
        };
        self.apply_msg_search_suggestion(sug.replace_start, sug.replace_end, &item.insert, cx);
        true
    }

    /// Enter inside message search: applies an active autocomplete suggestion, triggers an
    /// immediate search if the query has not been sent yet, or opens the highlighted result.
    pub(in crate::ui) fn submit_msg_search(&mut self, cx: &mut Context<Self>) {
        let typed = self.msg_search_input.read(cx).as_str().to_string();
        let trimmed = typed.trim().to_string();
        let is_fr = self.store.lang == crate::i18n::Lang::Fr;
        if let Some(sug) = self.msg_search_suggestions(&typed, is_fr) {
            let idx = self.msg_search_sel.min(sug.items.len().saturating_sub(1));
            if let Some(item) = sug.items.get(idx) {
                self.apply_msg_search_suggestion(sug.replace_start, sug.replace_end, &item.insert, cx);
                return;
            }
        }
        if !trimmed.is_empty() && (self.msg_search_due.is_some() || trimmed != self.msg_search_asked) {
            self.msg_search_due = None;
            self.ask_msg_search(None, cx);
            return;
        }
        if let Some((channel, id)) = self.msg_search_found.as_ref().and_then(|f| {
            let idx = self.msg_search_sel.min(f.messages.len().saturating_sub(1));
            f.messages.get(idx).map(|m| (m.channel.clone(), m.id))
        }) {
            self.open_msg_search_result(&channel, id);
        }
    }

    /// Ask the server what the field says (or the next page, paginated by `before`).
    pub fn ask_msg_search(&mut self, before: Option<u64>, cx: &mut Context<Self>) {
        let q = self.msg_search_input.read(cx).as_str().trim().to_string();
        if before.is_none() {
            if q == self.msg_search_asked {
                return;
            }
            self.msg_search_asked = q.clone();
            if q.is_empty() {
                self.msg_search_found = None;
                self.msg_search_origins.clear();
                return;
            }
        }
        let oldest_first = matches!(self.msg_search_sort, crate::protocol::SearchSort::Oldest);
        let sort_wire = if oldest_first { "oldest" } else { "newest" }.to_string();
        let preview_words = |raw: &str| -> Vec<String> {
            raw.split_whitespace()
                .filter(|tok| !tok.contains(':'))
                .map(|s| s.trim_matches('"').to_string())
                .filter(|s| !s.is_empty())
                .collect()
        };

        match self.msg_search_mode {
            MsgSearchScopeMode::Everywhere | MsgSearchScopeMode::AllDms => {
                let scope = if self.msg_search_mode == MsgSearchScopeMode::AllDms {
                    crate::home::GlobalSearchScope::Dms
                } else {
                    crate::home::GlobalSearchScope::All
                };
                if before.is_none() {
                    let mut local_hits = self.local_fts_search_dm(None, &q, oldest_first);
                    if self.msg_search_mode == MsgSearchScopeMode::Everywhere {
                        local_hits.extend(self.local_fts_search_place(&q, oldest_first));
                    }
                    let merged = Self::merge_local_and_server_search(Vec::new(), local_hits, oldest_first);
                    if !merged.is_empty() {
                        self.msg_search_found = Some(MsgSearchFound {
                            messages: merged,
                            more: false,
                            words: preview_words(&q),
                        });
                    }
                }
                let _ = self.home_cmd_tx.send(HomeCommand::SearchAll {
                    q,
                    scope,
                    sort: Some(sort_wire),
                    limit: Some(50),
                });
                return;
            }
            MsgSearchScopeMode::Current => {}
        }

        if let ActiveView::Dm { with } = &self.msg_search_view() {
            if before.is_none() {
                let mut local_hits = self.local_fts_search_dm(Some(with), &q, oldest_first);
                if oldest_first {
                    local_hits.sort_by_key(|m| (m.at, m.id));
                } else {
                    local_hits.sort_by_key(|m| (std::cmp::Reverse(m.at), std::cmp::Reverse(m.id)));
                }
                if !local_hits.is_empty() {
                    self.msg_search_found = Some(MsgSearchFound {
                        messages: local_hits,
                        more: false,
                        words: preview_words(&q),
                    });
                }
            }
            let _ = self.home_cmd_tx.send(HomeCommand::SearchDm {
                with: with.clone(),
                q,
                from: None,
                has: None,
                pinned: None,
                sort: Some(sort_wire),
                limit: Some(50),
            });
            return;
        }
        if before.is_none() {
            let local_hits = self.local_fts_search_place(&q, oldest_first);
            if !local_hits.is_empty() {
                self.msg_search_found = Some(MsgSearchFound {
                    messages: local_hits,
                    more: false,
                    words: preview_words(&q),
                });
            }
        }
        let _ = self.net_cmd_tx.send(NetCommand::Search {
            q,
            before,
            sort: Some(self.msg_search_sort),
        });
    }

    /// Change the sort order (newest vs oldest) and re-run the active search from page 1.
    pub fn set_msg_search_sort(&mut self, sort: crate::protocol::SearchSort, cx: &mut Context<Self>) {
        if self.msg_search_sort == sort {
            return;
        }
        self.msg_search_sort = sort;
        self.msg_search_sel = 0;
        let oldest_first = matches!(sort, crate::protocol::SearchSort::Oldest);
        let sort_wire = if oldest_first { "oldest" } else { "newest" }.to_string();
        let q = self.msg_search_asked.clone();
        if matches!(
            self.msg_search_mode,
            MsgSearchScopeMode::Everywhere | MsgSearchScopeMode::AllDms
        ) {
            if let Some(found) = self.msg_search_found.as_mut() {
                if oldest_first {
                    found.messages.sort_by_key(|m| (m.at, m.id));
                } else {
                    found
                        .messages
                        .sort_by_key(|m| (std::cmp::Reverse(m.at), std::cmp::Reverse(m.id)));
                }
            }
            if !q.is_empty() {
                let scope = if self.msg_search_mode == MsgSearchScopeMode::AllDms {
                    crate::home::GlobalSearchScope::Dms
                } else {
                    crate::home::GlobalSearchScope::All
                };
                let _ = self.home_cmd_tx.send(HomeCommand::SearchAll {
                    q,
                    scope,
                    sort: Some(sort_wire),
                    limit: Some(50),
                });
            }
            cx.notify();
            return;
        }
        if let ActiveView::Dm { with } = &self.msg_search_view() {
            if let Some(found) = self.msg_search_found.as_mut() {
                if oldest_first {
                    found.messages.sort_by_key(|m| (m.at, m.id));
                } else {
                    found
                        .messages
                        .sort_by_key(|m| (std::cmp::Reverse(m.at), std::cmp::Reverse(m.id)));
                }
            }
            if !q.is_empty() {
                let _ = self.home_cmd_tx.send(HomeCommand::SearchDm {
                    with: with.clone(),
                    q,
                    from: None,
                    has: None,
                    pinned: None,
                    sort: Some(sort_wire),
                    limit: Some(50),
                });
            }
            cx.notify();
            return;
        }
        self.msg_search_found = None;
        self.msg_search_origins.clear();
        if !q.is_empty() {
            let _ = self.net_cmd_tx.send(NetCommand::Search {
                q,
                before: None,
                sort: Some(sort),
            });
        }
        cx.notify();
    }

    /// Apply an autocomplete suggestion into the search input.
    pub fn apply_msg_search_suggestion(
        &mut self,
        replace_start: usize,
        replace_end: usize,
        insert: &str,
        cx: &mut Context<Self>,
    ) {
        let now = self.msg_search_input.read(cx).as_str().to_string();
        let (next, cursor) = crate::search::apply_search_suggestion(&now, replace_start, replace_end, insert);
        self.msg_search_input.update(cx, |s, cx| {
            s.emplace(&next, cx);
            s.move_to(cursor, cx);
        });
        if !insert.ends_with(':') {
            self.msg_search_due = Some(Instant::now());
        } else {
            self.msg_search_due = None;
        }
        self.pending_focus = Some(self.msg_search_input.focus_handle(cx));
    }

    /// A filter chip: its words added to the field.
    pub fn add_msg_search_filter(&mut self, filter: &str, cx: &mut Context<Self>) {
        let now = self.msg_search_input.read(cx).as_str().to_string();
        let sep = if now.is_empty() || now.ends_with(' ') { "" } else { " " };
        let tail = if filter.ends_with(':') { "" } else { " " };
        let next = format!("{now}{sep}{filter}{tail}");
        let end = next.len();
        self.msg_search_input.update(cx, |s, cx| {
            s.emplace(&next, cx);
            s.move_to(end, cx);
        });
        if !filter.ends_with(':') {
            self.msg_search_due = Some(Instant::now());
        } else {
            self.msg_search_due = None;
        }
        self.pending_focus = Some(self.msg_search_input.focus_handle(cx));
    }

    pub(in crate::ui) fn dismiss_search_for_voice(&mut self) {
        if self.switcher_open || self.msg_search_open {
            self.pending_focus = None;
        }
        self.switcher_open = false;
        self.msg_search_open = false;
        self.msg_search_due = None;
    }

    /// Ctrl+K: the switcher opens, its field empty and ready; again, it closes.
    pub fn toggle_switcher(&mut self, cx: &mut Context<Self>) {
        self.switcher_open = !self.switcher_open;
        if self.switcher_open {
            self.clear_hovered_msg();
            self.close_msg_search();
            self.inbox_open = false;
            self.close_menu();
            self.switcher_input.update(cx, |s, cx| {
                s.emplace("", cx);
                s.move_to(0, cx);
            });
            self.pending_focus = Some(self.switcher_input.focus_handle(cx));
        }
    }

    /// What the switcher offers for what is typed:
    /// 1) Friends (those in voice FIRST so joining a friend takes 1 click),
    /// 2) Anyone currently in voice on this server (when searching a name, even if not friends yet),
    /// 3) Rooms (matched by name, topic, or tags; friends' rooms & busiest live rooms first),
    /// 4) Spaces, 5) Message search.
    pub fn switcher_choices(&self, cx: &App) -> Vec<SwitchChoice> {
        let typed = self.switcher_input.read(cx).as_str().trim().to_string();
        let q = fold_mention_str(&typed);
        let mut out: Vec<SwitchChoice> = Vec::new();
        let default_base = self.place_url.lock().clone();
        let friend_names: std::collections::HashSet<String> = self
            .friends
            .iter()
            .map(|f| f.name.to_lowercase())
            .collect();

        // 1. Friends FIRST: in-voice first -> online -> offline, matching name or room name.
        let mut friends: Vec<_> = self
            .friends
            .iter()
            .filter(|f| {
                q.is_empty()
                    || fold_mention_str(&f.name).contains(&q)
                    || f.room.as_deref().is_some_and(|r| fold_mention_str(r).contains(&q))
            })
            .collect();
        friends.sort_by(|a, b| {
            let av = a.online && a.room.as_deref().is_some_and(|r| !r.trim().is_empty());
            let bv = b.online && b.room.as_deref().is_some_and(|r| !r.trim().is_empty());
            bv.cmp(&av)
                .then_with(|| b.online.cmp(&a.online))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        for friend in friends.into_iter().take(if q.is_empty() { 6 } else { 8 }) {
            let presence = self.presence_for_friend(friend);
            let room = if presence.online {
                friend.room.as_deref().map(str::trim).filter(|r| !r.is_empty()).map(str::to_string)
            } else {
                None
            };
            let base = friend
                .base
                .clone()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| Some(default_base.clone()));
            out.push(SwitchChoice::Friend {
                id: friend.id.clone(),
                name: friend.name.clone(),
                room,
                base,
                online: presence.online,
                status: presence.status,
                avatar: friend.avatar.clone(),
            });
        }

        // 2. Anyone currently in voice on this server (when typing a query) so users can find & join anyone in 1 click.
        if !q.is_empty() {
            let room_names: std::collections::HashMap<&str, &str> = self
                .channels
                .iter()
                .filter(|c| c.kind == "voice")
                .map(|c| (c.id.as_str(), c.name.as_str()))
                .collect();
            let mut voice_people: Vec<_> = self
                .members
                .values()
                .filter(|m| self.me.as_deref() != Some(m.id.as_str()))
                .filter(|m| !friend_names.contains(&m.name.to_lowercase()))
                .filter_map(|m| {
                    let v = m.voice.as_ref()?;
                    let rname = room_names.get(v.channel.as_str())?;
                    if fold_mention_str(&m.name).contains(&q) {
                        Some((m, v.channel.clone(), (*rname).to_string()))
                    } else {
                        None
                    }
                })
                .collect();
            voice_people.sort_by(|a, b| a.0.name.to_lowercase().cmp(&b.0.name.to_lowercase()));
            for (m, room_id, room_name) in voice_people.into_iter().take(6) {
                out.push(SwitchChoice::VoiceMember {
                    name: m.name.clone(),
                    room_id,
                    room_name,
                    status: self.presence_for_member(m).status,
                    avatar: m.avatar.clone(),
                });
            }
        }

        // 3. Rooms: match name, topic, or tags; sort by friends inside -> live count -> name.
        let mut rooms: Vec<_> = self
            .channels
            .iter()
            .filter(|c| c.kind == "voice")
            .filter(|c| {
                q.is_empty()
                    || fold_mention_str(&c.name).contains(&q)
                    || c.topic.as_deref().is_some_and(|tp| fold_mention_str(tp).contains(&q))
                    || c.tag.as_deref().is_some_and(|tg| fold_mention_str(tg).contains(&q))
                    || c.tags.as_ref().is_some_and(|ts| ts.iter().any(|tg| fold_mention_str(tg).contains(&q)))
            })
            .map(|c| {
                let mut voice_count = 0usize;
                let mut friends_in = 0usize;
                for m in self.members.values() {
                    if m.voice.as_ref().map(|v| v.channel.as_str()) == Some(c.id.as_str()) {
                        voice_count += 1;
                        if friend_names.contains(&m.name.to_lowercase()) {
                            friends_in += 1;
                        }
                    }
                }
                (c, voice_count, friends_in)
            })
            .collect();
        rooms.sort_by(|a, b| {
            (b.2 > 0)
                .cmp(&(a.2 > 0))
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| b.1.cmp(&a.1))
                .then_with(|| a.0.name.to_lowercase().cmp(&b.0.name.to_lowercase()))
        });
        for (room, voice_count, friends_in) in rooms.into_iter().take(8) {
            out.push(SwitchChoice::Room {
                id: room.id.clone(),
                name: room.name.clone(),
                voice_count,
                friends_in,
                topic: room.topic.clone().filter(|t| !t.trim().is_empty()),
            });
        }

        // 4. Your spaces, then Récents, in the order the hub keeps them (E23).
        for recent in [false, true] {
            for space in self
                .spaces
                .iter()
                .filter(|e| e.is_recent() == recent)
                .filter(|e| q.is_empty() || fold_mention_str(&e.name).contains(&q))
                .take(4)
            {
                out.push(SwitchChoice::Space(space.slug.clone(), space.name.clone(), recent));
            }
        }
        if !typed.is_empty() && self.conn_status == ConnStatus::Online {
            out.push(SwitchChoice::Search(typed));
        }
        out
    }

    /// One of the switcher's choices taken: pressing Enter on a friend or member in voice joins them directly!
    pub fn take_switch_choice(&mut self, choice: SwitchChoice, cx: &mut Context<Self>) {
        self.switcher_open = false;
        match choice {
            SwitchChoice::Friend { id, room, base, .. } => {
                if let Some(room_name) = room {
                    let target_base = base.unwrap_or_else(|| self.place_url.lock().clone());
                    self.join_voice_in(&target_base, PendingVoice::Name(room_name));
                } else {
                    self.open_dm(&id);
                }
            }
            SwitchChoice::VoiceMember { room_id, .. } => self.request_join_voice(&room_id),
            SwitchChoice::Room { id, .. } => self.peek_room(&id),
            SwitchChoice::Space(slug, _, _) => {
                if let Some(url) = self.space_url(&slug) {
                    self.open_space(url);
                }
            }
            SwitchChoice::Search(q) => {
                self.open_msg_search(Some(q), None, cx);
            }
        }
    }

    /// The pin of a room's head: the panel of its pinned messages opens (asked of the server), or closes.
    pub fn toggle_pins_list(&mut self, room: &str) {
        if self.pins_menu_target() == Some((false, room)) {
            self.close_menu();
            return;
        }
        self.open_pins_list(room);
    }

    /// The panel of a room's pinned messages, open (« Voir tous les messages épinglés »), its pins asked again.
    pub fn open_pins_list(&mut self, room: &str) {
        // Already open on this room (« Voir tous… »): its list stays as it is, not asked again.
        if self.pins_menu_target() == Some((false, room)) {
            return;
        }
        self.open_pins_menu(false, room);
        self.msg_search_open = false;
        self.pins_open = Some((room.to_string(), Vec::new()));
        self.pins_loaded = false;
        self.send_server_raw(ClientMessage::Pins { channel: room.to_string(), shown: Some(true) });
    }

    /// A pin taken off from the panel, by who may pin here: its row goes once the server said yes (`ask_moved_pins`).
    pub fn unpin_room_message(&mut self, room: &str, id: u64) {
        self.send_server_raw(ClientMessage::Roomcfg {
            channel: room.to_string(),
            closed: None,
            grant: None,
            revoke: None,
            rotate_key: None,
            readonly: None,
            no_invite: None,
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            bitrate: None,
            pin: None,
            unpin: Some(id),
            image: None,
            bg: None,
            banner: None,
        });
    }

    /// A panel of pinned messages is over the text (videos drawn by the system give way to it).
    pub fn pins_panel_open(&self) -> bool {
        self.pins_menu_target().is_some()
    }

    /// The pins panel open, and whose: (a conversation?, the room or the person).
    pub fn pins_menu_target(&self) -> Option<(bool, &str)> {
        match self.open_menu.as_ref().map(|m| &m.kind) {
            Some(crate::ui::menu::MenuKind::Pins { is_dm, target }) => Some((*is_dm, target.as_str())),
            _ => None,
        }
    }

    /// The panel of pins, as a menu under the pin of the head shown (its place measured as it is painted), closed by
    /// a click outside it like every menu. Opening it again for the same place keeps it open (« Voir tous… »).
    pub(in crate::ui) fn open_pins_menu(&mut self, is_dm: bool, target: &str) {
        if self.pins_menu_target() == Some((is_dm, target)) {
            return;
        }
        // Asked in a bubble, it opens over it.
        let at = self.at_reading(is_dm, target);
        let under = match &at {
            At::Main => self.pins_btn_rect.get(),
            At::Dock(_) => self.writing_at(&at).and_then(|wr| wr.window_rect.get()).map(|win| Bounds::new(win.origin, size(win.size.width, px(48.)))),
        };
        let anchor = under
            .map(crate::ui::menu::MenuAnchor::Rect)
            .unwrap_or(crate::ui::menu::MenuAnchor::Point(gpui::point(px(10000.), px(56.))));
        self.close_menu();
        self.open_menu_anchored(
            if is_dm { format!("dm-pins-{target}") } else { format!("pins-{target}") },
            crate::ui::menu::MenuKind::Pins { is_dm, target: target.to_string() },
            anchor,
            false,
        );
    }

    /// A result: its room's text, another server's room, or a DM note, on that line.
    pub fn open_msg_search_result(&mut self, channel: &str, id: u64) {
        if let Some(target) = channel.strip_prefix("dm:") {
            self.msg_search_open = false;
            if self.msg_search_at == At::Main {
                self.jump_to_dm_message(target, id);
            } else {
                self.jump_to_dm_line(target, id);
            }
            return;
        }
        let origin = self.msg_search_origins.get(&(channel.to_string(), id)).cloned();
        let target_ch = origin
            .as_ref()
            .and_then(|o| o.parent_channel_id.clone())
            .or_else(|| origin.as_ref().map(|o| o.target_channel.clone()))
            .unwrap_or_else(|| channel.to_string());
        if let Some(server_url) = origin
            .as_ref()
            .and_then(|o| o.server_url.as_deref())
            .filter(|u| !u.trim().is_empty() && !crate::store::same_server_url(u, &self.active_server_url))
        {
            self.msg_search_open = false;
            self.space_voice_chat_open = true;
            self.pending_jump_msg = Some((target_ch, id));
            self.open_space(server_url.to_string());
            return;
        }
        let room = self
            .channels
            .iter()
            .find(|c| c.kind == "voice" && self.text_channel_for_room(&c.id).as_deref() == Some(target_ch.as_str()))
            .or_else(|| self.channels.iter().find(|c| c.id == target_ch))
            .map(|c| c.id.clone());
        if let Some(room) = room {
            self.msg_search_open = false;
            self.open_message(&room, id);
        }
    }
}
