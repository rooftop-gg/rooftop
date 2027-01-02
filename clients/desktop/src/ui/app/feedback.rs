//! Sending feedback: screenshots, pictures, a voice note, the diagnostics.
use crate::ui::*;
use zenhook_feedback::{Config, Feedback, Mic, Request, Response, SystemClock, Transport};

/// How the shared module reaches the server: with the account's pass, through the app's own client.
struct FeedbackWire {
    http: Arc<crate::account::RooftopHttp>,
    rt: tokio::runtime::Handle,
    server: Arc<parking_lot::Mutex<String>>,
}

impl Transport for FeedbackWire {
    fn post(&self, request: Request) -> Result<Response, String> {
        let server = self.server.lock().clone();
        self.rt
            .block_on(self.http.feedback_words(&server, &request.url, request.body, request.timeout, "en"))
            .map(|(status, body)| Response { status, body })
            .map_err(|e| e.to_string())
    }
}

/// The module behind the feedback window. It writes and hears; the window sends, with the account.
pub(in crate::ui) fn feedback_words(
    http: Arc<crate::account::RooftopHttp>,
    rt: tokio::runtime::Handle,
    server: Arc<parking_lot::Mutex<String>>,
    lang: &str,
    changed: Arc<std::sync::atomic::AtomicBool>,
) -> Feedback {
    let mut config = Config::new("rooftop", "", lang, "");
    config.server = String::new();
    Feedback::with(config, FeedbackWire { http, rt, server }, SystemClock::default(), move || {
        changed.store(true, Ordering::Release)
    })
}

impl RooftopApp {
    pub fn open_feedback_modal(&mut self, window: &Window, _cx: &mut Context<Self>) {
        if self.active_modal == Some(ModalKind::Feedback)
            || self.feedback_opening
            || self.feedback_capturing
        {
            return;
        }
        // Capture context screenshot BEFORE opening the modal so the modal itself is never in the shot.
        self.feedback_session = self.feedback_session.wrapping_add(1);
        let session = self.feedback_session;
        self.feedback_opening = true;
        let tx = self.async_tx.clone();
        let shown = os_shell::feedback_window(window);
        self.rt_handle.spawn_blocking(move || {
            let res = os_shell::capture_feedback_screenshot(shown);
            let _ = tx.send(AsyncResult::FeedbackOpenCaptured { session, res });
        });
    }

    pub(in crate::ui) fn finish_open_feedback_modal(
        &mut self,
        auto_res: Result<(String, Arc<RenderImage>), String>,
        cx: &mut Context<Self>,
    ) {
        self.feedback_opening = false;
        self.feedback_preview_shot_id = None;
        // The one before still waits for its last words: it leaves with those it has, never mixed with this one.
        if let Some(leaving) = self.feedback_leaving.take() {
            self.send_feedback_now(leaving, cx);
        }
        // Pictures are already here only when the last send failed: they come back with its text.
        let given_back = !self.feedback_shots.is_empty() || self.feedback_video.is_some();
        match auto_res {
            Ok((_, thumb)) if given_back => self.retired_images.push(thumb),
            Err(_) if given_back => {}
            Ok((data_url, thumb)) => {
                self.push_feedback_shot(data_url, thumb, true);
                self.feedback_shot_notice = None;
            }
            Err(_) => {
                let w = Words::new(self.store.lang);
                self.feedback_shot_notice = Some(
                    w.t(
                        "Capture auto indisponible : ajoute une image ou colle-la (Ctrl+V).",
                        "Auto-capture unavailable: add an image or paste one (Ctrl+V).",
                    )
                    .to_string(),
                );
            }
        }
        self.feedback_words.set_language(crate::i18n::active_code(self.store.lang));
        self.feedback_words.open(None);
        self.feedback_voice_error = None;
        self.active_modal = Some(ModalKind::Feedback);
        // Text-first default: never mute/deafen the active voice room or grab the mic
        // until the user explicitly clicks Dictate.
        self.pending_focus = Some(self.feedback_input.focus_handle(cx));
        cx.notify();
    }

    pub(in crate::ui) fn isolate_voice_room_for_feedback(&mut self) {
        if let Some((next_muted, next_deafened)) = feedback_voice_isolation_enter(
            self.active_voice_channel.is_some(),
            &mut self.feedback_prev_voice_state,
            self.audio_shared.muted.load(Ordering::Relaxed),
            self.audio_shared.deafened.load(Ordering::Relaxed),
        ) {
            self.audio_shared.muted.store(next_muted, Ordering::Relaxed);
            self.audio_shared
                .deafened
                .store(next_deafened, Ordering::Relaxed);
            let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(next_muted));
            let _ = self.media_cmd_tx.send(MediaCommand::SyncListenPrefs);
            self.note_mic_change(format!(
                "mic isolated for feedback dictation muted={next_muted} deafened={next_deafened}"
            ));
            crate::diag::log(format!(
                "feedback voice isolation enter muted={next_muted} deafened={next_deafened}"
            ));
            self.push_voice_state();
        }
    }

    pub(in crate::ui) fn restore_voice_room_after_feedback(&mut self) {
        let may_talk = self.active_voice_channel.is_none() || self.may_talk_in_current_voice();
        if let Some((eff_muted, was_deafened)) =
            feedback_voice_isolation_restore(&mut self.feedback_prev_voice_state, may_talk)
        {
            self.audio_shared
                .deafened
                .store(was_deafened, Ordering::Relaxed);
            self.audio_shared.muted.store(eff_muted, Ordering::Relaxed);
            let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(eff_muted));
            let _ = self.media_cmd_tx.send(MediaCommand::SyncListenPrefs);
            self.note_mic_change(format!("mic restored after feedback dictation muted={eff_muted} deafened={was_deafened}"));
            self.push_voice_state();
        }
    }

    pub(in crate::ui) fn retire_feedback_shots(&mut self) {
        for shot in self.feedback_shots.drain(..) {
            self.retired_images.push(shot.thumb);
        }
    }

    pub(in crate::ui) fn push_feedback_shot(&mut self, data_url: String, thumb: Arc<RenderImage>, auto: bool) -> bool {
        if self.feedback_shots.len() >= os_shell::MAX_FEEDBACK_SHOTS {
            self.retired_images.push(thumb);
            return false;
        }
        self.feedback_shot_seq = self.feedback_shot_seq.wrapping_add(1);
        self.feedback_shots.push(FeedbackShot {
            id: self.feedback_shot_seq,
            data_url,
            thumb,
            auto,
            marks: Vec::new(),
        });
        self.feedback_preview_shot_id = Some(self.feedback_shot_seq);
        self.feedback_drawing = None;
        true
    }

    /// The screenshot shown large, where one draws.
    pub fn feedback_shot_shown(&self) -> Option<&FeedbackShot> {
        self.feedback_shots.iter().find(|s| Some(s.id) == self.feedback_preview_shot_id).or(self.feedback_shots.last())
    }

    fn feedback_marks(&mut self) -> Option<&mut Vec<shot_marks::Mark>> {
        let id = self.feedback_shot_shown()?.id;
        self.feedback_shots.iter_mut().find(|s| s.id == id).map(|s| &mut s.marks)
    }

    /// The button pressed on the picture, the mouse moved, the button let go: `at` in shares of the picture.
    pub fn begin_feedback_mark(&mut self, at: (f32, f32), cx: &mut Context<Self>) {
        self.feedback_drawing = Some(shot_marks::Mark::begin(self.feedback_tool, at));
        cx.notify();
    }

    pub fn extend_feedback_mark(&mut self, at: (f32, f32), cx: &mut Context<Self>) {
        if let Some(mark) = self.feedback_drawing.as_mut() {
            mark.extend(at);
            cx.notify();
        }
    }

    pub fn end_feedback_mark(&mut self, cx: &mut Context<Self>) {
        let Some(mark) = self.feedback_drawing.take() else { return };
        if mark.worth_keeping()
            && let Some(marks) = self.feedback_marks()
        {
            marks.push(mark);
        }
        cx.notify();
    }

    pub fn undo_feedback_mark(&mut self, cx: &mut Context<Self>) {
        self.feedback_marks().map(Vec::pop);
        cx.notify();
    }

    pub fn erase_feedback_marks(&mut self, cx: &mut Context<Self>) {
        self.feedback_marks().map(Vec::clear);
        cx.notify();
    }

    pub fn remove_feedback_shot(&mut self, id: u64) {
        self.feedback_drawing = None;
        if self.feedback_preview_shot_id == Some(id) {
            self.feedback_preview_shot_id = None;
        }
        if let Some(pos) = self.feedback_shots.iter().position(|s| s.id == id) {
            let removed = self.feedback_shots.remove(pos);
            self.retired_images.push(removed.thumb);
        }
    }

    /// Says that the feedback holds as many screenshots as it can.
    fn say_feedback_shots_full(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        self.push_toast_card(
            toast::ToastTone::Warn,
            "info",
            w.t("Limite atteinte", "Limit reached"),
            Some(
                w.t(
                    "6 captures maximum par avis.",
                    "Up to 6 screenshots per feedback.",
                )
                .to_string(),
            ),
        );
        cx.notify();
    }

    pub fn capture_extra_feedback_screenshot(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.feedback_shots.len() >= os_shell::MAX_FEEDBACK_SHOTS {
            self.say_feedback_shots_full(cx);
            return;
        }
        if self.feedback_capturing {
            return;
        }
        self.feedback_capturing = true;
        let session = self.feedback_session;
        // Temporarily hide the modal for one compositor frame so the fresh screenshot is unobstructed.
        self.active_modal = None;
        cx.notify();
        let tx = self.async_tx.clone();
        let shown = os_shell::feedback_window(window);
        self.rt_handle.spawn_blocking(move || {
            std::thread::sleep(Duration::from_millis(160));
            let res = os_shell::capture_feedback_screenshot(shown);
            let _ = tx.send(AsyncResult::FeedbackShotCaptured { session, res });
        });
    }

    pub fn pick_feedback_images(&mut self, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let remaining = os_shell::MAX_FEEDBACK_SHOTS.saturating_sub(self.feedback_shots.len());
        if remaining == 0 {
            self.say_feedback_shots_full(cx);
            return;
        }
        let picker_title = w
            .t("Ajouter des captures ou images", "Add screenshots or images")
            .to_string();
        let session = self.feedback_session;
        let tx = self.async_tx.clone();
        self.rt_handle.spawn_blocking(move || {
            let paths = os_shell::pick_feedback_image_files(&picker_title);
            if paths.is_empty() {
                return;
            }
            let mut loaded = Vec::new();
            let mut failed = 0usize;
            for p in paths.into_iter().take(remaining) {
                match os_shell::load_feedback_image_path(&p) {
                    Ok(item) => loaded.push(item),
                    Err(e) => {
                        crate::diag::log(format!("feedback image load failed ({}): {e}", p.display()));
                        failed += 1;
                    }
                }
            }
            let _ = tx.send(AsyncResult::FeedbackImagesLoaded {
                session,
                loaded,
                failed,
            });
        });
    }

    pub fn pick_feedback_video(&mut self, _cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let picker_title = w
            .t("Joindre une courte vidéo (max 12 Mo)", "Attach a short video (12 MB max)")
            .to_string();
        let session = self.feedback_session;
        let tx = self.async_tx.clone();
        self.rt_handle.spawn_blocking(move || {
            let Some(path) = os_shell::pick_feedback_video_file(&picker_title) else {
                return;
            };
            let res = os_shell::load_feedback_video_path(&path);
            let _ = tx.send(AsyncResult::FeedbackVideoLoaded { session, res });
        });
    }

    pub fn add_feedback_image_paths(&mut self, paths: Vec<std::path::PathBuf>, cx: &mut Context<Self>) {
        let remaining = os_shell::MAX_FEEDBACK_SHOTS.saturating_sub(self.feedback_shots.len());
        if remaining == 0 {
            self.say_feedback_shots_full(cx);
            return;
        }
        let session = self.feedback_session;
        let tx = self.async_tx.clone();
        self.rt_handle.spawn_blocking(move || {
            let mut loaded = Vec::new();
            let mut failed = 0usize;
            for p in paths.into_iter().take(remaining) {
                match os_shell::load_feedback_image_path(&p) {
                    Ok(item) => loaded.push(item),
                    Err(e) => {
                        crate::diag::log(format!("feedback dropped image failed ({}): {e}", p.display()));
                        failed += 1;
                    }
                }
            }
            let _ = tx.send(AsyncResult::FeedbackImagesLoaded {
                session,
                loaded,
                failed,
            });
        });
    }

    pub fn handle_feedback_paste(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(item) = cx.read_from_clipboard() {
            for entry in item.entries() {
                match entry {
                    ClipboardEntry::Image(img) => {
                        if self.feedback_shots.len() >= os_shell::MAX_FEEDBACK_SHOTS {
                            self.say_feedback_shots_full(cx);
                            return;
                        }
                        let bytes = img.bytes.clone();
                        let session = self.feedback_session;
                        let tx = self.async_tx.clone();
                        self.rt_handle.spawn_blocking(move || {
                            match os_shell::load_feedback_image_bytes(&bytes) {
                                Ok(item) => {
                                    let _ = tx.send(AsyncResult::FeedbackImagesLoaded {
                                        session,
                                        loaded: vec![item],
                                        failed: 0,
                                    });
                                }
                                Err(e) => {
                                    crate::diag::log(format!("feedback clipboard image failed: {e}"));
                                    let _ = tx.send(AsyncResult::FeedbackImagesLoaded {
                                        session,
                                        loaded: Vec::new(),
                                        failed: 1,
                                    });
                                }
                            }
                        });
                        return;
                    }
                    ClipboardEntry::ExternalPaths(ext_paths) => {
                        let paths = ext_paths.paths().to_vec();
                        if !paths.is_empty() {
                            self.add_feedback_image_paths(paths, cx);
                            return;
                        }
                    }
                    ClipboardEntry::String(s) => {
                        let paths = super::chat::attachments::parse_clipboard_file_paths(s.text());
                        if !paths.is_empty() {
                            self.add_feedback_image_paths(paths, cx);
                            return;
                        }
                    }
                }
            }
        }
        window.dispatch_action(Box::new(edit_actions::Paste), cx);
    }

    pub fn close_active_modal(&mut self, cx: &mut Context<Self>) {
        self.clear_room_banner_preview();
        // Being deleted: the window stays until the server has answered.
        if self.active_modal == Some(ModalKind::DeleteAccount) && self.goodbye.running {
            return;
        }
        self.editing_ban_note_member = None;
        if matches!(self.active_modal, Some(ModalKind::AddSpace)) {
            self.first_launch_req_gen = self.first_launch_req_gen.wrapping_add(1);
            self.selfhost_checking = false;
            self.selfhost_pending_password = None;
        }
        if matches!(self.active_modal, Some(ModalKind::ServerOptions)) {
            self.role_drafts.clear();
            self.leave_server_crop();
            self.hosting_panel.delete_armed_id = None;
            self.hosting_panel.smtp_show_pass = false;
            self.hosting_panel.notice = None;
        }
        self.report_submitting = false;
        self.report_submit_is_home = None;
        self.report_submit_nonce = None;
        self.report_submit_gen = self.report_submit_gen.wrapping_add(1);
        if matches!(self.active_modal, Some(ModalKind::Feedback)) {
            self.close_feedback_modal(cx);
            return;
        }
        if self.viewer_open() {
            self.clear_viewer();
        }
        if matches!(self.active_modal, Some(ModalKind::VideoClip)) {
            self.leave_clip_cut();
        }
        self.clip_sure = None;
        self.webhook_secret_reveal = None;
        self.webhook_delete_armed = None;
        self.close_picker_board();
        self.active_modal = None;
        cx.notify();
    }

    pub fn close_feedback_modal(&mut self, cx: &mut Context<Self>) {
        self.feedback_session = self.feedback_session.wrapping_add(1);
        self.stop_feedback_voice();
        self.restore_voice_room_after_feedback();
        self.feedback_words.close();
        self.feedback_voice_error = None;
        self.feedback_shot_notice = None;
        self.feedback_preview_shot_id = None;
        self.feedback_opening = false;
        self.feedback_capturing = false;
        self.feedback_video = None;
        self.retire_feedback_shots();
        self.feedback_drawing = None;
        self.active_modal = None;
        cx.notify();
    }

    pub fn start_feedback_voice(&mut self, cx: &mut Context<Self>) {
        self.feedback_voice_fallback_attempted = false;
        self.start_feedback_voice_inner(true, cx);
    }

    pub(in crate::ui) fn start_feedback_voice_inner(&mut self, allow_shared_tap: bool, cx: &mut Context<Self>) {
        // Stop any existing capture without briefly unmuting/undeafening the room if already dictating.
        self.stop_feedback_voice_capture();
        self.feedback_voice_error = None;
        let preferred = self
            .audio_shared
            .selected_input
            .lock()
            .clone();
        let preferred_opt = if preferred.trim().is_empty() {
            None
        } else {
            Some(preferred)
        };
        // Reuse the live call mic tap whenever AudioEngine already owns the device so
        // dictating feedback works 100% identically when muted or deafened in a call
        // (and avoids opening a competing second hardware capture stream on Windows/Linux).
        let use_shared = allow_shared_tap && self.audio_shared.has_active_mic_capture();
        self.feedback_voice_using_shared_tap = use_shared;
        // Isolate the live voice room BEFORE opening hardware capture so no room audio or mic
        // leaks during WASAPI/PipeWire device startup (the Err(_) arm restores on failure).
        self.isolate_voice_room_for_feedback();
        *self.feedback_server.lock() = self.active_server_url.clone();
        let words = &self.feedback_words;
        let capture_res = if use_shared {
            crate::feedback_voice::start_feedback_from_shared(self.audio_shared.clone(), words).ok_or_else(String::new)
        } else {
            crate::feedback_voice::start_feedback_capture(preferred_opt, words)
        };
        match capture_res {
            Ok(handle) => self.feedback_voice = Some(handle),
            Err(_) => {
                self.restore_voice_room_after_feedback();
                let w = Words::new(self.store.lang);
                self.feedback_voice_error = Some(
                    w.t(
                        "Micro indisponible : écris directement ton retour.",
                        "Microphone unavailable: type your feedback below.",
                    )
                    .to_string(),
                );
            }
        }
        cx.notify();
    }

    pub(in crate::ui) fn stop_feedback_voice_capture(&mut self) {
        if let Some(handle) = self.feedback_voice.take() {
            handle.stop();
        }
        // What was being said still becomes words.
        self.feedback_words.stop_dictation();
    }

    /// The field shows what the module holds.
    pub(in crate::ui) fn write_feedback_words(&mut self, cx: &mut Context<Self>) {
        let text = self.feedback_words.view().text;
        if self.feedback_input.read(cx).as_str() != text {
            self.feedback_shown = text.clone();
            self.feedback_input.update(cx, |s, cx| s.emplace(&text, cx));
        }
    }

    /// Something new in the module: words, a microphone that cannot be, or the last ones a feedback was waiting for.
    pub(in crate::ui) fn follow_feedback_words(&mut self, cx: &mut Context<Self>) -> bool {
        self.write_feedback_words(cx);
        let view = self.feedback_words.view();
        if view.mic == Mic::Unavailable && self.feedback_voice.is_some() {
            crate::diag::log("feedback voice: the speech service does not answer");
            self.stop_feedback_voice();
            let w = Words::new(self.store.lang);
            self.feedback_voice_error = Some(
                w.t(
                    "Transcription indisponible pour ce passage — réessaie ou écris ton retour.",
                    "Transcription failed for that phrase — try again or type your feedback.",
                )
                .to_string(),
            );
        }
        if view.settled {
            if let Some(leaving) = self.feedback_leaving.take() {
                self.send_feedback_now(leaving, cx);
            }
        }
        true
    }

    pub fn stop_feedback_voice(&mut self) {
        self.stop_feedback_voice_capture();
        self.restore_voice_room_after_feedback();
    }

    pub fn build_diagnostics_snapshot(&self) -> String {
        let mic_name = self
            .audio_shared
            .active_mic_name
            .lock()
            .clone()
            .unwrap_or_else(|| self.store.input_device.clone());
        let mic_label = self.audio_shared.mic_label.lock().clone();
        let active_out = self
            .audio_shared
            .active_output_name
            .lock()
            .clone()
            .unwrap_or_default();
        let out_rate = self.audio_shared.active_output_rate_hz.load(Ordering::Acquire);
        let out_ch = self.audio_shared.active_output_channels.load(Ordering::Acquire);
        let header = format!(
            "app=rooftop-native version={}\nos={} arch={}\nnoise_mode={:?} auto_sens={} echo_cancel={} auto_gain={} ptt={:?} gate_db={:.0} mic_gain_pct={}\ninput_device='{}' active_mic='{}' label='{}' output_device='{}' active_out='{}' out_rate={}Hz out_ch={}\nvoice_room={:?} is_home={} lk_connected={} muted={} deafened={} peers={}
mute_key='{}' deafen_key='{}' mic_changes=[{}]\n{}",
            crate::version::app_version(),
            std::env::consts::OS,
            std::env::consts::ARCH,
            self.store.noise_mode,
            self.store.auto_sensitivity,
            self.store.echo_cancel,
            self.store.auto_gain,
            self.store.input_mode,
            self.store.mic_gate_db,
            self.store.mic_gain_pct,
            self.store.input_device,
            mic_name,
            mic_label,
            self.store.output_device,
            active_out,
            out_rate,
            out_ch,
            self.active_voice_channel,
            self.active_voice_is_home,
            self.livekit_connected,
            self.audio_shared.muted.load(Ordering::Relaxed),
            self.audio_shared.deafened.load(Ordering::Relaxed),
            self.live_peers.len(),
            self.store.mute_hotkey,
            self.store.deafen_hotkey,
            self.mic_changes.iter().cloned().collect::<Vec<_>>().join(" | "),
            self.audio_shared.describe_mic_tries(),
        );
        crate::diag::snapshot(&header)
    }

    /// Closes the window. The feedback leaves by itself once the last words said are written.
    pub fn submit_feedback(&mut self, cx: &mut Context<Self>) {
        let nothing = self.feedback_words.view().text.trim().is_empty() && self.feedback_shots.is_empty() && self.feedback_video.is_none();
        if self.feedback_leaving.is_some() || (nothing && self.feedback_voice.is_none()) {
            return;
        }
        self.feedback_leaving = Some(FeedbackLeaving {
            shots: std::mem::take(&mut self.feedback_shots),
            video: self.feedback_video.take(),
            undrawn: Vec::new(),
        });
        self.close_feedback_modal(cx);
        self.feedback_words_changed.store(true, Ordering::Release);
    }

    /// Signed out: a feedback begun, or given back after a failure, is not the next person's.
    pub(in crate::ui) fn forget_feedback(&mut self, cx: &mut Context<Self>) {
        if self.active_modal == Some(ModalKind::Feedback) {
            self.close_feedback_modal(cx);
        }
        self.stop_feedback_voice();
        self.feedback_leaving = None;
        self.feedback_video = None;
        self.retire_feedback_shots();
        self.feedback_words.discard();
        self.feedback_id = zenhook_feedback::Draft::default().id().to_owned();
        self.write_feedback_words(cx);
    }

    fn send_feedback_now(&mut self, mut leaving: FeedbackLeaving, cx: &mut Context<Self>) {
        let view = self.feedback_words.view();
        let text = view.text.trim().to_string();
        if text.is_empty() && leaving.shots.is_empty() && leaving.video.is_none() {
            return;
        }
        let id = std::mem::replace(&mut self.feedback_id, zenhook_feedback::Draft::default().id().to_owned());
        self.feedback_words.discard();
        self.write_feedback_words(cx);
        let diagnostics = self.build_diagnostics_snapshot();
        let http = self.http.clone();
        let base = self.active_server_url.clone();
        let lang = self.store.lang.code().to_string();
        let is_en = self.store.lang == Lang::En;
        let tx = self.account_tx();
        self.rt_handle.spawn(async move {
            // What was hidden leaves as a black box, or the feedback does not leave.
            if let Err(why) = leaving.burn_marks() {
                http.report_error_async("feedback_capture", &why);
                let _ = tx.send(AsyncResult::FeedbackFailed {
                    id,
                    text,
                    leaving,
                    title: if is_en { "Send failed" } else { "Envoi échoué" }.to_string(),
                    subtitle: crate::account::format_feedback_error("", is_en),
                });
                return;
            }
            let images: Vec<String> = leaving.shots.iter().map(|s| s.data_url.clone()).collect();
            let res = http
                .send_feedback(
                    &base,
                    &id,
                    &text,
                    &crate::version::app_version().to_string(),
                    &lang,
                    &images,
                    leaving.video.as_ref().map(|(_, url, _)| url.as_str()),
                    Some(&diagnostics),
                    view.spoken,
                )
                .await;
            let ev = match res {
                Ok(()) => AsyncResult::FeedbackSent(leaving),
                Err(e) => AsyncResult::FeedbackFailed {
                    id,
                    text,
                    leaving,
                    title: if is_en { "Send failed" } else { "Envoi échoué" }.to_string(),
                    subtitle: crate::account::format_feedback_error(&e.to_string(), is_en),
                },
            };
            let _ = tx.send(ev);
        });
        cx.notify();
    }
}
