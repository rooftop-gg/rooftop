//! Coming back after an update or a restart: what I was doing, put back.
use crate::ui::*;

impl RooftopApp {
    pub fn capture_resume_state(&self, cx: &Context<Self>) -> Option<ResumeState> {
        if self.active_view == ActiveView::Door {
            return None;
        }
        let (kind, room_id, dm_with, settings_tab) = match &self.active_view {
            ActiveView::Room {
                channel_id,
                read_only: false,
            } => ("room_voice", Some(channel_id.clone()), None, None),
            ActiveView::Room {
                channel_id,
                read_only: true,
            } => ("room_peek", Some(channel_id.clone()), None, None),
            ActiveView::Dm { with } => ("dm", None, Some(with.clone()), None),
            ActiveView::Settings => (
                "settings",
                None,
                None,
                Some(settings_tab_to_str(self.settings_tab).to_string()),
            ),
            ActiveView::Home | ActiveView::Discover | ActiveView::Loot => ("home", None, None, None),
            // Resume snapshots keep the "hall" kind for legacy non-Home fallback views.
            ActiveView::Place => ("hall", None, None, None),
            ActiveView::Door => return None,
        };
        let voice_room_id = if !self.active_voice_is_home {
            self.active_voice_channel.clone()
        } else {
            None
        };
        let voice_dm_with = if self.active_voice_is_home {
            self.active_voice_channel.clone()
        } else {
            None
        };
        let draft_raw = self.chat_input.read(cx).as_str().to_string();
        let draft_key = self.active_thread_draft_key();
        let mut all_drafts = self.chat_drafts.clone();
        if let Some(ref k) = draft_key {
            if draft_raw.trim().is_empty() {
                all_drafts.remove(k);
            } else {
                all_drafts.insert(k.clone(), draft_raw);
            }
        }
        let drafts = crate::store::cap_drafts(&all_drafts);
        let account = {
            let n = self.display_name();
            if n.trim().is_empty() { None } else { Some(n) }
        };
        // In a call in another space than the one on screen: the call is what comes back, in its space.
        let (kind, room_id, server_url) = match &self.voice_space {
            Some(v) => (
                if matches!(kind, "room_voice" | "room_peek") { "hall" } else { kind },
                None,
                Some(v.url.clone()),
            ),
            None => (
                kind,
                room_id,
                (!self.active_server_url.trim().is_empty()).then(|| self.active_server_url.clone()),
            ),
        };
        let watching_streams: Vec<String> = self
            .watching_streams
            .iter()
            .filter(|id| id.as_str() != "self")
            .cloned()
            .collect();
        let (stream_focus_peer, stream_focus_mode) = match &self.stream_focus {
            Some(f) if f.peer != "self" => (
                Some(f.peer.clone()),
                Some(match f.mode {
                    stream_view::StreamMode::Big => "big".to_string(),
                    stream_view::StreamMode::Fullscreen => "fullscreen".to_string(),
                }),
            ),
            _ => (None, None),
        };
        Some(ResumeState {
            at_ms: unix_now_ms(),
            account,
            kind: kind.to_string(),
            server_url,
            room_id,
            dm_with,
            voice_room_id,
            voice_dm_with,
            muted: self.audio_shared.muted.load(Ordering::Relaxed),
            deafened: self.audio_shared.deafened.load(Ordering::Relaxed),
            muted_before_deafen: self.muted_before_deafen,
            cam_on: self.cam_on,
            watching_streams,
            stream_focus_peer,
            stream_focus_mode,
            settings_tab,
            draft: None,
            draft_key: None,
            drafts,
        })
    }

    pub(in crate::ui) fn restore_voice_flags_from_resume(&mut self, r: &ResumeState) {
        let eff_muted = r.muted || r.deafened;
        self.audio_shared.muted.store(eff_muted, Ordering::Relaxed);
        self.store.mic_muted = if r.deafened {
            r.muted_before_deafen
        } else {
            r.muted
        };
        self.audio_shared
            .deafened
            .store(r.deafened, Ordering::Relaxed);
        self.muted_before_deafen = r.muted_before_deafen;
        self.note_mic_change(format!("mic restored from resume muted={eff_muted} deafened={}", r.deafened));
        let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(eff_muted));
        let _ = self.media_cmd_tx.send(MediaCommand::SyncListenPrefs);
    }

    pub(in crate::ui) fn queue_resume_media_conditions(&mut self, r: &ResumeState) {
        self.pending_resume_cam = r.cam_on;
        self.pending_resume_watch = r.watching_streams.clone();
        self.pending_resume_focus = r.stream_focus_peer.clone().map(|peer| {
            let mode = match r.stream_focus_mode.as_deref() {
                Some("fullscreen") => stream_view::StreamMode::Fullscreen,
                _ => stream_view::StreamMode::Big,
            };
            (peer, mode)
        });
    }

    pub(in crate::ui) fn apply_resume_for_home(&mut self) {
        let Some((mut r, started)) = self.resume_pending.take() else {
            return;
        };
        let acct = {
            let n = self.display_name();
            if n.trim().is_empty() { None } else { Some(n) }
        };
        if !r.is_valid_for(unix_now_ms(), acct.as_deref()) {
            return;
        }
        // Update restart: automatically restore the active DM/group call in the exact same conditions
        // (muted, deafened, camera, watched streams, and active view).
        if let Some(did) = r.voice_dm_with.take() {
            let label = self
                .friends
                .iter()
                .find(|f| f.id == did)
                .map(|f| f.name.clone());
            if let Some(name) = label {
                self.restore_voice_flags_from_resume(&r);
                self.start_dm_call(&did);
                self.queue_resume_media_conditions(&r);
                let w = Words::new(self.store.lang);
                self.push_toast_card(
                    toast::ToastTone::Success,
                    "audio-lines",
                    w.t("Reconnecté à l'appel", "Reconnected to call"),
                    Some(name),
                );
            }
        }
        if r.kind == "dm" {
            if let Some(did) = r.dm_with.take() {
                let known = self.friends.iter().any(|f| f.id == did);
                if known {
                    self.open_dm(&did);
                }
            }
        } else if r.kind == "settings" {
            if let Some(ref tab) = r.settings_tab {
                self.settings_tab = settings_tab_from_str(tab);
            }
            self.active_view = ActiveView::Settings;
        } else if matches!(r.kind.as_str(), "home" | "hall") {
            self.active_view = ActiveView::Home;
        }
        let needs_server = r.voice_room_id.is_some()
            || (matches!(r.kind.as_str(), "room_voice" | "room_peek") && r.room_id.is_some());
        if needs_server {
            self.resume_pending = Some((r, started));
        }
    }

    pub(in crate::ui) fn apply_resume_for_server(&mut self) {
        let Some((mut r, started)) = self.resume_pending.take() else {
            return;
        };
        let acct = {
            let n = self.display_name();
            if n.trim().is_empty() { None } else { Some(n) }
        };
        if !r.is_valid_for(unix_now_ms(), acct.as_deref()) {
            return;
        }
        let prev_view = self.active_view.clone();
        // Update restart: automatically rejoin the exact voice channel with the same mute/deafen,
        // camera, watched streams, and view state instead of dropping the user into read-only peek.
        let resume_voice_rid = r
            .voice_room_id
            .take()
            .or_else(|| if r.kind == "room_voice" { r.room_id.clone() } else { None });
        if let Some(rid) = resume_voice_rid {
            if let Some(room_name) = self
                .channels
                .iter()
                .find(|c| c.id == rid && c.kind == "voice")
                .map(|c| c.name.clone())
            {
                self.restore_voice_flags_from_resume(&r);
                self.join_voice(&rid);
                self.queue_resume_media_conditions(&r);
                let w = Words::new(self.store.lang);
                self.push_toast_card(
                    toast::ToastTone::Success,
                    "audio-lines",
                    w.t("Reconnecté au salon", "Reconnected to room"),
                    Some(room_name),
                );
                if r.kind == "dm" {
                    if let ActiveView::Dm { .. } = prev_view {
                        self.active_view = prev_view;
                    } else if let Some(ref did) = r.dm_with {
                        let known = self.friends.iter().any(|f| &f.id == did);
                        if known {
                            self.open_dm(did);
                            r.dm_with = None;
                        }
                    }
                } else if r.kind == "settings" {
                    if let Some(ref tab) = r.settings_tab {
                        self.settings_tab = settings_tab_from_str(tab);
                    }
                    self.active_view = ActiveView::Settings;
                } else if matches!(r.kind.as_str(), "home" | "hall") {
                    self.active_view = ActiveView::Home;
                } else if r.kind == "room_peek" {
                    if let Some(ref peek_id) = r.room_id {
                        if peek_id != &rid && self.channels.iter().any(|c| &c.id == peek_id) {
                            self.peek_room(peek_id);
                        }
                    }
                }
            }
        } else if r.kind == "room_peek" {
            if let Some(rid) = r.room_id.take() {
                if self.channels.iter().any(|c| c.id == rid) {
                    self.peek_room(&rid);
                }
            }
        }
        r.room_id = None;
        let needs_home = r.voice_dm_with.is_some() || (r.kind == "dm" && r.dm_with.is_some());
        if needs_home {
            self.resume_pending = Some((r, started));
        }
    }
}
