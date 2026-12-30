//! Translating messages and drafts.
use crate::ui::*;

/// Why words stayed on this computer rather than go to the server to be translated.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum DraftStay {
    Gone,
    Encrypted,
    Unknown,
}

impl RooftopApp {
    pub fn translate_server_supported(&self) -> bool {
        self.front_translate_available
            || self.server_info.as_ref().is_some_and(|i| i.translate)
    }

    pub fn translate_available(&self) -> bool {
        self.translate_server_supported() && self.store.translate_enabled
    }

    pub fn set_translate_enabled(&mut self, on: bool) {
        if self.store.translate_enabled == on {
            return;
        }
        self.store.translate_enabled = on;
        self.store.save();
        if !on {
            self.translating_keys.clear();
            self.draft_translating_seq = self.draft_translating_seq.wrapping_add(1);
            self.writings_mut().for_each(|wr| wr.translating = None);
        }
        self.chat_list_remeasure = true;
        if on {
            self.backfill_active_scope_if_enabled();
        }
    }

    pub fn translate_target_lang(&self) -> &'static str {
        crate::translate::default_translate_target(
            self.store.translate_target.as_deref().or(self.store.ui_lang.as_deref()),
            self.store.lang,
        )
    }

    pub fn translate_scope_key(is_dm: bool, target: &str) -> String {
        if is_dm {
            format!("dm:{target}")
        } else {
            format!("room:{target}")
        }
    }

    pub fn translate_msg_key(is_dm: bool, target: &str, msg_id: u64) -> String {
        format!("{}:{msg_id}", Self::translate_scope_key(is_dm, target))
    }

    pub fn draft_translate_lang_for(&self, scope: &str) -> Option<&'static str> {
        let saved = self.store.draft_translate_langs.get(scope).map(String::as_str)?;
        crate::translate::normalize_translate_lang(Some(saved))
    }

    pub fn set_draft_translate_lang(&mut self, scope: &str, lang: Option<&str>) {
        match lang.and_then(|c| crate::translate::normalize_translate_lang(Some(c))) {
            Some(code) => {
                crate::translate::push_recent_translate_lang(&mut self.store.recent_translate_langs, code);
                if self.store.draft_translate_langs.get(scope).map(String::as_str) == Some(code) {
                    self.store.save();
                    return;
                }
                while self.store.draft_translate_langs.len() >= 100 {
                    let Some(drop_key) = self.store.draft_translate_langs.keys().next().cloned() else {
                        break;
                    };
                    self.store.draft_translate_langs.remove(&drop_key);
                }
                self.store.draft_translate_langs.insert(scope.to_string(), code.to_string());
            }
            None => {
                if self.store.draft_translate_langs.remove(scope).is_none() {
                    return;
                }
            }
        }
        self.store.save();
    }

    /// Why the words of `scope` may not leave in clear now, none when they may. Only a live connection says whether a
    /// conversation is encrypted: until then it counts as if it were.
    fn draft_stay(&self, scope: &str) -> Option<DraftStay> {
        let Some(at) = self.at_for_thread(scope) else { return Some(DraftStay::Gone) };
        let (told, encrypted) = match &self.view_at(&at) {
            ActiveView::Dm { with } => (self.home_live, self.is_dm_e2ee_enabled(with)),
            ActiveView::Room { channel_id, .. } => {
                let text = self.text_channel_for_room(channel_id);
                (
                    self.conn_status == ConnStatus::Online && self.channels.iter().any(|c| c.id == *channel_id),
                    self.is_channel_encrypted(channel_id) || text.is_some_and(|id| self.is_channel_encrypted(&id)),
                )
            }
            _ => return Some(DraftStay::Gone),
        };
        match (encrypted, told) {
            (true, _) => Some(DraftStay::Encrypted),
            (false, false) => Some(DraftStay::Unknown),
            (false, true) => None,
        }
    }

    fn say_not_translated(&mut self, why: DraftStay) {
        let w = Words::new(self.store.lang);
        match why {
            DraftStay::Gone => {}
            DraftStay::Encrypted => self.push_toast(w.t(
                "Traduction serveur désactivée sur les messages chiffrés de bout en bout.",
                "Server translation is disabled on end-to-end encrypted messages.",
            )),
            DraftStay::Unknown => self.push_toast(w.t(
                "Traduction indisponible pour le moment.",
                "Translation is unavailable right now.",
            )),
        }
    }

    /// Whether what is written here never goes to the server, being encrypted; says so.
    pub(in crate::ui) fn draft_is_sealed(&mut self, at: &At) -> bool {
        let sealed = self.thread_key_at(at).is_some_and(|scope| self.draft_stay(&scope) == Some(DraftStay::Encrypted));
        if sealed {
            self.say_not_translated(DraftStay::Encrypted);
        }
        sealed
    }

    /// The languages one's reply can be translated into, unless what is written there never leaves in clear.
    pub(in crate::ui) fn open_draft_translate_menu(
        &mut self,
        at: &At,
        rect: Option<Bounds<Pixels>>,
        point: Point<Pixels>,
        cx: &mut Context<Self>,
    ) {
        if self.draft_is_sealed(at) {
            return;
        }
        self.translate_lang_search_input.update(cx, |s, cx| s.emplace("", cx));
        self.open_menu_from("draft-translate", menu::MenuKind::DraftTranslateLang(at.clone()), rect, point, true);
        if self.open_menu.is_some() {
            self.pending_focus = Some(self.translate_lang_search_input.focus_handle(cx));
        }
    }

    /// « Translate my reply »: at once in the language kept for this conversation, else its languages open. Nothing while it
    /// is being translated.
    pub(in crate::ui) fn translate_reply(&mut self, at: &At, rect: Option<Bounds<Pixels>>, point: Point<Pixels>, cx: &mut Context<Self>) {
        if self.writing_at(at).is_some_and(|wr| wr.translating.is_some()) {
            return;
        }
        let kept = self.thread_key_at(at).and_then(|scope| self.draft_translate_lang_for(&scope)).is_some();
        let ready = self.writing_at(at).is_some_and(|wr| !wr.input.read(cx).as_str().trim().is_empty());
        if kept && ready {
            self.request_translate_draft(at, None, cx);
        } else {
            self.open_draft_translate_menu(at, rect, point, cx);
        }
    }

    /// Translates the draft written there in place so the user can review it before sending.
    pub fn request_translate_draft(&mut self, at: &At, target_override: Option<&str>, cx: &mut Context<Self>) {
        if !self.translate_available() {
            return;
        }
        let Some(scope) = self.thread_key_at(at) else {
            return;
        };
        let target = target_override
            .and_then(|c| crate::translate::normalize_translate_lang(Some(c)))
            .or_else(|| self.draft_translate_lang_for(&scope));
        let Some(target) = target else {
            return;
        };
        let Some(raw) = self.writing_at(at).map(|wr| wr.input.read(cx).as_str().to_string()) else {
            return;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        if let Some(why) = self.draft_stay(&scope) {
            self.say_not_translated(why);
            return;
        }
        if trimmed.chars().count() > crate::translate::TRANSLATE_MAX_CHARS {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Message trop long pour la traduction (1 000 caractères max).",
                "Message too long to translate (1,000 chars max).",
            ));
            return;
        }
        self.draft_translating_seq = self.draft_translating_seq.wrapping_add(1);
        let seq = self.draft_translating_seq;
        if let Some(wr) = self.writing_at_mut(at) {
            wr.translating = Some(seq);
        }
        let http = self.http.clone();
        let tx = self.async_tx.clone();
        let server_base = self.active_server_url.clone();
        let ui_lang = self.store.lang.code().to_string();
        let target = target.to_string();
        let source_text = raw;
        tokio::spawn(async move {
            let pass = http.translate_pass(&ui_lang).await.map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::DraftReady { seq, scope, server_base, source_text, target, pass });
        });
        cx.notify();
    }

    /// Where the draft this translation was asked for is: its bubble may have grown into Messages meanwhile.
    pub(in crate::ui) fn at_translating(&self, seq: u64) -> Option<At> {
        self.places().into_iter().find(|at| self.writing_at(at).is_some_and(|wr| wr.translating == Some(seq)))
    }

    /// The draft's words leave here, unless the conversation was left or encrypted while the pass was asked for.
    pub(in crate::ui) fn on_draft_ready(
        &mut self,
        seq: u64,
        scope: String,
        server_base: String,
        source_text: String,
        target: String,
        pass: Result<Option<String>, String>,
    ) {
        let Some(at) = self.at_translating(seq) else { return };
        // The same room id may exist on another server.
        let moved = scope.starts_with("room:") && !crate::store::same_server_url(&server_base, &self.active_server_url);
        let stay = if moved || self.thread_key_at(&at).as_deref() != Some(scope.as_str()) { Some(DraftStay::Gone) } else { self.draft_stay(&scope) };
        if let Some(why) = stay {
            if let Some(wr) = self.writing_at_mut(&at) {
                wr.translating = None;
            }
            self.say_not_translated(why);
            return;
        }
        let http = self.http.clone();
        let tx = self.async_tx.clone();
        tokio::spawn(async move {
            let res = match pass {
                Ok(pass) => http.post_translation(pass, &server_base, &source_text, &target).await.map_err(|e| e.to_string()),
                Err(err) => Err(err),
            };
            let _ = tx.send(AsyncResult::DraftTranslated {
                seq,
                scope,
                source_text,
                res,
            });
        });
    }

    pub fn is_scope_translate_on(&self, is_dm: bool, target: &str) -> bool {
        let scope = Self::translate_scope_key(is_dm, target);
        self.store.translated_scopes.iter().any(|s| s == &scope)
    }

    pub(in crate::ui) fn upsert_persisted_translation(
        &mut self,
        key: String,
        source_text: String,
        target: String,
        text: String,
        same_language: bool,
        show_original: bool,
    ) {
        self.store.translated_cache.retain(|e| e.key != key);
        self.store.translated_cache.push(crate::store::PersistedTranslation {
            key,
            source_text,
            target,
            text,
            same_language,
            show_original,
        });
        if self.store.translated_cache.len() > crate::store::TRANSLATED_CACHE_PERSIST_MAX {
            let excess = self.store.translated_cache.len() - crate::store::TRANSLATED_CACHE_PERSIST_MAX;
            self.store.translated_cache.drain(0..excess);
        }
        self.store.save();
    }

    pub(in crate::ui) fn remove_persisted_translation(&mut self, key: &str) {
        let before = self.store.translated_cache.len();
        self.store.translated_cache.retain(|e| e.key != key);
        if self.store.translated_cache.len() != before {
            self.store.save();
        }
    }

    fn sync_persisted_show_original(&mut self, prefix_or_key: &str, exact: bool, tr_target: Option<&str>) {
        let mut changed = false;
        for persisted in self.store.translated_cache.iter_mut() {
            let matches = if exact {
                persisted.key == prefix_or_key
            } else {
                persisted.key.starts_with(prefix_or_key)
                    && tr_target.is_none_or(|tg| persisted.target == tg)
            };
            if matches {
                if let Some(live) = self.translated_msgs.get(&persisted.key) {
                    if persisted.show_original != live.show_original {
                        persisted.show_original = live.show_original;
                        changed = true;
                    }
                }
            }
        }
        if changed {
            self.store.save();
        }
    }

    pub fn toggle_scope_translate(&mut self, is_dm: bool, target: &str) {
        if !self.translate_available() {
            return;
        }
        let scope = Self::translate_scope_key(is_dm, target);
        let prefix = format!("{scope}:");
        let tr_target = self.translate_target_lang();
        if let Some(pos) = self.store.translated_scopes.iter().position(|s| s == &scope) {
            self.store.translated_scopes.remove(pos);
            self.store.save();
            self.translating_keys.retain(|k, _| !k.starts_with(&prefix));
            for (k, entry) in self.translated_msgs.iter_mut() {
                if k.starts_with(&prefix) && entry.target == tr_target {
                    entry.show_original = true;
                }
            }
            self.sync_persisted_show_original(&prefix, false, Some(tr_target));
            self.chat_list_remeasure = true;
        } else {
            self.store.translated_scopes.push(scope);
            if self.store.translated_scopes.len() > crate::translate::TRANSLATE_SCOPES_MAX {
                let drop = self.store.translated_scopes.len() - crate::translate::TRANSLATE_SCOPES_MAX;
                self.store.translated_scopes.drain(0..drop);
            }
            self.store.save();
            for (k, entry) in self.translated_msgs.iter_mut() {
                if k.starts_with(&prefix) && entry.target == tr_target {
                    entry.show_original = false;
                }
            }
            self.sync_persisted_show_original(&prefix, false, Some(tr_target));
            self.chat_list_remeasure = true;
            self.backfill_scope_translations(is_dm, target);
        }
    }

    pub fn set_translate_target(&mut self, next: Option<String>) {
        let normalized = crate::translate::normalize_translate_lang(next.as_deref()).map(str::to_string);
        if let Some(ref code) = normalized {
            crate::translate::push_recent_translate_lang(&mut self.store.recent_translate_langs, code);
        }
        if self.store.translate_target == normalized {
            self.store.save();
            return;
        }
        self.store.translate_target = normalized;
        self.store.translated_cache.clear();
        self.store.save();
        self.translated_msgs.clear();
        self.translating_keys.clear();
        self.translate_failed_auto.clear();
        self.translate_auto_paused_until = None;
        self.chat_list_remeasure = true;
        self.backfill_active_scope_if_enabled();
    }

    pub fn toggle_msg_original(&mut self, key: &str) {
        if let Some(entry) = self.translated_msgs.get_mut(key) {
            entry.show_original = !entry.show_original;
            let should_sync = !entry.is_e2ee;
            self.chat_list_remeasure = true;
            if should_sync {
                self.sync_persisted_show_original(key, true, None);
            }
        }
    }

    pub fn translate_state_hash(&self, is_dm: bool, target: &str, msg_id: u64, raw_text: &str) -> u64 {
        if !self.translate_available() {
            return 0;
        }
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        let key = Self::translate_msg_key(is_dm, target, msg_id);
        let tr_target = self.translate_target_lang();
        let in_flight = self
            .translating_keys
            .get(&key)
            .is_some_and(|(t, src)| t == tr_target && src == raw_text);
        in_flight.hash(&mut h);
        if let Some(e) = self
            .translated_msgs
            .get(&key)
            .filter(|e| e.source_text == raw_text && e.target == tr_target)
        {
            (true, e.same_language, e.show_original, &e.text).hash(&mut h);
        } else {
            false.hash(&mut h);
        }
        h.finish()
    }

    pub fn backfill_active_scope_if_enabled(&mut self) {
        if !self.translate_available() {
            return;
        }
        match self.active_view.clone() {
            ActiveView::Dm { with } => {
                if self.is_scope_translate_on(true, &with) {
                    self.backfill_scope_translations(true, &with);
                }
            }
            ActiveView::Room { channel_id, .. } => {
                let text_ch = self
                    .text_channel_for_room(&channel_id)
                    .unwrap_or(channel_id);
                if self.is_scope_translate_on(false, &text_ch) {
                    self.backfill_scope_translations(false, &text_ch);
                }
            }
            _ => {}
        }
    }

    pub fn backfill_scope_translations(&mut self, is_dm: bool, target: &str) {
        if !self.translate_available() {
            return;
        }
        let candidates: Vec<(u64, String)> = if is_dm {
            let my_id = self.home_me.clone();
            self.dm_notes
                .get(target)
                .map(|list| {
                    list.iter()
                        .rev()
                        .filter(|n| {
                            my_id.as_deref() != Some(n.from.as_str())
                                && n.e2ee.is_none()
                                && n.wizz.is_none()
                                && n.sound.is_none()
                                && n.heard.is_none()
                                && n.call.is_none()
                                && !crate::translate::should_skip_auto_translate(&n.text)
                        })
                        .take(crate::translate::TRANSLATE_BACKFILL_LIMIT)
                        .map(|n| (n.id, n.text.clone()))
                        .collect()
                })
                .unwrap_or_default()
        } else {
            let my_id = self.me.clone();
            self.messages
                .get(target)
                .map(|list| {
                    list.iter()
                        .rev()
                        .filter(|m| {
                            my_id.as_deref() != Some(m.author.as_str())
                                && m.e2ee.is_none()
                                && m.wizz.is_none()
                                && m.sound.is_none()
                                && m.heard.is_none()
                                && !crate::translate::should_skip_auto_translate(&m.text)
                        })
                        .take(crate::translate::TRANSLATE_BACKFILL_LIMIT)
                        .map(|m| (m.id, m.text.clone()))
                        .collect()
                })
                .unwrap_or_default()
        };
        for (mid, text) in candidates.into_iter().rev() {
            self.request_translate_message(is_dm, target, mid, text, false);
        }
    }

    pub fn request_translate_message(
        &mut self,
        is_dm: bool,
        target: &str,
        msg_id: u64,
        raw_text: String,
        manual: bool,
    ) {
        if !self.translate_available() {
            return;
        }
        let trimmed = raw_text.trim();
        if trimmed.is_empty() {
            return;
        }
        if trimmed.chars().count() > crate::translate::TRANSLATE_MAX_CHARS {
            if manual {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t(
                    "Message trop long pour la traduction (1 000 caractères max).",
                    "Message too long to translate (1,000 chars max).",
                ));
            }
            return;
        }
        if !manual {
            if self
                .translate_auto_paused_until
                .is_some_and(|until| Instant::now() < until)
            {
                return;
            }
            if crate::translate::should_skip_auto_translate(trimmed) {
                return;
            }
        }
        let key = Self::translate_msg_key(is_dm, target, msg_id);
        let tr_target = self.translate_target_lang().to_string();
        if !manual
            && self
                .translate_failed_auto
                .contains(&(key.clone(), tr_target.clone(), raw_text.clone()))
        {
            return;
        }
        let is_e2ee = if is_dm {
            self.is_dm_e2ee_enabled(target)
                || self.dm_notes
                    .get(target)
                    .and_then(|list| list.iter().find(|n| n.id == msg_id))
                    .is_some_and(|n| n.e2ee.is_some())
        } else {
            self.is_channel_encrypted(target)
                || self.messages
                    .get(target)
                    .and_then(|list| list.iter().find(|m| m.id == msg_id))
                    .is_some_and(|m| m.e2ee.is_some())
        };
        if is_e2ee {
            if manual {
                self.say_not_translated(DraftStay::Encrypted);
            }
            return;
        }
        if let Some(existing) = self.translated_msgs.get_mut(&key) {
            if existing.source_text == raw_text && existing.target == tr_target {
                if existing.same_language {
                    if manual {
                        let w = Words::new(self.store.lang);
                        self.push_toast(w.t(
                            "Déjà dans ta langue.",
                            "Already in your language.",
                        ));
                    }
                    return;
                }
                if manual && existing.show_original {
                    existing.show_original = false;
                    let should_sync = !existing.is_e2ee;
                    self.chat_list_remeasure = true;
                    if should_sync {
                        self.sync_persisted_show_original(&key, true, None);
                    }
                }
                return;
            }
        }
        if self
            .translating_keys
            .get(&key)
            .is_some_and(|(t, src)| t == &tr_target && src == &raw_text)
        {
            return;
        }
        self.translating_keys
            .insert(key.clone(), (tr_target.clone(), raw_text.clone()));
        let http = self.http.clone();
        let tx = self.async_tx.clone();
        let server_base = self.active_server_url.clone();
        let ui_lang = self.store.lang.code().to_string();
        let source_text = raw_text.clone();
        let target_send = tr_target.clone();
        tokio::spawn(async move {
            let res = http
                .translate_text(&server_base, &ui_lang, &source_text, &target_send)
                .await
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::MessageTranslated {
                key,
                source_text,
                target: target_send,
                manual,
                is_e2ee,
                res,
            });
        });
    }
}
